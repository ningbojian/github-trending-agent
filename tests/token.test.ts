import type { SQL } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const ENV = vi.hoisted(() => ({
  GITHUB_CLIENT_ID: 'test-client-id',
  GITHUB_CLIENT_SECRET: 'test-client-secret',
  TOKEN_ENCRYPT_KEY: 'unit-test-encrypt-key',
}));
vi.mock('../src/config', () => ({ env: ENV }));

const dbMock = vi.hoisted(() => ({
  row: null as null | {
    wecomUserid: string;
    githubTokenEnc: string | null;
    githubLogin: string | null;
  },
  updateCalls: [] as Array<{ values: Record<string, unknown>; condition: unknown }>,
  selectCalls: [] as unknown[],
  updateError: false,
  selectError: false,
  /** 模拟并发胜者：本次条件 UPDATE 落空，同时把行改成这个密文。 */
  loseUpdateWith: null as string | null,
  /** 模拟并发胜者把行删了/解绑了：本次条件 UPDATE 落空，行变 null。 */
  loseUpdateUnbinds: false,
}));

vi.mock('../src/db/client', () => {
  const dialect = new PgDialect();
  return {
    db: () => ({
      update: () => ({
        set: (values: Record<string, unknown>) => ({
          where: (condition: unknown) => ({
            returning: async () => {
              if (dbMock.updateError) throw new Error('db update down');
              dbMock.updateCalls.push({ values, condition });
              if (dbMock.loseUpdateUnbinds) {
                dbMock.loseUpdateUnbinds = false;
                dbMock.row = null;
                return [];
              }
              if (dbMock.loseUpdateWith !== null) {
                const winner = dbMock.loseUpdateWith;
                dbMock.loseUpdateWith = null;
                if (dbMock.row !== null) {
                  dbMock.row = {
                    ...dbMock.row,
                    githubTokenEnc: winner,
                    githubLogin: 'winner-gh',
                  };
                }
                return [];
              }
              const row = dbMock.row;
              if (row === null) return [];
              const compiled = dialect.sqlToQuery(condition as SQL);
              const matches =
                compiled.params.includes(row.wecomUserid) &&
                compiled.params.includes(row.githubTokenEnc);
              if (!matches) return [];
              row.githubTokenEnc = String(values.githubTokenEnc);
              return [{ id: 1 }];
            },
          }),
        }),
      }),
      select: () => ({
        from: () => ({
          where: (condition: unknown) => {
            dbMock.selectCalls.push(condition);
            if (dbMock.selectError) {
              return Promise.reject(new Error('db select down'));
            }
            return Promise.resolve(dbMock.row === null ? [] : [dbMock.row]);
          },
        }),
      }),
    }),
  };
});

import { decryptSecret, encryptSecret } from '../src/crypto/secret.js';
import {
  GITHUB_TOKEN_REFRESH_LEEWAY_MS,
  encodeGithubToken,
  encryptGithubToken,
  parseGithubTokenPlain,
  resolveGithubToken,
  type GithubTokenData,
} from '../src/github/token.js';

const NOW = 1_800_000_000_000;
const HOUR = 60 * 60 * 1000;
const MIN = 60 * 1000;
const DAY = 24 * HOUR;
const USER = 'alice';
const LOGIN = 'alice-gh';

function makeEnc(overrides: Partial<GithubTokenData> = {}): string {
  return encryptGithubToken({
    accessToken: 'gho_old_access',
    refreshToken: 'ghr_old_refresh',
    expiresAt: NOW + HOUR,
    refreshTokenExpiresAt: NOW + 30 * DAY,
    ...overrides,
  });
}

function seedRow(tokenEnc: string, login: string | null = LOGIN): void {
  dbMock.row = { wecomUserid: USER, githubTokenEnc: tokenEnc, githubLogin: login };
}

interface FetchStep {
  status: number;
  json?: unknown;
  reject?: Error;
}

