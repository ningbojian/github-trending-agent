import type { SQL } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import handler, {
  renderOauthError,
  renderOauthSuccess,
  type OAuthRequest,
  type OAuthResponse,
} from '../api/oauth-github';

/**
 * env 惰性单例策略：本文件用 vi.mock 固定 src/config（而非设 process.env），
 * 避免 Proxy 缓存跨文件串味。凭据为单元测试专用假值（非真实密钥）。
 */
const ENV = vi.hoisted(() => ({
  GITHUB_CLIENT_ID: 'test-client-id',
  GITHUB_CLIENT_SECRET: 'test-client-secret',
  GITHUB_OAUTH_REDIRECT_URI: 'https://agent.example.com/api/oauth-github',
  TOKEN_ENCRYPT_KEY: 'unit-test-encrypt-key',
}));

vi.mock('../src/config', () => ({ env: ENV }));

/**
 * db mock（供回调端点读写 kv_cache 原子状态 + 更新 subscribers 行）。
 * 桩沿用 digest.test.ts 的宽松风格：只模拟本端点用到的 SQL 语义，
 * 不拟合 drizzle 内部类型。
 */
const dbState = vi.hoisted(() => ({
  /** kv_cache 当前行（原子抢占/释放/完成标记都读写这张表）。 */
  kvRows: new Map<string, { key: string; value: unknown; expiresAt: Date }>(),
  /** 非 kv_cache 的 select 结果（router ensureSubscriber 占位用）。 */
  kvSelectRows: [] as Array<{ key: string; value: unknown; expiresAt: Date }>,
  kvSelectCalls: [] as unknown[],
  kvInsertCalls: [] as Array<{ key: string; value: unknown; expiresAt: Date }>,
  kvDeleteCalls: [] as unknown[],
  kvUpdateCalls: [] as Array<{
    values: Record<string, unknown>;
    condition: unknown;
    matched: boolean;
  }>,
  updateCalls: [] as Array<{
    values: Record<string, unknown>;
    condition: unknown;
  }>,
  updateRows: [] as Array<{ id: number }>,
  failSubscriberUpdate: false,
}));

vi.mock('../src/db/client', async () => {
  const { getTableName } = await import('drizzle-orm');
  const { PgDialect } = await import('drizzle-orm/pg-core');
  const dialect = new PgDialect();
  const tableName = (table: unknown): string => {
    try {
      return getTableName(table as never);
    } catch {
      return '';
    }
  };
  const clone = <T,>(value: T): T =>
    value === undefined ? value : (structuredClone(value) as T);

  return {
    db: () => ({
      select: () => ({
        from: (table: unknown) => ({
          where: (condition: unknown) => {
            dbState.kvSelectCalls.push(condition);
            if (tableName(table) === 'kv_cache') {
              return Promise.resolve(
                [...dbState.kvRows.values()].map((row) => ({
                  ...row,
                  value: clone(row.value),
                })),
              );
            }
            return Promise.resolve([...dbState.kvSelectRows]);
          },
        }),
      }),
      insert: (table: unknown) => ({
        values: (values: { key: string; value: unknown; expiresAt: Date }) => {
          dbState.kvInsertCalls.push(values);
          if (tableName(table) === 'kv_cache') {
            dbState.kvRows.set(values.key, {
              key: values.key,
              value: clone(values.value),
              expiresAt: values.expiresAt,
            });
          }
          return Promise.resolve();
        },
      }),
      delete: () => ({
        where: (condition: unknown) => {
          dbState.kvDeleteCalls.push(condition);
          return Promise.resolve();
        },
      }),
      update: () => ({
        set: (values: Record<string, unknown>) => ({
          where: (condition: unknown) => ({
            returning: async () => {
              // subscribers 更新（绑定写入）：记录并返回预置 updateRows。
              if ('githubTokenEnc' in values) {
                dbState.updateCalls.push({ values, condition });
                if (dbState.failSubscriberUpdate) {
                  throw new Error('db down');
                }
                return dbState.updateRows;
              }
              // kv_cache 条件更新：claim / release / completion marker。
              const compiled = dialect.sqlToQuery(condition as SQL);
              const stateKey = compiled.params.find(
                (p): p is string =>
                  typeof p === 'string' && p.startsWith('oauth_state_'),
              );
              const target =
                stateKey === undefined ? undefined : dbState.kvRows.get(stateKey);
              const nextValue = values.value as
                | { status?: unknown }
                | undefined;
              const isClaim =
                /status.*is null/i.test(compiled.sql) ||
                (compiled.sql.includes('is null') &&
                  compiled.sql.includes('status'));
              const isMarker = nextValue?.status === 'completed';
              const currentStatus = (
                target?.value as { status?: unknown } | null | undefined
              )?.status;
              let matched = false;
              if (target !== undefined) {
                if (isClaim) {
                  matched =
                    currentStatus == null &&
                    target.expiresAt.getTime() > Date.now();
                } else if (isMarker) {
                  matched = true;
                } else {
                  matched = currentStatus === 'processing';
                }
              }
              if (matched) {
                target!.value = clone(values.value);
                if (values.expiresAt instanceof Date) {
                  target!.expiresAt = values.expiresAt;
                }
              }
              dbState.kvUpdateCalls.push({ values, condition, matched });
              return matched ? [{ key: target!.key }] : [];
            },
          }),
        }),
      }),
    }),
  };
});

