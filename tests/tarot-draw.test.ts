import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * 塔罗：牌库完整性 + 每日抽牌的确定性/冻结/翻牌幂等。
 * DB 用队列 mock：select 按调用顺序弹结果，insert 记录写入的键值。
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

import {
  fillSlots,
  TAROT_BY_ID,
  TAROT_CARDS,
  TAROT_LENS_CARDS,
} from '../src/tarot/deck.js';
import {
  drawForUser,
  ensureDailyDraw,
  flipTarotCard,
  readTarotCollection,
  TAROT_SLOTS,
} from '../src/tarot/draw.js';

const NOW = new Date('2026-12-10T02:00:00.000Z'); // 北京 2026-12-10 10:00
const DAY_KEY = 'tarot:day:v1:u1:2026-12-10';
const COL_KEY = 'tarot:col:v1:u1';

describe('塔罗牌库', () => {
  it('22 张大阿卡纳，编号连续且不重复', () => {
    expect(TAROT_CARDS).toHaveLength(22);
    expect(TAROT_CARDS.map((card) => card.id).sort((a, b) => a - b)).toEqual(
      Array.from({ length: 22 }, (_, i) => i),
    );
  });

  it('三个隐藏视角的牌互不重叠，合起来正好 22 张', () => {
    const groups = Object.values(TAROT_LENS_CARDS);
    const all = groups.flat();
    expect(new Set(all).size).toBe(22);
    expect(groups.map((group) => group.length)).toEqual([7, 7, 8]);
    for (const card of TAROT_CARDS) {
      expect(TAROT_LENS_CARDS[card.lens]).toContain(card.id);
    }
  });

  it('44 个读法都有问题、宜、忌，词槽可填满', () => {
    for (const card of TAROT_CARDS) {
      for (const reading of [card.upright, card.reversed]) {
        expect(reading.question.length).toBeGreaterThan(0);
        expect(reading.good.length).toBeGreaterThan(0);
        expect(reading.bad.length).toBeGreaterThan(0);
        expect(reading.slots.length).toBeGreaterThanOrEqual(1);
        // 问题里的每个 {key} 都必须能在 slots 里找到
        const keys = [...reading.question.matchAll(/\{([^}]+)\}/g)].map((m) => m[1]);
        for (const key of keys) {
          expect(reading.slots.some((slot) => slot.key === key)).toBe(true);
        }
        const filled = fillSlots(reading, (values) => values[0]!);
        expect(filled).not.toContain('{');
        expect(filled).not.toContain('}');
      }
    }
  });
});

