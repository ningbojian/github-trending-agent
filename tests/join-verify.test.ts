import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * /api/join?t=… 的验证码流程（与加入页共用一个 URL）。
 *
 * 这里走真实链路：join handler → approval 状态机 → session 绑定，只有 DB 换成
 * 内存 kv、企微发送换成捕获数组。所以断言的是「点开链接到底会发生什么」，
 * 而不是某个函数被调了几次。
 */

const hoisted = vi.hoisted(() => ({
  store: new Map<string, { value: unknown; expiresAt: Date }>(),
  sent: [] as Array<{ userid: string; text: string }>,
}));

vi.mock('../src/db/client.js', () => {
  function keyOf(condition: unknown): string | null {
    const chunks = (condition as { queryChunks?: unknown[] })?.queryChunks;
    if (!Array.isArray(chunks)) return null;
    for (const chunk of chunks) {
      const value = (chunk as { value?: unknown })?.value;
      if (typeof value === 'string' && value.startsWith('panel-')) return value;
    }
    return null;
  }

  function rowsFor(condition: unknown): Array<{ value: unknown; expiresAt: Date }> {
    const key = keyOf(condition);
    const entry = key === null ? undefined : hoisted.store.get(key);
    return entry ? [{ value: entry.value, expiresAt: entry.expiresAt }] : [];
  }

  return {
    db: () => ({
      select: () => ({
        from: () => ({
          where: (condition: unknown) => {
            // 兼容两种用法：.where(eq(...)).limit(1) 与直接 await .where(eq(...))。
            const rows = rowsFor(condition);
            return Object.assign(rows, {
              limit: async () => rows,
            });
          },
        }),
      }),
      insert: () => ({
        values: (v: { key: string; value: unknown; expiresAt: Date }) => ({
          onConflictDoUpdate: async (opts: { set: { value: unknown; expiresAt?: Date } }) => {
            const previous = hoisted.store.get(v.key);
            hoisted.store.set(v.key, {
              value: opts.set.value,
              expiresAt: opts.set.expiresAt ?? previous?.expiresAt ?? v.expiresAt,
            });
          },
        }),
      }),
      delete: () => ({
        where: async (condition: unknown) => {
          const key = keyOf(condition);
          if (key !== null) hoisted.store.delete(key);
        },
      }),
    }),
  };
});

vi.mock('../src/panel/token.js', () => ({
  verifyPanelToken: (token: string) =>
    token === 'good-token'
      ? { userid: 'alice', version: 1, expiresAt: Date.now() + 24 * 60 * 60 * 1000 }
      : null,
}));

vi.mock('../src/shared/wecom-api.js', () => ({
  sendWeComText: async (userid: string, text: string) => {
    hoisted.sent.push({ userid, text });
  },
}));

vi.mock('../src/wecom/capacity', () => ({
  isWeComAccepting: async () => true,
}));

vi.mock('../src/wecom/join-qr', () => ({
  getJoinQrUrl: async () => null,
}));

vi.mock('../src/email/send', () => ({
  emailConfigured: () => true,
}));

import handler from '../api/join';

interface MockRes {
  statusCode: number;
  headers: Record<string, string>;
  body: string;
  status(code: number): MockRes;
  setHeader(name: string, value: string): MockRes;
  send(body: string): MockRes;
}

function mockRes(): MockRes {
  return {
    statusCode: 0,
    headers: {},
    body: '',
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    setHeader(name: string, value: string) {
      this.headers[name] = value;
      return this;
    },
    send(body: string) {
      this.body = body;
      return this;
    },
  };
}

const TOKEN = 'good-token';
const NAV = { 'sec-fetch-mode': 'navigate', 'user-agent': 'Mozilla/5.0 (Windows NT 10.0)' };

function sidFrom(res: MockRes): string {
  const match = /pulse_pending=([A-Za-z0-9_-]+)/.exec(res.headers['set-cookie'] ?? '');
  return match?.[1] ?? '';
}

function codeFrom(text: string): string {
  return /验证码：(\d{6})/.exec(text)?.[1] ?? '';
}

async function openVerify(): Promise<{ res: MockRes; sid: string; code: string }> {
  const first = mockRes();
  await handler({ method: 'GET', query: { t: TOKEN, verify: '1' }, headers: NAV }, first);
  const sid = sidFrom(first);
  const res = mockRes();
  await handler(
    {
      method: 'POST',
      query: { t: TOKEN },
      headers: { ...NAV, cookie: `pulse_pending=${sid}` },
      body: 'action=resend',
    },
    res,
  );
  return { res, sid, code: codeFrom(hoisted.sent[0]?.text ?? '') };
}

beforeEach(() => {
  hoisted.store.clear();
  hoisted.sent.length = 0;
});

