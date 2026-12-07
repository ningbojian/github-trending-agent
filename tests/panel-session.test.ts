import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * 设备身份层：Cookie 形状、绑定列表、设备登记表。
 * 「本人确认」的状态机在 tests/panel-approval.test.ts。
 */

const hoisted = vi.hoisted(() => ({
  store: new Map<string, { value: unknown; expiresAt: Date }>(),
  fail: false,
}));

vi.mock('../src/db/client.js', () => {
  /** 从 drizzle 的 eq 条件里认出我们自己的 key（测试里只用来选行）。 */
  function keyOf(condition: unknown): string | null {
    const chunks = (condition as { queryChunks?: unknown[] })?.queryChunks;
    if (!Array.isArray(chunks)) return null;
    for (const chunk of chunks) {
      const value = (chunk as { value?: unknown })?.value;
      if (
        typeof value === 'string' &&
        (value.startsWith('panel-bind:v1:') || value.startsWith('panel-device:v1:'))
      ) {
        return value;
      }
    }
    return null;
  }

  return {
    db: () => ({
      select: () => ({
        from: () => ({
          where: (condition: unknown) => ({
            limit: async () => {
              if (hoisted.fail) throw new Error('db down');
              const key = keyOf(condition);
              const entry = key === null ? undefined : hoisted.store.get(key);
              return entry ? [{ value: entry.value, expiresAt: entry.expiresAt }] : [];
            },
          }),
        }),
      }),
      insert: () => ({
        values: (v: { key: string; value: unknown; expiresAt: Date }) => ({
          onConflictDoUpdate: async (opts: { set: { value: unknown; expiresAt: Date } }) => {
            if (hoisted.fail) throw new Error('db down');
            hoisted.store.set(v.key, { value: opts.set.value, expiresAt: opts.set.expiresAt });
          },
        }),
      }),
      delete: () => ({ where: async () => {} }),
    }),
  };
});

import {
  addPanelBinding,
  describeDevice,
  generateSid,
  hashPanelSecret,
  isNavigationRequest,
  isPanelDevice,
  panelBindingKey,
  panelDeviceKey,
  panelSessionCookie,
  panelTokenHash,
  readCookie,
  readPanelBinding,
  rememberPanelDevice,
  validSid,
} from '../src/panel/session.js';

const TOKEN = 'payload.signature';
const FUTURE = () => new Date(Date.now() + 60 * 60 * 1000);
const PAST = () => new Date(Date.now() - 1000);

beforeEach(() => {
  hoisted.store.clear();
  hoisted.fail = false;
});

describe('cookie 与哈希', () => {
  it('从多个 Cookie 中取指定项，空值/缺失返回 null', () => {
    expect(readCookie('a=1; pulse_panel=abc; b=2', 'pulse_panel')).toBe('abc');
    expect(readCookie('pulse_panel=', 'pulse_panel')).toBeNull();
    expect(readCookie('a=1', 'pulse_panel')).toBeNull();
    expect(readCookie(undefined, 'pulse_panel')).toBeNull();
  });

  it('token 哈希稳定、不暴露原文', () => {
    const hash = panelTokenHash(TOKEN);
    expect(hash).toHaveLength(64);
    expect(hash).not.toContain(TOKEN);
    expect(panelTokenHash(TOKEN)).toBe(hash);
    expect(panelBindingKey(TOKEN)).toBe(`panel-bind:v1:${hash}`);
    expect(hashPanelSecret('sid')).toHaveLength(64);
  });

  it('sid 形状：生成的合法，太短/怪字符不合法', () => {
    const sid = generateSid();
    expect(validSid(sid)).toBe(true);
    expect(validSid('short')).toBe(false);
    expect(validSid('has space in it 1234567')).toBe(false);
    expect(validSid(null)).toBe(false);
  });

  it('Cookie 带 HttpOnly/Secure/SameSite=Lax，路径限定在面板端点', () => {
    const cookie = panelSessionCookie('abc', 90 * 24 * 3600);
    expect(cookie).toContain('pulse_panel=abc');
    expect(cookie).toContain('HttpOnly');
    expect(cookie).toContain('Secure');
    expect(cookie).toContain('SameSite=Lax');
    expect(cookie).toContain('Path=/api/panel');
    expect(cookie).toContain('Max-Age=7776000');
  });
});