function stubFetch(steps: FetchStep[]): ReturnType<typeof vi.fn> {
  const fetchMock = vi.fn();
  for (const step of steps) {
    if (step.reject !== undefined) {
      fetchMock.mockRejectedValueOnce(step.reject);
    } else {
      fetchMock.mockResolvedValueOnce({
        ok: step.status >= 200 && step.status < 300,
        status: step.status,
        json: async () => step.json,
      });
    }
  }
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

const REFRESH_OK: FetchStep = {
  status: 200,
  json: {
    access_token: 'gho_new_access',
    refresh_token: 'ghr_new_refresh',
    expires_in: 28800,
    refresh_token_expires_in: 15897600,
    token_type: 'bearer',
  },
};

beforeEach(() => {
  dbMock.row = null;
  dbMock.updateCalls.length = 0;
  dbMock.selectCalls.length = 0;
  dbMock.updateError = false;
  dbMock.selectError = false;
  dbMock.loseUpdateWith = null;
  dbMock.loseUpdateUnbinds = false;
  vi.spyOn(console, 'warn').mockImplementation(() => {});
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function warnText(): string {
  return vi
    .mocked(console.warn)
    .mock.calls.map((args) => args.map(String).join(' '))
    .join('\n');
}

describe('token 信封编码/解析', () => {
  it('v2 JSON 信封往返保留 access/refresh token 与两个 epoch 过期时间', () => {
    const data: GithubTokenData = {
      accessToken: 'gho_a',
      refreshToken: 'ghr_r',
      expiresAt: NOW + HOUR,
      refreshTokenExpiresAt: NOW + DAY,
    };
    const plain = encodeGithubToken(data);
    expect(JSON.parse(plain)).toEqual({
      v: 2,
      accessToken: 'gho_a',
      refreshToken: 'ghr_r',
      expiresAt: NOW + HOUR,
      refreshTokenExpiresAt: NOW + DAY,
    });
    expect(parseGithubTokenPlain(plain)).toEqual({ kind: 'envelope', ...data });
  });

  it('历史裸 token 解析为 legacy（无过期时间、无刷新凭据）', () => {
    expect(parseGithubTokenPlain('gho_legacy_raw')).toEqual({
      kind: 'legacy',
      accessToken: 'gho_legacy_raw',
      refreshToken: null,
      expiresAt: null,
      refreshTokenExpiresAt: null,
    });
  });

  it('畸形信封抛错：非 JSON / 版本不对 / 缺 accessToken / 空串', () => {
    expect(() => parseGithubTokenPlain('')).toThrow();
    expect(() => parseGithubTokenPlain('{bad json')).toThrow();
    expect(() => parseGithubTokenPlain(JSON.stringify({ v: 1, accessToken: 'x' }))).toThrow();
    expect(() => parseGithubTokenPlain(JSON.stringify({ v: 2 }))).toThrow();
  });
});

describe('resolveGithubToken — 无需刷新', () => {
  it('历史裸 token → 直接返回 legacy token（不触网、不写库）', async () => {
    const enc = encryptSecret('gho_legacy_raw');
    const fetchMock = stubFetch([]);

    await expect(resolveGithubToken(USER, enc, null, NOW)).resolves.toEqual({
      kind: 'ok',
      token: 'gho_legacy_raw',
      login: null,
    });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(dbMock.updateCalls).toHaveLength(0);
  });

  it('信封距过期 > 5 分钟 → 直接返回 access token', async () => {
    const enc = makeEnc({
      expiresAt: NOW + GITHUB_TOKEN_REFRESH_LEEWAY_MS + MIN,
    });
    const fetchMock = stubFetch([]);

    await expect(resolveGithubToken(USER, enc, LOGIN, NOW)).resolves.toEqual({
      kind: 'ok',
      token: 'gho_old_access',
      login: LOGIN,
    });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(dbMock.updateCalls).toHaveLength(0);
  });

  it('信封无 expiresAt 且无 refreshToken → 按可用返回（兼容老格式）', async () => {
    const enc = makeEnc({
      expiresAt: null,
      refreshToken: null,
      refreshTokenExpiresAt: null,
    });
    const fetchMock = stubFetch([]);

    await expect(resolveGithubToken(USER, enc, LOGIN, NOW)).resolves.toMatchObject({
      kind: 'ok',
      token: 'gho_old_access',
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('密文损坏 / 畸形信封 → expired，并记日志但绝不打印密文', async () => {
    const fetchMock = stubFetch([]);

    await expect(resolveGithubToken(USER, 'not-a-valid-cipher!!', LOGIN, NOW)).resolves.toEqual({
      kind: 'expired',
    });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(warnText()).toContain('[github-token] decrypt failed');
    expect(warnText()).not.toContain('not-a-valid-cipher');

    const badEnvelope = encryptSecret(JSON.stringify({ v: 2 }));
    await expect(resolveGithubToken(USER, badEnvelope, LOGIN, NOW)).resolves.toEqual({
      kind: 'expired',
    });
    expect(warnText()).toContain('invalid github token envelope');
  });
});

describe('resolveGithubToken — 主动刷新', () => {
  it('距过期 ≤ 5 分钟 → POST refresh_token 换新，条件更新落库新信封', async () => {
    const enc = makeEnc({ expiresAt: NOW + 4 * MIN });
    seedRow(enc);
    const fetchMock = stubFetch([REFRESH_OK]);

    await expect(resolveGithubToken(USER, enc, LOGIN, NOW)).resolves.toEqual({
      kind: 'ok',
      token: 'gho_new_access',
      login: LOGIN,
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://github.com/login/oauth/access_token');
    expect(init.method).toBe('POST');
    const headers = init.headers as Record<string, string>;
    expect(headers.accept).toBe('application/json');
    expect(headers['content-type']).toBe('application/json');
    const body = JSON.parse(String(init.body)) as Record<string, string>;
    expect(body).toEqual({
      client_id: ENV.GITHUB_CLIENT_ID,
      client_secret: ENV.GITHUB_CLIENT_SECRET,
      grant_type: 'refresh_token',
      refresh_token: 'ghr_old_refresh',
    });

    expect(dbMock.updateCalls).toHaveLength(1);
    const { values, condition } = dbMock.updateCalls[0];
    const compiled = new PgDialect().sqlToQuery(condition as SQL);
    expect(compiled.sql).toContain('"subscribers"."wecom_userid"');
    expect(compiled.sql).toContain('"subscribers"."github_token_enc"');
    expect(compiled.params).toContain(USER);
    expect(compiled.params).toContain(enc);

    const newEnc = String(values.githubTokenEnc);
    expect(newEnc).not.toContain('gho_new_access');
    const saved = parseGithubTokenPlain(decryptSecret(newEnc));
    expect(saved).toEqual({
      kind: 'envelope',
      accessToken: 'gho_new_access',
      refreshToken: 'ghr_new_refresh',
      expiresAt: NOW + 28800 * 1000,
      refreshTokenExpiresAt: NOW + 15897600 * 1000,
    });
    // 条件更新命中后行里已是新密文。
    expect(dbMock.row?.githubTokenEnc).toBe(newEnc);
    expect(dbMock.row?.githubLogin).toBe(LOGIN);
    expect(warnText()).toBe('');
  });

  it('刷新响应缺 refresh_token → 保留旧 refresh token 与旧 refresh 过期时间', async () => {
    const enc = makeEnc({ expiresAt: NOW + 4 * MIN });
    seedRow(enc);
    stubFetch([
      {
        status: 200,
        json: { access_token: 'gho_new_access', expires_in: 28800 },
      },
    ]);

    await expect(resolveGithubToken(USER, enc, LOGIN, NOW)).resolves.toMatchObject({
      kind: 'ok',
      token: 'gho_new_access',
    });
    const saved = parseGithubTokenPlain(
      decryptSecret(String(dbMock.updateCalls[0]?.values.githubTokenEnc)),
    );
    expect(saved.refreshToken).toBe('ghr_old_refresh');
    expect(saved.refreshTokenExpiresAt).toBe(NOW + 30 * DAY);
    expect(saved.expiresAt).toBe(NOW + 28800 * 1000);
  });

  it('刷新失败（HTTP 500）但 access token 仍未过期 → 继续用旧 token，不写库', async () => {
    const enc = makeEnc({ expiresAt: NOW + 4 * MIN });
    seedRow(enc);
    stubFetch([{ status: 500 }]);

    await expect(resolveGithubToken(USER, enc, LOGIN, NOW)).resolves.toEqual({
      kind: 'ok',
      token: 'gho_old_access',
      login: LOGIN,
    });
    expect(dbMock.updateCalls).toHaveLength(0);
    expect(warnText()).toContain('[github-token] refresh HTTP 500');
    expect(warnText()).not.toContain('ghr_old_refresh');
  });

  it('刷新响应缺 access_token（error/error_description）→ 旧 token 仍可用则 ok，日志写 error 且不含凭据', async () => {
    const enc = makeEnc({ expiresAt: NOW + 4 * MIN });
    seedRow(enc);
    stubFetch([
      {
        status: 200,
        json: {
          error: 'bad_refresh_token',
          error_description: 'The refresh token is invalid',
        },
      },
    ]);

    await expect(resolveGithubToken(USER, enc, LOGIN, NOW)).resolves.toMatchObject({
      kind: 'ok',
      token: 'gho_old_access',
    });
    expect(warnText()).toContain('[github-token] refresh failed: bad_refresh_token');
    expect(warnText()).not.toContain('ghr_old_refresh');
    expect(warnText()).not.toContain('gho_old_access');
    expect(warnText()).not.toContain(ENV.GITHUB_CLIENT_SECRET);
  });

  it('刷新失败且 access token 已过期 → expired', async () => {
    const enc = makeEnc({ expiresAt: NOW - MIN });
    seedRow(enc);
    stubFetch([{ status: 401 }]);

    await expect(resolveGithubToken(USER, enc, LOGIN, NOW)).resolves.toEqual({
      kind: 'expired',
    });
    expect(dbMock.updateCalls).toHaveLength(0);
  });

  it('刷新网络错误且 access token 已过期 → expired（不抛）', async () => {
    const enc = makeEnc({ expiresAt: NOW - MIN });
    seedRow(enc);
    stubFetch([{ status: 0, reject: new Error('network down') }]);

    await expect(resolveGithubToken(USER, enc, LOGIN, NOW)).resolves.toEqual({
      kind: 'expired',
    });
    expect(warnText()).toContain('[github-token] refresh error: network down');
  });

  it('缺 refreshToken 或 refreshToken 已过期：未过期用旧 token，已过期 → expired，不触网', async () => {
    const fetchMock = stubFetch([]);

    const noRefreshValid = makeEnc({
      expiresAt: NOW + 4 * MIN,
      refreshToken: null,
      refreshTokenExpiresAt: null,
    });
    await expect(resolveGithubToken(USER, noRefreshValid, LOGIN, NOW)).resolves.toMatchObject({
      kind: 'ok',
      token: 'gho_old_access',
    });

    const noRefreshExpired = makeEnc({
      expiresAt: NOW - MIN,
      refreshToken: null,
      refreshTokenExpiresAt: null,
    });
    await expect(resolveGithubToken(USER, noRefreshExpired, LOGIN, NOW)).resolves.toEqual({
      kind: 'expired',
    });

    const refreshExpiredValid = makeEnc({
      expiresAt: NOW + 4 * MIN,
      refreshTokenExpiresAt: NOW - MIN,
    });
    await expect(resolveGithubToken(USER, refreshExpiredValid, LOGIN, NOW)).resolves.toMatchObject({
      kind: 'ok',
      token: 'gho_old_access',
    });

    const refreshExpiredAccessExpired = makeEnc({
      expiresAt: NOW - MIN,
      refreshTokenExpiresAt: NOW - MIN,
    });
    await expect(
      resolveGithubToken(USER, refreshExpiredAccessExpired, LOGIN, NOW),
    ).resolves.toEqual({ kind: 'expired' });
    expect(fetchMock).not.toHaveBeenCalled();
  });
});

describe('resolveGithubToken — 条件更新与并发竞争', () => {
  it('条件更新落空（并发请求先刷新成功）→ 重读新密文并用胜者 token，不重复刷新', async () => {
    const oldEnc = makeEnc({ expiresAt: NOW + 4 * MIN });
    const winnerEnc = encryptGithubToken({
      accessToken: 'gho_winner_access',
      refreshToken: 'ghr_winner_refresh',
      expiresAt: NOW + HOUR,
      refreshTokenExpiresAt: NOW + 30 * DAY,
    });
    seedRow(oldEnc, LOGIN);
    dbMock.loseUpdateWith = winnerEnc;
    const fetchMock = stubFetch([REFRESH_OK]);

    await expect(resolveGithubToken(USER, oldEnc, LOGIN, NOW)).resolves.toEqual({
      kind: 'ok',
      token: 'gho_winner_access',
      login: 'winner-gh',
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(dbMock.updateCalls).toHaveLength(1);
    expect(dbMock.selectCalls).toHaveLength(1);
    expect(dbMock.row?.githubTokenEnc).toBe(winnerEnc);
  });

  it('条件更新落空且重读发现已解绑 → unbound', async () => {
    const oldEnc = makeEnc({ expiresAt: NOW + 4 * MIN });
    seedRow(oldEnc);
    dbMock.loseUpdateUnbinds = true;
    stubFetch([REFRESH_OK]);

    await expect(resolveGithubToken(USER, oldEnc, LOGIN, NOW)).resolves.toEqual({
      kind: 'unbound',
    });
    expect(dbMock.selectCalls).toHaveLength(1);
  });

  it('条件更新抛错 → 本次仍返回刚刷新的 access token，并记录日志', async () => {
    const oldEnc = makeEnc({ expiresAt: NOW + 4 * MIN });
    seedRow(oldEnc);
    dbMock.updateError = true;
    stubFetch([REFRESH_OK]);

    await expect(resolveGithubToken(USER, oldEnc, LOGIN, NOW)).resolves.toEqual({
      kind: 'ok',
      token: 'gho_new_access',
      login: LOGIN,
    });
    expect(warnText()).toContain('[github-token] refresh persist failed: db update down');
    expect(warnText()).not.toContain('ghr_new_refresh');
  });
});
