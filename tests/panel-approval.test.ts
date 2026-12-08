import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * 本人确认状态机：新设备请求 → 企微收到验证码 → 页面输入（或微信回复允许/拒绝）。
 * 这里用内存 kv 模拟 pending/编号/最新指针/节流四类 key。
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
      if (typeof value === 'string' && value.startsWith('panel-approve')) return value;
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

import {
  approvalMessage,
  beginApproval,
  cancelApproval,
  markApprovalSent,
  readApprovalState,
  resolveApproval,
  verifyApprovalCode,
} from '../src/panel/approval.js';

const NOW = Date.parse('2026-12-07T02:00:00Z');
const TOKEN_HASH = 'tokenhash';
const SID_HASH = 'sidhash';

function begin(overrides: Partial<Parameters<typeof beginApproval>[0]> = {}) {
  return beginApproval({
    userid: 'alice',
    tokenHash: TOKEN_HASH,
    sidHash: SID_HASH,
    platform: 'Windows 电脑 · 微信',
    now: NOW,
    ...overrides,
  });
}

beforeEach(() => {
  hoisted.store.clear();
  hoisted.fail = false;
});

describe('beginApproval', () => {
  it('第一次请求：生成 6 位验证码，写 pending / 编号索引 / 最新指针', async () => {
    const result = await begin();
    expect(result.kind).toBe('new');
    if (result.kind !== 'new') return;
    expect(result.code).toMatch(/^\d{6}$/);
    expect(hoisted.store.size).toBe(3);
  });

  it('同一设备刷新：返回 waiting，不重复生成请求', async () => {
    const first = await begin();
    expect(first.kind).toBe('new');
    const second = await begin({ now: NOW + 3000 });
    expect(second).toEqual({
      kind: 'waiting',
      code: first.kind === 'new' ? first.code : '',
    });
    expect(hoisted.store.size).toBe(3);
  });

  it('60 秒内换一台新设备请求：throttled，不再打扰本人', async () => {
    const first = await begin();
    expect(first.kind).toBe('new');
    await markApprovalSent('alice', NOW);
    const second = await begin({ sidHash: 'other-sid', now: NOW + 10_000 });
    expect(second).toEqual({ kind: 'throttled' });
  });

  it('过了节流窗口，新设备可以重新发起', async () => {
    await markApprovalSent('alice', NOW);
    const later = await begin({ sidHash: 'other-sid', now: NOW + 61_000 });
    expect(later.kind).toBe('new');
  });

  it('pending 3 分钟过期后重新发起，旧验证码作废', async () => {
    const first = await begin();
    if (first.kind !== 'new') throw new Error('expected new');
    // 2 分钟内仍是 waiting——有效期是 3 分钟，不是 10 分钟。
    await expect(begin({ now: NOW + 2 * 60 * 1000 })).resolves.toEqual({
      kind: 'waiting',
      code: first.code,
    });
    const later = await begin({ now: NOW + 3 * 60 * 1000 + 1 });
    expect(later.kind).toBe('new');
    if (later.kind !== 'new') return;
    expect(later.code).not.toBe(first.code);
  });
});

describe('resolveApproval', () => {
  it('本人回复「允许 编号」→ approved', async () => {
    const started = await begin();
    if (started.kind !== 'new') throw new Error('expected new');
    const result = await resolveApproval('alice', 'approve', started.code, NOW + 1000);
    expect(result.ok).toBe(true);
    expect(result.text).toContain('已允许');
    await expect(readApprovalState(TOKEN_HASH, SID_HASH, NOW + 2000)).resolves.toBe('approved');
    await expect(begin({ now: NOW + 2000 })).resolves.toEqual({ kind: 'approved' });
  });

  it('本人回复「拒绝 编号」→ denied', async () => {
    const started = await begin();
    if (started.kind !== 'new') throw new Error('expected new');
    const result = await resolveApproval('alice', 'deny', started.code, NOW + 1000);
    expect(result.ok).toBe(true);
    expect(result.text).toContain('已拒绝');
    await expect(begin({ now: NOW + 2000 })).resolves.toEqual({ kind: 'denied' });
  });

  it('不带编号时用最近一次请求', async () => {
    const started = await begin();
    if (started.kind !== 'new') throw new Error('expected new');
    const result = await resolveApproval('alice', 'approve', undefined, NOW + 1000);
    expect(result.ok).toBe(true);
    await expect(readApprovalState(TOKEN_HASH, SID_HASH, NOW + 2000)).resolves.toBe('approved');
  });

  it('编号按用户隔离：别人拿到编号也批不了', async () => {
    const started = await begin();
    if (started.kind !== 'new') throw new Error('expected new');
    const result = await resolveApproval('bob', 'approve', started.code, NOW + 1000);
    expect(result.ok).toBe(false);
    expect(result.text).toContain('没有找到');
    await expect(readApprovalState(TOKEN_HASH, SID_HASH, NOW + 2000)).resolves.toBe('pending');
  });

  it('编号过期 / 请求过期 / 重复处理都给出明确文案', async () => {
    const missing = await resolveApproval('alice', 'approve', '0000', NOW);
    expect(missing.ok).toBe(false);

    const started = await begin();
    if (started.kind !== 'new') throw new Error('expected new');
    const expired = await resolveApproval(
      'alice',
      'approve',
      started.code,
      NOW + 11 * 60 * 1000,
    );
    expect(expired.ok).toBe(false);
    expect(expired.text).toContain('过期');

    await resolveApproval('alice', 'approve', started.code, NOW + 1000);
    const again = await resolveApproval('alice', 'approve', started.code, NOW + 2000);
    expect(again.ok).toBe(false);
    expect(again.text).toContain('已经允许');
  });

  it('没有待确认请求时，不带编号回复给出提示', async () => {
    const result = await resolveApproval('alice', 'approve', undefined, NOW);
    expect(result.ok).toBe(false);
    expect(result.text).toContain('没有待确认');
  });
});

