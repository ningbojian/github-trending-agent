import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * 设备准入编排：已绑定 / 已确认设备 / 新设备去验证页 / 抓取器。
 * 验证码的发送与校验在 tests/join-verify.test.ts，状态机在 tests/panel-approval.test.ts，
 * 这里只测分支怎么选——本模块刻意不发任何消息。
 */

const hoisted = vi.hoisted(() => ({
  store: new Map<string, { value: unknown; expiresAt: Date }>(),
  fail: false,
}));

vi.mock('../src/db/client.js', () => {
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
import {
  hashPanelSecret,
  panelBindingKey,
  panelDeviceKey,
} from '../src/panel/session.js';

const TOKEN = 'payload.signature';
const USERID = 'alice';
const SID = 'Abcdefghijklmnop1234';
const SID_HASH = hashPanelSecret(SID);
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
});

describe('已信任的设备', () => {
  it('token 已绑这台设备 → 放行，续 90 天 Cookie', async () => {
    seedBinding([SID_HASH]);
    const result = await access();
    expect(result.kind).toBe('allow');
    if (result.kind !== 'allow') return;
    expect(result.setCookie).toContain('Max-Age=7776000');
  });

  it('设备登记表里有这台设备 → 把新 token 绑上并放行', async () => {
    hoisted.store.set(panelDeviceKey(USERID, SID_HASH), {
      value: { at: new Date(NOW).toISOString() },
      expiresAt: new Date(NOW + 90 * 24 * 60 * 60 * 1000),
    });
    const result = await access();
    expect(result.kind).toBe('allow');
    const binding = hoisted.store.get(panelBindingKey(TOKEN));
    expect((binding?.value as { sidHashes: string[] }).sidHashes).toContain(SID_HASH);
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
  it('浏览器导航 → waiting（交给验证码页，本模块不发消息、不写 Cookie）', async () => {
    await expect(access()).resolves.toEqual({ kind: 'waiting' });
    expect(hoisted.store.size).toBe(0);
  });

  it('链接预览/安全扫描器 → 推广页，不进验证流程', async () => {
    const result = await access({ headers: { 'sec-fetch-mode': 'cors' } });
    expect(result).toEqual({ kind: 'promo' });
  });
});

describe('异常', () => {
  it('读库失败 → unavailable，不是 promo（避免误把本人当访客）', async () => {
    hoisted.fail = true;
    await expect(access()).resolves.toEqual({ kind: 'unavailable' });
  });
});