describe('GET /api/join?t=…', () => {
  it('有效 token 但不带 verify → 默认显示 Join 公开页 + 主人验证入口，不主动发消息', async () => {
    const res = mockRes();
    await handler({ method: 'GET', query: { t: TOKEN }, headers: NAV }, res);
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain('订阅 Pulse 简报');
    expect(res.body).toContain('在微信里每天收简报');
    expect(res.body).toContain('这是私人面板链接');
    expect(res.body).toContain('我是链接主人，验证这台设备');
    expect(res.body).toContain(`verify=1`);
    expect(res.body).not.toContain('输入验证码');
    expect(hoisted.sent).toHaveLength(0);
    // 带私人 token 的主人入口页不能进公共缓存
    expect(res.headers['cache-control']).toBe('private, no-store');
    expect(res.headers['referrer-policy']).toBe('no-referrer');
  });

  it('从面板跳来（verify=1）→ 只展示验证页，不自动发验证码', async () => {
    const res = mockRes();
    await handler({ method: 'GET', query: { t: TOKEN, verify: '1' }, headers: NAV }, res);
    expect(res.statusCode).toBe(200);
    expect(hoisted.sent).toHaveLength(0);
    expect(res.body).toContain('输入验证码');
    expect(res.body).toContain('发送验证码');
    expect(res.body).toContain('去公开加入页');
    expect(res.body).toContain('href="/api/join"');
    expect(res.headers['cache-control']).toContain('no-store');
    expect(res.headers['set-cookie']).toContain('Path=/api/join');
    expect(res.headers['set-cookie']).toContain('Max-Age=180');
  });

  it('主动点发送验证码 → 才发一条 6 位码，3 分钟临时 Cookie，页面不显示验证码', async () => {
    const first = mockRes();
    await handler({ method: 'GET', query: { t: TOKEN, verify: '1' }, headers: NAV }, first);
    const sid = sidFrom(first);
    expect(hoisted.sent).toHaveLength(0);

    const res = mockRes();
    await handler(
      {
        method: 'POST',
        query: { t: TOKEN },
        headers: { ...NAV, cookie: `pulse_pending=${sid}` },
        body: 'action=resend',
      },
      res,
    );
    expect(res.statusCode).toBe(200);
    expect(hoisted.sent).toHaveLength(1);
    expect(hoisted.sent[0]?.userid).toBe('alice');
    const code = codeFrom(hoisted.sent[0]?.text ?? '');
    expect(code).toMatch(/^\d{6}$/);
    expect(res.body).not.toContain(code);
    expect(res.body).toContain('验证码已发到你的企业微信，3 分钟内有效');
    expect(res.headers['cache-control']).toContain('no-store');
  });

  it('刷新验证页 → 同一设备不重复发消息', async () => {
    const { sid } = await openVerify();
    expect(hoisted.sent).toHaveLength(1);
    const res = mockRes();
    await handler({
      method: 'GET',
      query: { t: TOKEN, verify: '1' },
      headers: { ...NAV, cookie: `pulse_pending=${sid}` },
    }, res);
    expect(hoisted.sent).toHaveLength(1);
    expect(res.body).toContain('验证码已发到你的企业微信');
  });

  it('token 无效 → 同一个 URL 回落到普通加入页', async () => {
    const res = mockRes();
    await handler({ method: 'GET', query: { t: 'bad-token' } }, res);
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain('订阅 Pulse 简报');
    expect(res.body).toContain('在微信里每天收简报');
    expect(res.headers['cache-control']).toContain('public');
    expect(res.body).not.toContain('我是链接主人');
  });
});

describe('POST /api/join?t=… 输入验证码', () => {
  it('正确 → 绑定设备、写 90 天 Cookie、跳回面板', async () => {
    const { sid, code } = await openVerify();
    const res = mockRes();
    await handler({
      method: 'POST',
      query: { t: TOKEN },
      headers: { ...NAV, cookie: `pulse_pending=${sid}` },
      body: `action=verify&code=${code}`,
    }, res);
    expect(res.statusCode).toBe(302);
    expect(res.headers.Location).toBe(`/api/panel?t=${TOKEN}`);
    expect(res.headers['set-cookie']).toContain('pulse_panel=');
    expect(res.headers['set-cookie']).toContain('Max-Age=7776000');
    const keys = [...hoisted.store.keys()];
    expect(keys.some((key) => key.startsWith('panel-device:v1:alice:'))).toBe(true);
    expect(keys.some((key) => key.startsWith('panel-bind:v1:'))).toBe(true);
  });

  it('输错 → 留在表单页并给出剩余次数', async () => {
    const { sid, code } = await openVerify();
    const wrong = code === '000000' ? '111111' : '000000';
    const res = mockRes();
    await handler({
      method: 'POST',
      query: { t: TOKEN },
      headers: { ...NAV, cookie: `pulse_pending=${sid}` },
      body: `action=verify&code=${wrong}`,
    }, res);
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain('验证码不对，还可以试 4 次');
  });

  it('非 6 位数字 → 不消耗尝试次数，直接提示格式', async () => {
    const { sid } = await openVerify();
    const res = mockRes();
    await handler({
      method: 'POST',
      query: { t: TOKEN },
      headers: { ...NAV, cookie: `pulse_pending=${sid}` },
      body: 'action=verify&code=12ab',
    }, res);
    expect(res.body).toContain('请输入 6 位数字验证码');
  });

  it('换一台设备用同一个验证码 → 不通过（码和 sid 绑定）', async () => {
    const { code } = await openVerify();
    const res = mockRes();
    await handler({
      method: 'POST',
      query: { t: TOKEN },
      headers: {
        ...NAV,
        cookie: 'pulse_pending=Zyxwvutsrqponmlk9876',
      },
      body: `action=verify&code=${code}`,
    }, res);
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain('验证码过期了');
  });
});

describe('POST /api/join?t=… 重新发送', () => {
  it('60 秒内重发 → 冷却提示，不再发第二条消息', async () => {
    const { sid } = await openVerify();
    const res = mockRes();
    await handler({
      method: 'POST',
      query: { t: TOKEN },
      headers: { ...NAV, cookie: `pulse_pending=${sid}` },
      body: 'action=resend',
    }, res);
    expect(hoisted.sent).toHaveLength(1);
    expect(res.body).toContain('秒后再试');
  });
});