describe('readApprovalState / cancelApproval', () => {
  it('状态随 pending 走；过期返回 expired', async () => {
    await expect(readApprovalState(TOKEN_HASH, SID_HASH, NOW)).resolves.toBe('expired');
    await begin();
    await expect(readApprovalState(TOKEN_HASH, SID_HASH, NOW + 1000)).resolves.toBe('pending');
    await expect(
      readApprovalState(TOKEN_HASH, SID_HASH, NOW + 11 * 60 * 1000),
    ).resolves.toBe('expired');
  });

  it('取消后 pending 与编号都被删掉', async () => {
    const started = await begin();
    if (started.kind !== 'new') throw new Error('expected new');
    await cancelApproval(TOKEN_HASH, SID_HASH);
    await expect(readApprovalState(TOKEN_HASH, SID_HASH, NOW + 1000)).resolves.toBe('expired');
    const result = await resolveApproval('alice', 'approve', started.code, NOW + 1000);
    expect(result.ok).toBe(false);
  });
});

describe('approvalMessage', () => {
  it('带 6 位验证码、设备描述、3 分钟有效期，且不要求用户回复指令', () => {
    const text = approvalMessage('482913', 'Windows 电脑 · 微信');
    expect(text).toContain('482913');
    expect(text).toContain('Windows 电脑 · 微信');
    expect(text).toContain('3 分钟');
    expect(text).toContain('别把验证码发给任何人');
    expect(text).not.toContain('允许');
    expect(text).not.toContain('回复');
  });
});

describe('verifyApprovalCode', () => {
  it('输入正确验证码 → approved', async () => {
    const started = await begin();
    if (started.kind !== 'new') throw new Error('expected new');
    const result = await verifyApprovalCode(
      TOKEN_HASH,
      SID_HASH,
      started.code,
      NOW + 1000,
    );
    expect(result).toEqual({ kind: 'approved' });
    await expect(readApprovalState(TOKEN_HASH, SID_HASH, NOW + 2000)).resolves.toBe('approved');
  });

  it('输错 → wrong 并返回剩余次数；满 5 次 → too_many，pending 作废', async () => {
    const started = await begin();
    if (started.kind !== 'new') throw new Error('expected new');
    const wrong = started.code === '000000' ? '111111' : '000000';
    for (let attempt = 1; attempt <= 4; attempt += 1) {
      const result = await verifyApprovalCode(TOKEN_HASH, SID_HASH, wrong, NOW + attempt);
      expect(result).toEqual({ kind: 'wrong', remaining: 5 - attempt });
    }
    const last = await verifyApprovalCode(TOKEN_HASH, SID_HASH, wrong, NOW + 5);
    expect(last).toEqual({ kind: 'too_many' });
    // 作废后连正确码也不能再用，必须重新获取。
    await expect(
      verifyApprovalCode(TOKEN_HASH, SID_HASH, started.code, NOW + 6),
    ).resolves.toEqual({ kind: 'expired' });
  });

  it('验证码和本机 sid 绑定：换一台设备用同一个码 → expired', async () => {
    const started = await begin();
    if (started.kind !== 'new') throw new Error('expected new');
    const result = await verifyApprovalCode(
      TOKEN_HASH,
      'other-sid-hash',
      started.code,
      NOW + 1000,
    );
    expect(result).toEqual({ kind: 'expired' });
  });

  it('超过 3 分钟 → expired', async () => {
    const started = await begin();
    if (started.kind !== 'new') throw new Error('expected new');
    const result = await verifyApprovalCode(
      TOKEN_HASH,
      SID_HASH,
      started.code,
      NOW + 3 * 60 * 1000 + 1,
    );
    expect(result).toEqual({ kind: 'expired' });
  });

  it('已被微信回复拒绝 → denied，页面不再接受输入', async () => {
    const started = await begin();
    if (started.kind !== 'new') throw new Error('expected new');
    await resolveApproval('alice', 'deny', started.code, NOW + 1000);
    await expect(
      verifyApprovalCode(TOKEN_HASH, SID_HASH, started.code, NOW + 2000),
    ).resolves.toEqual({ kind: 'denied' });
  });
});