const apiMock = vi.hoisted(() => ({
  sendWeComText: vi.fn(),
  // mock 工厂必须提供该导出，否则 ESM 绑定期报「No export is defined on the mock」。
}));

vi.mock('../src/shared/wecom-api', () => ({
  sendWeComText: apiMock.sendWeComText,
}));

// 绑定后导入 star 会额外打一次 GitHub API；本文件只验证 OAuth 回调本身。
// 其余 stars 导出（收藏 handler 等）保持真实实现，避免 router 绑定失败。
vi.mock('../src/github/stars', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/github/stars')>();
  return { ...actual, importGithubStars: async () => 0 };
});

// trace 会多写一次 kv_cache insert，与本文件的写库次数断言无关 → 只透传。
vi.mock('../src/obs/trace', () => ({
  withTrace: (_meta: unknown, fn: () => Promise<unknown>) => fn(),
  note: () => {},
  traceError: () => {},
}));

import {
  bindHandler,
  buildAuthorizeUrl,
  decryptSecret,
  encryptSecret,
  exchangeCode,
  safeReturnPath,
} from '../src/github/oauth';
import { registerHandlers, routeMessage, type InboundMessage } from '../src/wecom/router';
import { allowAllQuota } from './helpers/quota';

// ---------------------------------------------------------------------------
// fetch 桩：绝不触网。
// ---------------------------------------------------------------------------

type FetchStep =
  | Error
  | { ok: boolean; status: number; json?: unknown };

/** 按顺序应答的 fetch mock（Error → 网络错误 reject；其余 → resolve Response 形态）。 */
function stubFetch(steps: FetchStep[]): ReturnType<typeof vi.fn> {
  const fetchMock = vi.fn();
  for (const step of steps) {
    if (step instanceof Error) {
      fetchMock.mockRejectedValueOnce(step);
    } else {
      fetchMock.mockResolvedValueOnce({
        ok: step.ok,
        status: step.status,
        json: async () => step.json,
      });
    }
  }
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

/** 成功的 GitHub 换 token（含 refresh token 与过期秒数）+ 拉 user 两连击。 */
const SUCCESS_STEPS: FetchStep[] = [
  {
    ok: true,
    status: 200,
    json: {
      access_token: 'gho_secret_token',
      refresh_token: 'ghr_secret_refresh',
      expires_in: 28800,
      refresh_token_expires_in: 15897600,
      token_type: 'bearer',
      scope: 'public_repo',
    },
  },
  { ok: true, status: 200, json: { login: 'alice-gh' } },
];

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
});

