import { describe, expect, it, vi } from 'vitest';

const hoisted = vi.hoisted(() => ({
  rows: [] as Array<{ key: string; value: unknown; expiresAt: Date }>,
  inserted: [] as Array<{ key: string; value: unknown; expiresAt: Date }>,
  doNothing: false,
}));

vi.mock('../src/db/client', () => ({
  db: () => ({
    select: () => ({
      from: () => ({
        where: () => {
          // 两条读路径：readAssociationArchives 直接 await where()，
          // readDay 走 .limit(1) 取当天那一行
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
          return hoisted.doNothing;
        },
      }),
    }),
  }),
}));

import {
  archiveKey,
  readAssociationArchives,
  writeAssociationArchive,
} from '../src/agent/association-archive.js';
import type { CachedCandidate } from '../src/agent/association-cache.js';

const CAND: CachedCandidate = {
  fullName: 'o/r',
  description: 'desc',
  stars: 100,
  htmlUrl: 'https://github.com/o/r',
  matchedTheme: 'agent',
  score: 1,
};

describe('association archive — 联想历史归档', () => {
  it('键含 userid 与日期', () => {
    expect(archiveKey('u1', '2026-12-03')).toBe('assoc-archive:v1:u1:2026-12-03');
  });

  it('空结果不入档', async () => {
    hoisted.inserted = [];
    await writeAssociationArchive('u1', [], new Date('2026-12-03T04:00:00.000Z'));
    expect(hoisted.inserted).toHaveLength(0);
  });

  it('写归档：TTL 14 天', async () => {
    hoisted.inserted = [];
    const now = new Date('2026-12-03T04:00:00.000Z');
    await writeAssociationArchive('u1', [CAND], now);
    expect(hoisted.inserted).toHaveLength(1);
    const ttlDays =
      (hoisted.inserted[0]!.expiresAt.getTime() - now.getTime()) / 86_400_000;
    expect(ttlDays).toBeCloseTo(14, 1);
  });

  it('同一天再写一批：追加而不是覆盖，新的排前面且去重', async () => {
    hoisted.inserted = [];
    const now = new Date('2026-12-03T04:00:00.000Z');
    const older: CachedCandidate = { ...CAND, fullName: 'old/repo' };
    hoisted.rows = [
      { key: archiveKey('u1', '2026-12-03'), value: [older, CAND], expiresAt: new Date(now.getTime() + 86400000) },
    ];
    const fresh: CachedCandidate = { ...CAND, fullName: 'new/repo' };
    await writeAssociationArchive('u1', [fresh, CAND], now);
    const written = hoisted.inserted[0]!.value as CachedCandidate[];
    // 新的一批在最前，重复的 CAND 不重复记，旧候选仍然留着
    expect(written.map((c) => c.fullName)).toEqual(['new/repo', 'o/r', 'old/repo']);
    hoisted.rows = [];
  });

  it('读归档：按日期倒序（今天在前）、跳过过期', async () => {
    const now = new Date('2026-12-03T04:00:00.000Z');
    hoisted.rows = [
      { key: archiveKey('u1', '2026-12-01'), value: [CAND], expiresAt: new Date(now.getTime() + 86400000) },
      { key: archiveKey('u1', '2026-12-03'), value: [CAND], expiresAt: new Date(now.getTime() + 86400000) },
      { key: archiveKey('u1', '2026-12-02'), value: [CAND], expiresAt: new Date(now.getTime() - 1000) }, // 过期
      { key: archiveKey('u1', 'bad'), value: 'not-array', expiresAt: new Date(now.getTime() + 86400000) },
    ];
    const archives = await readAssociationArchives('u1', 7, now);
    expect(archives.map((a) => a.date)).toEqual(['2026-12-03', '2026-12-01']);
  });

  it('limitDays 截断', async () => {
    const now = new Date('2026-12-03T04:00:00.000Z');
    hoisted.rows = ['01', '02', '03', '04'].map((d) => ({
      key: archiveKey('u1', `2026-12-${d}`),
      value: [CAND],
      expiresAt: new Date(now.getTime() + 86400000),
    }));
    const archives = await readAssociationArchives('u1', 2, now);
    expect(archives).toHaveLength(2);
  });
});
