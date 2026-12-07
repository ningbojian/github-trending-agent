import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * 设备准入编排：已绑定 / 已确认设备 / 新设备确认 / 转发与抓取器。
 * 状态机本身在 tests/panel-approval.test.ts，这里只测分支怎么选。
 */

const hoisted = vi.hoisted(() => ({
  store: new Map<string, { value: unknown; expiresAt: Date }>(),
  fail: false,
}));

const sendMock = vi.hoisted(() => ({ send: vi.fn(async () => {}) }));

vi.mock('../src/shared/wecom-api.js', () => ({
  sendWeComText: sendMock.send,
}));

vi.mock('../src/db/client.js', () => {
  function keyOf(condition: unknown): string | null {
    const chunks = (condition as { queryChunks?: unknown[] })?.queryChunks;
    if (!Array.isArray(chunks)) return null;
    for (const chunk of chunks) {
      const value = (chunk as { value?: unknown })?.value;
      if (
        typeof value === 'string' &&
        (value.startsWith('panel-bind:v1:') ||
          value.startsWith('panel-device:v1:') ||
          value.startsWith('panel-approve'))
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
          onConflictDoUpdate: async (opts: { set: { value: unknown; expiresAt?: Date } }) => {
            if (hoisted.fail) throw new Error('db down');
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
          if (hoisted.fail) throw new Error('db down');
          const key = keyOf(condition);
          if (key !== null) hoisted.store.delete(key);
        },
      }),
    }),
  };
});

import { checkPanelAccess } from '../src/panel/access.js';
import { resolveApproval } from '../src/panel/approval.js';
import {
  hashPanelSecret,
  panelBindingKey,
  panelDeviceKey,
  panelTokenHash,
} from '../src/panel/session.js';

const TOKEN = 'payload.signature';
const USERID = 'alice';
const SID = 'Abcdefghijklmnop1234';
const SID_HASH = hashPanelSecret(SID);
const TOKEN_HASH = panelTokenHash(TOKEN);
const NOW = Date.now();
const EXPIRES = NOW + 7 * 24 * 60 * 60 * 1000;
const NAV = { 'sec-fetch-mode': 'navigate', 'user-agent': 'Mozilla/5.0 (Windows NT 10.0)' };

function access(overrides: Partial<Parameters<typeof checkPanelAccess>[0]> = {}) {
  return checkPanelAccess({
    token: TOKEN,
    userid: USERID,
    expiresAt: EXPIRES,
    sid: SID,
    headers: NAV,
    now: NOW,
    ...overrides,
  });
}

function seedBinding(sidHashes: string[]) {
  hoisted.store.set(panelBindingKey(TOKEN), {
    value: { sidHashes },
    expiresAt: new Date(EXPIRES),
  });
}

beforeEach(() => {
  hoisted.store.clear();
  hoisted.fail = false;
  sendMock.send.mockClear();
  sendMock.send.mockResolvedValue(undefined);
});

describe('已信任的设备', () => {
  it('token 已绑这台设备 → 放行，续 90 天 Cookie，不发确认', async () => {
    seedBinding([SID_HASH]);
    const result = await access();
    expect(result.kind).toBe('allow');
    if (result.kind !== 'allow') return;
    expect(result.setCookie).toContain('Max-Age=7776000');
    expect(sendMock.send).not.toHaveBeenCalled();
  });

  it('设备登记表里有这台设备 → 把新 token 绑上并放行，不发确认', async () => {
    hoisted.store.set(panelDeviceKey(USERID, SID_HASH), {
      value: { at: new Date(NOW).toISOString() },
      expiresAt: new Date(NOW + 90 * 24 * 60 * 60 * 1000),
    });
    const result = await access();
    expect(result.kind).toBe('allow');
    const binding = hoisted.store.get(panelBindingKey(TOKEN));
    expect((binding?.value as { sidHashes: string[] }).sidHashes).toContain(SID_HASH);
    expect(sendMock.send).not.toHaveBeenCalled();
  });

  it('绑定列表满 8 台 → full', async () => {
    hoisted.store.set(panelDeviceKey(USERID, SID_HASH), {
      value: { at: 'x' },
      expiresAt: new Date(NOW + 1000),
    });
    seedBinding(Array.from({ length: 8 }, (_, i) => `sid${i}`));
    const result = await access();
    expect(result).toEqual({ kind: 'full' });
  });
});