// ---------------------------------------------------------------------------
// buildAuthorizeUrl（state = 一次性随机 nonce，映射关系存 kv_cache）
// ---------------------------------------------------------------------------
describe('buildAuthorizeUrl', () => {
  it('state 是 32 位随机 hex nonce（不是原始 userid），并落 kv_cache 行', async () => {
    const url = new URL(await buildAuthorizeUrl('alice'));
    expect(url.origin + url.pathname).toBe('https://github.com/login/oauth/authorize');
    expect(url.searchParams.get('client_id')).toBe(ENV.GITHUB_CLIENT_ID);
    expect(url.searchParams.get('scope')).toBe('public_repo');
    expect(url.searchParams.get('redirect_uri')).toBe(ENV.GITHUB_OAUTH_REDIRECT_URI);

    const state = url.searchParams.get('state') ?? '';
    expect(state).toMatch(/^[0-9a-f]{32}$/);
    expect(state).not.toBe('alice');

    expect(dbState.kvInsertCalls).toHaveLength(1);
    const row = dbState.kvInsertCalls[0];
    expect(row.key).toBe(`oauth_state_${state}`);
    expect(row.value).toEqual({ wecomUserid: 'alice' });
    // 有效期 now + 10 分钟。
    const ttlMs = new Date(row.expiresAt).getTime() - Date.now();
    expect(ttlMs).toBeGreaterThan(9 * 60 * 1000);
    expect(ttlMs).toBeLessThanOrEqual(10 * 60 * 1000);
  });

  it('两次调用生成不同 nonce（随机性，防固定 state 伪造）', async () => {
    const a = new URL(await buildAuthorizeUrl('alice'));
    const b = new URL(await buildAuthorizeUrl('alice'));
    expect(a.searchParams.get('state')).not.toBe(b.searchParams.get('state'));
  });

  it('userid 带特殊字符（如 @）时完整存入 kv value（state 不再携带 userid）', async () => {
    const url = new URL(await buildAuthorizeUrl('alice@example.com'));
    const state = url.searchParams.get('state') ?? '';
    expect(state).not.toContain('@');
    expect(dbState.kvInsertCalls[0].value).toEqual({
      wecomUserid: 'alice@example.com',
    });
  });
});

// ---------------------------------------------------------------------------
// exchangeCode
// ---------------------------------------------------------------------------
describe('exchangeCode', () => {
  it('成功：POST 换 token 后拉取用户 login，返回 access/refresh token 与 epoch 毫秒过期时间', async () => {
    const fetchMock = stubFetch(SUCCESS_STEPS);
    const before = Date.now();

    const result = await exchangeCode('oauth-code');

    const after = Date.now();
    expect(result.login).toBe('alice-gh');
    expect(result.token).toBe('gho_secret_token');
    expect(result.accessToken).toBe('gho_secret_token');
    expect(result.refreshToken).toBe('ghr_secret_refresh');
    expect(result.expiresAt).toBeGreaterThanOrEqual(before + 28800 * 1000);
    expect(result.expiresAt).toBeLessThanOrEqual(after + 28800 * 1000);
    expect(result.refreshTokenExpiresAt).toBeGreaterThanOrEqual(
      before + 15897600 * 1000,
    );
    expect(result.refreshTokenExpiresAt).toBeLessThanOrEqual(
      after + 15897600 * 1000,
    );
    expect(fetchMock).toHaveBeenCalledTimes(2);

    const [tokenUrl, tokenInit] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(tokenUrl).toBe('https://github.com/login/oauth/access_token');
    expect(tokenInit.method).toBe('POST');
    const body = JSON.parse(String(tokenInit.body)) as Record<string, string>;
    expect(body.code).toBe('oauth-code');
    expect(body.client_id).toBe(ENV.GITHUB_CLIENT_ID);
    expect(body.client_secret).toBe(ENV.GITHUB_CLIENT_SECRET);
    expect(body.redirect_uri).toBe(ENV.GITHUB_OAUTH_REDIRECT_URI);

    const [userUrl, userInit] = fetchMock.mock.calls[1] as [string, RequestInit];
    expect(userUrl).toBe('https://api.github.com/user');
    const headers = userInit.headers as Record<string, string>;
    expect(headers.authorization).toBe('Bearer gho_secret_token');
  });

  it('401 分支：HTTP 非 2xx 时抛错', async () => {
    stubFetch([{ ok: false, status: 401 }]);
    await expect(exchangeCode('bad-code')).rejects.toThrow(/401/);
  });

  it('网络错误分支：fetch reject 原样传播', async () => {
    stubFetch([new Error('network down')]);
    await expect(exchangeCode('oauth-code')).rejects.toThrow('network down');
  });

  it('响应 2xx 但缺 access_token（如 bad_verification_code）时抛错', async () => {
    stubFetch([{ ok: true, status: 200, json: { error: 'bad_verification_code' } }]);
    await expect(exchangeCode('expired')).rejects.toThrow(/bad_verification_code/);
  });

  it('token 有效但拉 user 失败（403）时抛错', async () => {
    stubFetch([
      { ok: true, status: 200, json: { access_token: 'gho_x', token_type: 'bearer' } },
      { ok: false, status: 403 },
    ]);
    await expect(exchangeCode('oauth-code')).rejects.toThrow(/403/);
  });
});