describe('isNavigationRequest — 只有人点开的页面才触发确认', () => {
  it('浏览器顶层导航：放行', () => {
    expect(isNavigationRequest({ 'sec-fetch-mode': 'navigate' })).toBe(true);
  });

  it('页面内 fetch/cors、爬虫 UA 都不算', () => {
    expect(isNavigationRequest({ 'sec-fetch-mode': 'cors' })).toBe(false);
    expect(isNavigationRequest({ 'user-agent': 'curl/8.0', accept: '*/*' })).toBe(false);
    expect(isNavigationRequest({ 'user-agent': 'Mozilla/5.0 WeChat/8.0', accept: '*/*' })).toBe(
      false,
    );
  });

  it('老浏览器不发 Sec-Fetch-*：UA + Accept 兜底放行', () => {
    expect(
      isNavigationRequest({
        'user-agent': 'Mozilla/5.0 (iPhone; CPU iPhone OS 16_0 like Mac OS X)',
        accept: 'text/html,application/xhtml+xml',
      }),
    ).toBe(true);
  });

  it('大小写不同的头也能认出来', () => {
    expect(isNavigationRequest({ 'Sec-Fetch-Mode': 'navigate' })).toBe(true);
  });
});

describe('describeDevice — 只给本人看，不参与鉴权', () => {
  it('iPhone + 微信 / Android + 企微 / Windows', () => {
    expect(
      describeDevice({
        'user-agent':
          'Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) MicroMessenger/8.0',
      }),
    ).toBe('iPhone/iPad · 微信');
    expect(
      describeDevice({ 'user-agent': 'Mozilla/5.0 (Linux; Android 14) wxwork/4.1' }),
    ).toBe('Android 手机 · 企业微信');
    expect(
      describeDevice({ 'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64)' }),
    ).toBe('Windows 电脑');
  });

  it('认不出就给「未知设备」，不抛错', () => {
    expect(describeDevice({})).toBe('未知设备');
  });
});

describe('token 绑定列表', () => {
  it('没有绑定/已过期 → null', async () => {
    await expect(readPanelBinding(TOKEN)).resolves.toBeNull();
    hoisted.store.set(panelBindingKey(TOKEN), {
      value: { sidHashes: ['a'] },
      expiresAt: PAST(),
    });
    await expect(readPanelBinding(TOKEN)).resolves.toBeNull();
  });

  it('读出 sid 哈希列表；坏值当空列表', async () => {
    hoisted.store.set(panelBindingKey(TOKEN), {
      value: { sidHashes: ['a', 'b'] },
      expiresAt: FUTURE(),
    });
    await expect(readPanelBinding(TOKEN)).resolves.toMatchObject({ sidHashes: ['a', 'b'] });

    hoisted.store.set(panelBindingKey(TOKEN), { value: { nope: 1 }, expiresAt: FUTURE() });
    await expect(readPanelBinding(TOKEN)).resolves.toMatchObject({ sidHashes: [] });
  });

  it('追加设备：去重、保留已有', async () => {
    const expiresAt = Date.now() + 60 * 60 * 1000;
    await addPanelBinding(TOKEN, 'a', expiresAt);
    await addPanelBinding(TOKEN, 'b', expiresAt);
    await addPanelBinding(TOKEN, 'a', expiresAt);
    const binding = await readPanelBinding(TOKEN);
    expect(binding?.sidHashes).toEqual(['a', 'b']);
  });

  it('最多 8 台：满了再绑返回 false，不覆盖已有列表', async () => {
    const hashes = Array.from({ length: 8 }, (_, i) => `sid${i}`);
    hoisted.store.set(panelBindingKey(TOKEN), {
      value: { sidHashes: hashes },
      expiresAt: FUTURE(),
    });
    await expect(
      addPanelBinding(TOKEN, 'sid-new', Date.now() + 60 * 60 * 1000),
    ).resolves.toBe(false);
    const binding = await readPanelBinding(TOKEN);
    expect(binding?.sidHashes).toEqual(hashes);
  });

  it('读库失败向上抛——鉴权不能 fail-open', async () => {
    hoisted.fail = true;
    await expect(readPanelBinding(TOKEN)).rejects.toThrow('db down');
  });
});

describe('设备登记表（90 天）', () => {
  it('确认过的设备：未过期 true，过期 false', async () => {
    hoisted.store.set(panelDeviceKey('alice', 'sidhash'), {
      value: { at: 'x' },
      expiresAt: FUTURE(),
    });
    await expect(isPanelDevice('alice', 'sidhash')).resolves.toBe(true);

    hoisted.store.set(panelDeviceKey('alice', 'sidhash'), {
      value: { at: 'x' },
      expiresAt: PAST(),
    });
    await expect(isPanelDevice('alice', 'sidhash')).resolves.toBe(false);
  });

  it('写下后 TTL 约 90 天', async () => {
    await rememberPanelDevice('alice', 'sidhash');
    const row = hoisted.store.get(panelDeviceKey('alice', 'sidhash'));
    expect(row).toBeDefined();
    const days = (row!.expiresAt.getTime() - Date.now()) / (24 * 60 * 60 * 1000);
    expect(days).toBeGreaterThan(89);
    expect(days).toBeLessThanOrEqual(90);
  });
});
