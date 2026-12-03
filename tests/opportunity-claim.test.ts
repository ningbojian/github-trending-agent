import { describe, expect, it, vi } from 'vitest';

const hoisted = vi.hoisted(() => ({
  store: new Map<string, { value: unknown; expiresAt: Date }>(),
}));

vi.mock('../src/config', () => ({
  env: { TOKEN_ENCRYPT_KEY: 'test-key-for-claim-tokens' },
}));

vi.mock('../src/db/client.js', () => ({
  db: () => ({
    select: () => ({
      from: () => ({
        where: () => ({
          limit: async () => {
            const [entry] = hoisted.store.entries();
            return entry ? [{ value: entry[1].value, expiresAt: entry[1].expiresAt }] : [];
          },
        }),
      }),
    }),
    insert: () => ({
      values: (v: { key: string; value: unknown; expiresAt: Date }) => ({
        onConflictDoUpdate: async () => {
          hoisted.store.set(v.key, { value: v.value, expiresAt: v.expiresAt });
        },
      }),
    }),
  }),
}));

import { claimKey, lockOpportunity, readClaims, verifyLock } from '../src/panel/opportunity-claim.js';

const NOW = new Date('2026-12-03T10:00:00Z');

describe('顶金币领取记录', () => {
  it('key 按用户 × 北京日分片', () => {
    expect(claimKey('u1', '2026-12-03')).toBe('opp-claim:v1:u1:2026-12-03');
  });

  it('锁定凭证绑用户+项目+日期，改任一即失效', () => {
    const lock = lockOpportunity('u1', 'o/r', NOW);
    expect(verifyLock('u1', 'o/r', lock, NOW)).toBe(true);
    expect(verifyLock('u2', 'o/r', lock, NOW)).toBe(false);
    expect(verifyLock('u1', 'o/other', lock, NOW)).toBe(false);
    expect(verifyLock('u1', 'o/r', lock, new Date('2026-12-04T10:00:00Z'))).toBe(false);
  });

  it('读取已领集合：空库返回空集', async () => {
    hoisted.store.clear();
    expect((await readClaims('u1', NOW)).size).toBe(0);
  });
});