// ---------------------------------------------------------------------------
// encryptSecret / decryptSecret
// ---------------------------------------------------------------------------
describe('encryptSecret / decryptSecret', () => {
  it('往返一致：多种明文（含中文与类 token 串）加密后可解回原文', () => {
    for (const plain of [
      'gho_abcdef0123456789',
      '',
      '中文逗号，问号？与 emoji 🚀',
      'a'.repeat(300),
    ]) {
      const cipher = encryptSecret(plain);
      expect(decryptSecret(cipher)).toBe(plain);
    }
  });

  it('密文不等于明文，且同明文两次加密结果不同（随机 IV）', () => {
    const plain = 'gho_static_token';
    const a = encryptSecret(plain);
    const b = encryptSecret(plain);
    expect(a).not.toBe(plain);
    expect(a).not.toBe(b);
    expect(decryptSecret(a)).toBe(plain);
    expect(decryptSecret(b)).toBe(plain);
  });

  it('篡改密文后解密抛错（AES-GCM 认证标签）', () => {
    const cipher = Buffer.from(encryptSecret('gho_token'), 'base64');
    cipher[cipher.length - 1] ^= 0xff;
    expect(() => decryptSecret(cipher.toString('base64'))).toThrow();
  });

  it('密文过短（畸形输入）时抛错而非静默返回', () => {
    expect(() => decryptSecret(Buffer.from('tiny').toString('base64'))).toThrow();
  });
});

// ---------------------------------------------------------------------------
// bindHandler（「绑定」→ 回复授权链接）
// ---------------------------------------------------------------------------
function makeMsg(overrides: Partial<InboundMessage> = {}): InboundMessage {
  return {
    toUserName: 'gh_agent',
    fromUserName: 'alice',
    createTime: 1409659813,
    msgType: 'text',
    content: '绑定',
    msgId: '2001',
    ...overrides,
  };
}

const searchHandlerMock = vi.fn();

beforeEach(() => {
  vi.clearAllMocks();
  allowAllQuota();
  dbState.kvRows.clear();
  dbState.kvSelectRows.length = 0;
  dbState.kvSelectCalls.length = 0;
  dbState.kvInsertCalls.length = 0;
  dbState.kvDeleteCalls.length = 0;
  dbState.kvUpdateCalls.length = 0;
  dbState.updateCalls.length = 0;
  dbState.updateRows.length = 0;
  dbState.failSubscriberUpdate = false;
  apiMock.sendWeComText.mockResolvedValue(undefined);
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  // 仅替换 search 兜底，保留 router 模块作用域注册的真实 bindHandler。
  registerHandlers({ search: searchHandlerMock });
});

describe('bindHandler', () => {
  beforeEach(() => {
    // Task 13：router 分发前会先 ensureSubscriber；钉一行「已开通」的订阅者
    // （select 桩返回非空即视为已存在），避免触发新用户欢迎语与多余 insert。
    dbState.kvSelectRows.push({
      key: 'subscriber-placeholder',
      value: {},
      expiresAt: new Date(0),
    });
  });

  it('content 为「绑定」→ 回复含授权链接的文本（state=随机 nonce，userid 落 kv_cache）', async () => {
    await routeMessage(makeMsg());

    expect(searchHandlerMock).not.toHaveBeenCalled();
    expect(apiMock.sendWeComText).toHaveBeenCalledTimes(1);
    const [userId, content] = apiMock.sendWeComText.mock.calls[0] as [string, string];
    expect(userId).toBe('alice');
    const url = new URL(content.split('\n').find((line) => line.startsWith('https://')) ?? '');
    expect(url.origin + url.pathname).toBe('https://github.com/login/oauth/authorize');
    const state = url.searchParams.get('state') ?? '';
    expect(state).toMatch(/^[0-9a-f]{32}$/);
    expect(state).not.toBe('alice');
    expect(url.searchParams.get('scope')).toBe('public_repo');
    // nonce → userid 的映射已落 kv_cache。
    expect(dbState.kvInsertCalls).toHaveLength(1);
    expect(dbState.kvInsertCalls[0].key).toBe(`oauth_state_${state}`);
    expect(dbState.kvInsertCalls[0].value).toEqual({ wecomUserid: 'alice' });
  });

  it('前后空白经 trim 后仍精确命中「绑定」', async () => {
    await routeMessage(makeMsg({ content: '  绑定  ' }));
    expect(apiMock.sendWeComText).toHaveBeenCalledTimes(1);
  });

  it('「绑定」后跟其他字 → 不进 bindHandler，回绑定用法提示（无需参数）', async () => {
    await routeMessage(makeMsg({ content: '绑定 GitHub' }));
    expect(searchHandlerMock).not.toHaveBeenCalled();
    expect(apiMock.sendWeComText).toHaveBeenCalledTimes(1);
    const [, content] = apiMock.sendWeComText.mock.calls[0] as [string, string];
    expect(content).toContain('绑定');
    expect(content).toContain('无需参数');
  });

  it('可直接调用 bindHandler（不经 router）：state 是 bob 的 nonce 映射', async () => {
    await bindHandler(makeMsg({ fromUserName: 'bob' }));
    const [, content] = apiMock.sendWeComText.mock.calls[0] as [string, string];
    const url = new URL(
      content.split('\n').find((line) => line.startsWith('https://')) ?? '',
    );
    const state = url.searchParams.get('state') ?? '';
    expect(state).toMatch(/^[0-9a-f]{32}$/);
    expect(content).not.toContain('state=bob');
    expect(dbState.kvInsertCalls[0].value).toEqual({ wecomUserid: 'bob' });
  });
});

