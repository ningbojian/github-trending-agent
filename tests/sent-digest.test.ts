import { describe, expect, it, vi } from 'vitest';

const hoisted = vi.hoisted(() => ({
  rows: [] as Array<{ key: string; value: unknown; expiresAt: Date }>,
  inserted: [] as Array<{ key: string; value: unknown; expiresAt: Date }>,
}));

vi.mock('../src/db/client', () => ({
  db: () => ({
    select: () => ({
      from: () => ({
        where: () => {
          const chain = {
            limit: async () => hoisted.rows.slice(0, 1),
            then: async (resolve: (v: unknown) => unknown) => resolve(hoisted.rows),
          };
          return chain;
        },
      }),
    }),
    insert: () => ({
      values: (row: { key: string; value: unknown; expiresAt: Date }) => ({
        onConflictDoUpdate: async () => {
          hoisted.inserted.push(row);
        },
      }),
    }),
  }),
}));

import { recordSentDigest, readSentDigests } from '../src/agent/sent-digest.js';

const ENTRY = {
  fullName: 'o/r',
  description: '一个仓库',
  stars: 100,
  htmlUrl: 'https://github.com/o/r',
  language: 'Go',
};

describe('已发简报存根', () => {
  it('按人按天落一份，TTL 30 天', async () => {
    hoisted.rows = [];
    hoisted.inserted = [];
    const now = new Date('2026-12-03T02:00:00.000Z');
    await recordSentDigest('u1', [ENTRY], now);
    expect(hoisted.inserted).toHaveLength(1);
    expect(hoisted.inserted[0]!.key).toBe('digest-sent:v1:u1:2026-12-03');
    const ttlDays = (hoisted.inserted[0]!.expiresAt.getTime() - now.getTime()) / 86_400_000;
    expect(ttlDays).toBeCloseTo(30, 1);
  });

  it('同一天补发「更多」批次是追加，不覆盖', async () => {
    hoisted.inserted = [];
    hoisted.rows = [
      {
        key: 'digest-sent:v1:u1:2026-12-03',
        value: [{ ...ENTRY, fullName: 'a/b' }],
        expiresAt: new Date('2027-01-01T00:00:00.000Z'),
      },
    ];
    await recordSentDigest('u1', [ENTRY, { ...ENTRY, fullName: 'a/b' }], new Date('2026-12-03T02:00:00.000Z'));
    const saved = hoisted.inserted[0]!.value as Array<{ fullName: string }>;
    expect(saved.map((s) => s.fullName)).toEqual(['a/b', 'o/r']);
    hoisted.rows = [];
  });

  it('摘要截到 120 字：存根不是正文', async () => {
    hoisted.inserted = [];
    hoisted.rows = [];
    await recordSentDigest('u1', [{ ...ENTRY, description: 'x'.repeat(400) }], new Date('2026-12-03T02:00:00.000Z'));
    const saved = hoisted.inserted[0]!.value as Array<{ description: string }>;
    expect(saved[0]!.description).toHaveLength(120);
  });

  it('读：按日期倒序、跳过过期与坏 key', async () => {
    const now = new Date('2026-12-03T02:00:00.000Z');
    hoisted.rows = [
      { key: 'digest-sent:v1:u1:2026-12-01', value: [ENTRY], expiresAt: new Date(now.getTime() + 86400000) },
      { key: 'digest-sent:v1:u1:2026-12-03', value: [ENTRY], expiresAt: new Date(now.getTime() + 86400000) },
      { key: 'digest-sent:v1:u1:2026-12-02', value: [ENTRY], expiresAt: new Date(now.getTime() - 1000) },
      { key: 'digest-sent:v1:u1:bad', value: [ENTRY], expiresAt: new Date(now.getTime() + 86400000) },
      { key: 'digest-sent:v1:u1:2026-11-30', value: [], expiresAt: new Date(now.getTime() + 86400000) },
    ];
    const digests = await readSentDigests('u1', 7, now);
    expect(digests.map((d) => d.date)).toEqual(['2026-12-03', '2026-12-01']);
  });

  it('空 userid 或空条目不写库', async () => {
    hoisted.inserted = [];
    await recordSentDigest('', [ENTRY]);
    await recordSentDigest('u1', []);
    expect(hoisted.inserted).toHaveLength(0);
  });
});