describe('新设备', () => {
  it('浏览器导航 → 发一条确认消息，返回等待页与 10 分钟 Cookie', async () => {
    const result = await access();
    expect(result.kind).toBe('waiting');
    if (result.kind !== 'waiting') return;
    expect(result.code).toMatch(/^\d{4}$/);
    expect(result.setCookie).toContain('Max-Age=600');
    expect(sendMock.send).toHaveBeenCalledTimes(1);
    const [userid, text] = sendMock.send.mock.calls[0] as unknown as [string, string];
    expect(userid).toBe(USERID);
    expect(text).toContain(result.code);
    expect(text).toContain('允许');
  });

  it('同一设备刷新等待页 → 不再发消息', async () => {
    const first = await access();
    expect(first.kind).toBe('waiting');
    const second = await access({ now: NOW + 5000 });
    expect(second.kind).toBe('waiting');
    expect(sendMock.send).toHaveBeenCalledTimes(1);
  });

  it('本人允许后 → 放行、登记设备、写绑定', async () => {
    const first = await access();
    if (first.kind !== 'waiting') throw new Error('expected waiting');
    await resolveApproval(USERID, 'approve', first.code, NOW + 1000);

    const result = await access({ now: NOW + 2000 });
    expect(result.kind).toBe('allow');
    expect(hoisted.store.has(panelDeviceKey(USERID, SID_HASH))).toBe(true);
    const binding = hoisted.store.get(panelBindingKey(TOKEN));
    expect((binding?.value as { sidHashes: string[] }).sidHashes).toContain(SID_HASH);
    expect(sendMock.send).toHaveBeenCalledTimes(1);
  });

  it('本人拒绝 → 回推广页', async () => {
    const first = await access();
    if (first.kind !== 'waiting') throw new Error('expected waiting');
    await resolveApproval(USERID, 'deny', first.code, NOW + 1000);
    await expect(access({ now: NOW + 2000 })).resolves.toEqual({ kind: 'promo' });
  });

  it('链接预览/安全扫描器 → 推广页，不发确认', async () => {
    const result = await access({ headers: { 'sec-fetch-mode': 'cors' } });
    expect(result).toEqual({ kind: 'promo' });
    expect(sendMock.send).not.toHaveBeenCalled();
  });

  it('确认消息发送失败 → unavailable，并撤掉 pending（刷新可重试）', async () => {
    sendMock.send.mockRejectedValueOnce(new Error('wecom down'));
    const result = await access();
    expect(result).toEqual({ kind: 'unavailable' });
    // pending 被撤掉：再请求会重新创建（由发送成功与否决定）
    const retry = await access({ now: NOW + 1000 });
    expect(retry.kind).toBe('waiting');
    expect(sendMock.send).toHaveBeenCalledTimes(2);
  });

  it('60 秒内另一台新设备 → throttled', async () => {
    const first = await access();
    expect(first.kind).toBe('waiting');
    const second = await access({
      sid: 'Zyxwvutsrqponmlk9876',
      now: NOW + 5000,
    });
    expect(second).toEqual({ kind: 'throttled' });
    expect(sendMock.send).toHaveBeenCalledTimes(1);
  });
});

describe('异常', () => {
  it('读库失败 → unavailable，不是 promo（避免误把本人当访客）', async () => {
    hoisted.fail = true;
    await expect(access()).resolves.toEqual({ kind: 'unavailable' });
  });
});