// ---------------------------------------------------------------------------
// api/oauth-github 回调端点
// ---------------------------------------------------------------------------
function mockRes(): OAuthResponse & {
  statusCode: number;
  body: string | undefined;
  headers: Record<string, string>;
} {
  const res = {
    statusCode: 0,
    body: undefined as string | undefined,
    headers: {} as Record<string, string>,
    status(code: number) {
      res.statusCode = code;
      return res;
    },
    setHeader(name: string, value: string) {
      res.headers[name.toLowerCase()] = value;
      return res;
    },
    send(body: string) {
      res.body = body;
      return res;
    },
  };
  return res;
}

function makeReq(query: Record<string, string | string[] | undefined>): OAuthRequest {
  return { method: 'GET', query };
}

/** 把 drizzle SQL 条件编译为文本 + 参数，便于断言（不触库）。 */
function compileCondition(condition: unknown): { sql: string; params: unknown[] } {
  return new PgDialect().sqlToQuery(condition as SQL);
}

/** 预置一条 OAuth state 行（kv_cache），返回/使用其 nonce。 */
function seedStateRow(
  nonce: string,
  wecomUserid: string,
  options: {
    expired?: boolean;
    status?: 'processing' | 'completed';
    login?: string;
  } = {},
): void {
  const key = `oauth_state_${nonce}`;
  const value: Record<string, unknown> = { wecomUserid };
  if (options.status !== undefined) value.status = options.status;
  if (options.login !== undefined) value.login = options.login;
  dbState.kvRows.set(key, {
    key,
    value,
    expiresAt: options.expired
      ? new Date(Date.now() - 1000)
      : new Date(Date.now() + 10 * 60 * 1000),
  });
}

