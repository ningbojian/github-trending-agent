import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * 成长：连续打开简报的天数 → 五档形态。
 * 和塔罗共用 KV，mock 方式与 tarot-draw 一致：select 弹队列，insert 记写入。
 */

const h = vi.hoisted(() => ({
  selects: [] as Array<Array<{ value: unknown; expiresAt: Date }>>,
  inserted: [] as Array<{ key: string; value: unknown; expiresAt: Date }>,
}));

vi.mock('../src/db/client', () => ({
  db: () => ({
    select: () => ({
      from: () => ({
        where: () => ({
          limit: async () => h.selects.shift() ?? [],
        }),
      }),
    }),
    insert: () => ({
      values: (row: { key: string; value: unknown; expiresAt: Date }) => ({
        onConflictDoUpdate: async () => {
          h.inserted.push(row);
        },
      }),
    }),
  }),
}));

import { bumpGrowth, growthStateOf, readGrowth } from '../src/panel/growth.js';

const NOW = new Date('2026-12-10T02:00:00.000Z'); // 北京 2026-12-10 10:00
const KEY = 'tarot:growth:v1:u1';
const future = () => new Date(NOW.getTime() + 86_400_000);

describe('成长档位', () => {
  it('0 / 1 / 2 / 4 / 7 / 12 天分别落在种子到结果', () => {
    expect(growthStateOf(0)).toMatchObject({
      level: 1,
      name: '种子',
      toNext: 2,
      nextName: '小苗',
      pct: 0,
    });
    expect(growthStateOf(1)).toMatchObject({ level: 1, name: '种子', toNext: 1 });
    expect(growthStateOf(2)).toMatchObject({
      level: 2,
      name: '小苗',
      toNext: 2,
      nextName: '开花',
    });
    expect(growthStateOf(3)).toMatchObject({ level: 2, name: '小苗', pct: 50 });
    expect(growthStateOf(4)).toMatchObject({ level: 3, name: '开花' });
    expect(growthStateOf(7)).toMatchObject({ level: 4, name: '小树' });
    expect(growthStateOf(12)).toMatchObject({
      level: 5,
      name: '结果',
      toNext: 0,
      nextName: null,
      pct: 100,
    });
    expect(growthStateOf(99).level).toBe(5);
  });
});

describe('连续天数', () => {
  beforeEach(() => {
    h.selects = [];
    h.inserted = [];
  });

  it('第一次来过从 1 开始，写进 growth key', async () => {
    h.selects = [[]];
    const state = await bumpGrowth('u1', NOW);
    expect(state.days).toBe(1);
    expect(h.inserted).toHaveLength(1);
    expect(h.inserted[0]!.key).toBe(KEY);
    expect(h.inserted[0]!.value).toEqual({ days: 1, lastDate: '2026-12-10' });
  });

  it('同一天重复打开不加天数，也不重复写', async () => {
    h.selects = [[{ value: { days: 3, lastDate: '2026-12-10' }, expiresAt: future() }]];
    const state = await bumpGrowth('u1', NOW);
    expect(state.days).toBe(3);
    expect(h.inserted).toHaveLength(0);
  });

  it('昨天也来过就 +1；断一天从 1 重来', async () => {
    h.selects = [[{ value: { days: 5, lastDate: '2026-12-09' }, expiresAt: future() }]];
    expect((await bumpGrowth('u1', NOW)).days).toBe(6);
    expect(h.inserted[0]!.value).toEqual({ days: 6, lastDate: '2026-12-10' });

    h.selects = [[{ value: { days: 5, lastDate: '2026-12-08' }, expiresAt: future() }]];
    h.inserted = [];
    expect((await bumpGrowth('u1', NOW)).days).toBe(1);
    expect(h.inserted[0]!.value).toEqual({ days: 1, lastDate: '2026-12-10' });
  });

  it('读取时只按存档天数算；读不到或坏数据都是 0 天', async () => {
    h.selects = [[{ value: { days: 2, lastDate: '2026-12-09' }, expiresAt: future() }]];
    expect(await readGrowth('u1', NOW)).toMatchObject({ days: 2, level: 2, name: '小苗' });

    h.selects = [[]];
    expect(await readGrowth('u1', NOW)).toMatchObject({ days: 0, level: 1, name: '种子' });

    h.selects = [[{ value: { days: -1, lastDate: 'x' }, expiresAt: future() }]];
    expect(await readGrowth('u1', NOW)).toMatchObject({ days: 0 });
  });
});