describe('每日抽牌', () => {
  beforeEach(() => {
    h.selects = [];
    h.inserted = [];
  });

  it('同一用户同一天永远同一副；三个视角各一张且互不重复', () => {
    const a = drawForUser('u1', '2026-12-10');
    const b = drawForUser('u1', '2026-12-10');
    expect(b).toEqual(a);
    expect(a.cards).toHaveLength(TAROT_SLOTS);
    expect(new Set(a.cards.map((card) => card.id)).size).toBe(TAROT_SLOTS);
    expect(TAROT_LENS_CARDS.self).toContain(a.cards[0]!.id);
    expect(TAROT_LENS_CARDS.others).toContain(a.cards[1]!.id);
    expect(TAROT_LENS_CARDS.world).toContain(a.cards[2]!.id);
    for (const card of a.cards) {
      expect(card.question).not.toContain('{');
      expect(TAROT_BY_ID.has(card.id)).toBe(true);
    }
  });

  it('换一天或换一个人会重新抽（不是全局同一副）', () => {
    const base = drawForUser('u1', '2026-12-10');
    const nextDay = drawForUser('u1', '2026-12-11');
    const otherUser = drawForUser('u2', '2026-12-10');
    expect(nextDay).not.toEqual(base);
    expect(otherUser).not.toEqual(base);
  });

  it('首次进页面生成并写档；再次进页面读档，不重抽', async () => {
    const first = await ensureDailyDraw('u1', NOW);
    expect(h.inserted).toHaveLength(1);
    expect(h.inserted[0]!.key).toBe(DAY_KEY);
    expect(h.inserted[0]!.value).toMatchObject({ date: '2026-12-10', flipped: [] });

    // 存档里的问题被改过也必须原样返回：这就是「抽过不再改」。
    const frozen = {
      date: '2026-12-10',
      cards: first.cards.map((card, i) => ({
        ...card,
        question: `冻结问题 ${i}`,
      })),
      flipped: [0],
    };
    h.selects = [
      [
        {
          value: frozen,
          expiresAt: new Date(NOW.getTime() + 86_400_000),
        },
      ],
    ];
    const again = await ensureDailyDraw('u1', NOW);
    expect(again.cards.map((card) => card.question)).toEqual([
      '冻结问题 0',
      '冻结问题 1',
      '冻结问题 2',
    ]);
    expect(again.flipped).toEqual([0]);
    expect(h.inserted).toHaveLength(1); // 没有重新写档
  });

  it('过期的存档不算数，重新生成', async () => {
    h.selects = [
      [
        {
          value: { date: '2026-12-10', cards: [], flipped: [] },
          expiresAt: new Date(NOW.getTime() - 1000),
        },
      ],
    ];
    const day = await ensureDailyDraw('u1', NOW);
    expect(day.cards).toHaveLength(TAROT_SLOTS);
    expect(h.inserted).toHaveLength(1);
  });

  it('翻牌幂等：第一次写档并集卡，重复点不再写', async () => {
    const day = drawForUser('u1', '2026-12-10');
    const dayRow = {
      value: day,
      expiresAt: new Date(NOW.getTime() + 86_400_000),
    };
    h.selects = [ [dayRow], [] ];
    const first = await flipTarotCard('u1', 1, NOW);
    expect(first?.fresh).toBe(true);
    expect(first?.firstOfDay).toBe(true);
    expect(first?.day.flipped).toEqual([1]);
    expect(first?.collection.ids).toEqual([day.cards[1]!.id]);
    expect(h.inserted.map((row) => row.key)).toEqual([DAY_KEY, COL_KEY]);

    // 第二次：读回已翻的档和收藏，什么也不写
    const flippedRow = {
      value: first!.day,
      expiresAt: dayRow.expiresAt,
    };
    const colRow = {
      value: first!.collection,
      expiresAt: new Date(NOW.getTime() + 365 * 86_400_000),
    };
    h.selects = [[flippedRow], [colRow]];
    h.inserted = [];
    const again = await flipTarotCard('u1', 1, NOW);
    expect(again?.fresh).toBe(false);
    expect(again?.firstOfDay).toBe(false);
    expect(again?.day.flipped).toEqual([1]);
    expect(h.inserted).toHaveLength(0);

    // 同一天翻第二张：写档，但不算「今天第一次」，成长不重复 +1
    h.selects = [[flippedRow], [colRow]];
    h.inserted = [];
    const second = await flipTarotCard('u1', 2, NOW);
    expect(second?.fresh).toBe(true);
    expect(second?.firstOfDay).toBe(false);
    expect(second?.day.flipped).toEqual([1, 2]);
  });

  it('槽位越界直接拒绝，不碰存储', async () => {
    expect(await flipTarotCard('u1', -1, NOW)).toBeNull();
    expect(await flipTarotCard('u1', 3, NOW)).toBeNull();
    expect(await flipTarotCard('u1', 1.5, NOW)).toBeNull();
    expect(h.selects).toHaveLength(0);
    expect(h.inserted).toHaveLength(0);
  });

  it('收藏只留合法编号，去重并排序', async () => {
    h.selects = [
      [
        {
          value: { ids: [21, 3, 3, 99, -1, 0] },
          expiresAt: new Date(NOW.getTime() + 86_400_000),
        },
      ],
    ];
    const collection = await readTarotCollection('u1', NOW);
    expect(collection.ids).toEqual([0, 3, 21]);
  });
});