describe('api/oauth-github 回调端点', () => {
  it('成功：查 state → 原子抢占 → exchange → 加密 v2 信封 → 更新 subscribers → 完成标记 → 中文成功页', async () => {
    stubFetch(SUCCESS_STEPS);
    seedStateRow('a'.repeat(32), 'alice');
    dbState.updateRows.push({ id: 7 });
    const res = mockRes();

    await handler(makeReq({ code: 'oauth-code', state: 'a'.repeat(32) }), res);

    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toContain('text/html');
    expect(res.body).toContain('成功');
    expect(res.body).toContain('我的收藏');
    expect(console.warn).not.toHaveBeenCalled();

    // 不再 DELETE state：改为原子抢占 + 完成标记（保留 30 分钟）。
    expect(dbState.kvDeleteCalls).toHaveLength(0);
    expect(dbState.kvUpdateCalls).toHaveLength(2);
    expect(dbState.kvUpdateCalls[0]?.matched).toBe(true);
    expect(dbState.kvUpdateCalls[0]?.values.value).toMatchObject({
      wecomUserid: 'alice',
      status: 'processing',
    });
    expect(dbState.kvUpdateCalls[1]?.matched).toBe(true);
    expect(dbState.kvUpdateCalls[1]?.values.value).toMatchObject({
      wecomUserid: 'alice',
      status: 'completed',
      login: 'alice-gh',
    });
    // 抢占条件：status 为空 + expires_at 未过期。
    const claimSql = compileCondition(dbState.kvUpdateCalls[0]?.condition);
    expect(claimSql.sql.toLowerCase()).toContain('is null');
    expect(claimSql.sql).toContain('"kv_cache"."expires_at"');
    // 完成标记保留 30 分钟，供重复回调直接回成功页。
    const markerExpiresAt = dbState.kvUpdateCalls[1]?.values.expiresAt as Date;
    expect(markerExpiresAt.getTime()).toBeGreaterThan(Date.now() + 29 * 60 * 1000);
    const stored = dbState.kvRows.get(`oauth_state_${'a'.repeat(32)}`);
    expect(stored?.value).toMatchObject({ status: 'completed', login: 'alice-gh' });

    expect(dbState.updateCalls).toHaveLength(1);
    const { values, condition } = dbState.updateCalls[0];
    expect(values.githubLogin).toBe('alice-gh');
    // 落库的是密文：解密后是 v2 JSON 信封（含 refresh token 与过期时间）。
    expect(typeof values.githubTokenEnc).toBe('string');
    expect(values.githubTokenEnc).not.toBe('gho_secret_token');
    const envelope = JSON.parse(
      decryptSecret(String(values.githubTokenEnc)),
    ) as Record<string, unknown>;
    expect(envelope).toMatchObject({
      v: 2,
      accessToken: 'gho_secret_token',
      refreshToken: 'ghr_secret_refresh',
    });
    expect(envelope.expiresAt).toEqual(expect.any(Number));
    expect(envelope.refreshTokenExpiresAt).toEqual(expect.any(Number));
    expect(String(values.githubTokenEnc)).not.toContain('gho_secret_token');
    expect(String(values.githubTokenEnc)).not.toContain('ghr_secret_refresh');

    const compiled = compileCondition(condition);
    expect(compiled.sql).toContain('"subscribers"."wecom_userid"');
    expect(compiled.params).toContain('alice');
  });

  it('重复回调（state 已完成）→ 直接成功页，不再 exchange、不再写 subscribers', async () => {
    stubFetch(SUCCESS_STEPS);
    seedStateRow('b'.repeat(32), 'alice');
    dbState.updateRows.push({ id: 7 });

    const first = mockRes();
    await handler(makeReq({ code: 'oauth-code', state: 'b'.repeat(32) }), first);
    expect(first.statusCode).toBe(200);
    expect(dbState.updateCalls).toHaveLength(1);
    expect(dbState.kvUpdateCalls).toHaveLength(2);

    // 第二次点击同一回调链接：完成标记有效 → 成功页，零新写入、零新请求。
    const second = mockRes();
    await handler(makeReq({ code: 'oauth-code', state: 'b'.repeat(32) }), second);

    expect(second.statusCode).toBe(200);
    expect(second.body).toContain('成功');
    expect(second.body).toContain('alice-gh');
    expect(dbState.updateCalls).toHaveLength(1);
    expect(dbState.kvUpdateCalls).toHaveLength(2);
    expect(vi.mocked(fetch)).toHaveBeenCalledTimes(2);
  });

  it('state 行已过期 → 错误页，不 exchange、不写库（零写入）', async () => {
    const fetchMock = stubFetch([]);
    seedStateRow('c'.repeat(32), 'alice', { expired: true });
    const res = mockRes();

    await handler(makeReq({ code: 'oauth-code', state: 'c'.repeat(32) }), res);

    expect(res.statusCode).toBeGreaterThanOrEqual(400);
    expect(res.body).toContain('失败');
    expect(fetchMock).not.toHaveBeenCalled();
    expect(dbState.updateCalls).toHaveLength(0);
    expect(dbState.kvUpdateCalls).toHaveLength(0);
    expect(dbState.kvDeleteCalls).toHaveLength(0);
    expect(dbState.kvRows.size).toBe(1); // 过期行原样保留（零写入）
  });

  it('state 行不存在（伪造/未知 state）→ 错误页，不 exchange、不写库', async () => {
    const fetchMock = stubFetch([]);
    const res = mockRes();

    await handler(makeReq({ code: 'oauth-code', state: 'd'.repeat(32) }), res);

    expect(res.statusCode).toBeGreaterThanOrEqual(400);
    expect(res.body).toContain('失败');
    expect(fetchMock).not.toHaveBeenCalled();
    expect(dbState.updateCalls).toHaveLength(0);
  });

  it('缺 code → 中文错误页，不查 state、不 exchange、不写库', async () => {
    const fetchMock = stubFetch([]);
    const res = mockRes();

    await handler(makeReq({ state: 'alice' }), res);

    expect(res.statusCode).toBe(400);
    expect(res.body).toContain('失败');
    expect(fetchMock).not.toHaveBeenCalled();
    expect(dbState.updateCalls).toHaveLength(0);
  });

  it('缺 state → 中文错误页，不 exchange、不写库', async () => {
    const fetchMock = stubFetch([]);
    const res = mockRes();

    await handler(makeReq({ code: 'oauth-code' }), res);

    expect(res.statusCode).toBe(400);
    expect(res.body).toContain('失败');
    expect(fetchMock).not.toHaveBeenCalled();
    expect(dbState.updateCalls).toHaveLength(0);
  });

  it('exchange 失败（401）→ 中文错误页，不写 subscribers，释放抢占并记录错误信息（不泄露 code/state/token）', async () => {
    stubFetch([{ ok: false, status: 401 }]);
    seedStateRow('e'.repeat(32), 'alice');
    const res = mockRes();

    await handler(makeReq({ code: 'bad-code', state: 'e'.repeat(32) }), res);

    expect(res.statusCode).toBeGreaterThanOrEqual(400);
    expect(res.body).toContain('失败');
    expect(dbState.updateCalls).toHaveLength(0);

    // claim + release。
    expect(dbState.kvUpdateCalls).toHaveLength(2);
    expect(dbState.kvUpdateCalls[0]?.values.value).toMatchObject({
      status: 'processing',
    });
    expect(dbState.kvUpdateCalls[1]?.matched).toBe(true);
    expect(dbState.kvUpdateCalls[1]?.values.value).not.toHaveProperty('status');
    const releaseSql = compileCondition(dbState.kvUpdateCalls[1]?.condition);
    expect(releaseSql.sql).toContain("->>'status' = 'processing'");
    const released = dbState.kvRows.get(`oauth_state_${'e'.repeat(32)}`);
    expect(released?.value).toEqual({ wecomUserid: 'alice' });

    const warnText = vi
      .mocked(console.warn)
      .mock.calls.map((args) => args.map(String).join(' '))
      .join('\n');
    expect(warnText).toContain('[oauth] exchange failed');
    expect(warnText).toContain('github token exchange HTTP 401');
    expect(warnText).not.toContain('bad-code');
    expect(warnText).not.toContain('e'.repeat(32));
    expect(warnText).not.toContain('gho_secret_token');
    expect(warnText).not.toContain('test-client-secret');
  });

  it('state 映射不到订阅者（update 影响 0 行）→ 中文错误页并释放抢占', async () => {
    stubFetch(SUCCESS_STEPS);
    seedStateRow('f'.repeat(32), 'ghost');
    dbState.updateRows.length = 0; // returning 空 → 无此 wecom_userid
    const res = mockRes();

    await handler(makeReq({ code: 'oauth-code', state: 'f'.repeat(32) }), res);

    expect(res.statusCode).toBeGreaterThanOrEqual(400);
    expect(res.body).toContain('失败');
    expect(dbState.kvUpdateCalls).toHaveLength(2);
    const released = dbState.kvRows.get(`oauth_state_${'f'.repeat(32)}`);
    expect(released?.value).toEqual({ wecomUserid: 'ghost' });
  });

  it('subscribers 写入抛错 → 500 错误页，释放抢占并记录错误', async () => {
    stubFetch(SUCCESS_STEPS);
    seedStateRow('g'.repeat(32), 'alice');
    dbState.updateRows.push({ id: 7 });
    dbState.failSubscriberUpdate = true;
    const res = mockRes();

    await handler(makeReq({ code: 'oauth-code', state: 'g'.repeat(32) }), res);

    expect(res.statusCode).toBe(500);
    expect(res.body).toContain('失败');
    expect(dbState.kvUpdateCalls).toHaveLength(2);
    expect(dbState.kvRows.get(`oauth_state_${'g'.repeat(32)}`)?.value).toEqual({
      wecomUserid: 'alice',
    });
    const warnText = vi
      .mocked(console.warn)
      .mock.calls.map((args) => args.map(String).join(' '))
      .join('\n');
    expect(warnText).toContain('[oauth] subscriber update failed: db down');
  });

  it('并发重复回调（state 正在 processing）→ 等完成标记后回成功页，不重复 exchange', async () => {
    const fetchMock = stubFetch([]);
    const state = 'h'.repeat(32);
    seedStateRow(state, 'alice', { status: 'processing' });
    setTimeout(() => {
      dbState.kvRows.set(`oauth_state_${state}`, {
        key: `oauth_state_${state}`,
        value: { wecomUserid: 'alice', status: 'completed', login: 'alice-gh' },
        expiresAt: new Date(Date.now() + 30 * 60 * 1000),
      });
    }, 30);
    const res = mockRes();

    await handler(makeReq({ code: 'oauth-code', state }), res);

    expect(res.statusCode).toBe(200);
    expect(res.body).toContain('成功');
    expect(res.body).toContain('alice-gh');
    expect(fetchMock).not.toHaveBeenCalled();
    expect(dbState.updateCalls).toHaveLength(0);
  });

  it('并发重复回调轮询超时 → 409 错误页，不重复 exchange', async () => {
    const fetchMock = stubFetch([]);
    const state = 'i'.repeat(32);
    seedStateRow(state, 'alice', { status: 'processing' });
    vi.useFakeTimers();
    const res = mockRes();

    const pending = handler(makeReq({ code: 'oauth-code', state }), res);
    await vi.advanceTimersByTimeAsync(1600);
    await pending;

    expect(res.statusCode).toBe(409);
    expect(res.body).toContain('处理中');
    expect(fetchMock).not.toHaveBeenCalled();
    expect(dbState.updateCalls).toHaveLength(0);
  });

  it('非 GET 方法 → 405，不写库', async () => {
    const fetchMock = stubFetch([]);
    const res = mockRes();

    await handler({ method: 'POST', query: { code: 'x', state: 'y' } }, res);

    expect(res.statusCode).toBe(405);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(dbState.updateCalls).toHaveLength(0);
  });
});

describe('OAuth 回执页', () => {
  it('成功页带品牌头、viewport 与账号', () => {
    const html = renderOauthSuccess('alice-gh');
    expect(html).toContain('data-brand="logo"');
    expect(html).toContain('width=device-width');
    expect(html).toContain('alice-gh');
  });

  it('login 里的 HTML 被转义', () => {
    const html = renderOauthSuccess('<script>alert(1)</script>');
    expect(html).not.toContain('<script>alert(1)</script>');
    expect(html).toContain('&lt;script&gt;');
  });

  it('面板发起的绑定给「返回面板」按钮，且只接受站内路径', () => {
    const html = renderOauthSuccess('alice-gh', '/api/panel?t=abc&view=favorites');
    expect(html).toContain('返回面板');
    expect(html).toContain('href="/api/panel?t=abc&amp;view=favorites"');
    expect(html).toContain('面板里直接收藏');
    // 没有 returnPath 时保持原来的「回微信」文案。
    expect(renderOauthSuccess('alice-gh')).toContain('回到企业微信');
  });

  it('buildAuthorizeUrl 把 returnPath 存进 state，外部地址被丢弃', async () => {
    dbState.kvInsertCalls.length = 0;
    await buildAuthorizeUrl('alice', { returnPath: '/api/panel?t=x&view=favorites' });
    await buildAuthorizeUrl('alice', { returnPath: '//evil.example.com' });
    expect(dbState.kvInsertCalls[0]!.value).toMatchObject({
      wecomUserid: 'alice',
      returnPath: '/api/panel?t=x&view=favorites',
    });
    expect(dbState.kvInsertCalls[1]!.value).toEqual({ wecomUserid: 'alice' });
  });

  it('safeReturnPath 只放行同站绝对路径', () => {
    expect(safeReturnPath('/api/panel?t=1')).toBe('/api/panel?t=1');
    expect(safeReturnPath('//evil.example.com')).toBeNull();
    expect(safeReturnPath('https://evil.example.com')).toBeNull();
    expect(safeReturnPath('/a\r\nb')).toBeNull();
    expect(safeReturnPath(undefined)).toBeNull();
  });

  it('失败页同样带品牌头与错误提示', () => {
    const html = renderOauthError('授权码兑换失败。');
    expect(html).toContain('data-brand="logo"');
    expect(html).toContain('p-banner err');
  });
});
