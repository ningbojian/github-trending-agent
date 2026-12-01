import { describe, expect, it, vi } from 'vitest';

vi.mock('../src/db/client', () => ({ db: () => ({}) }));
vi.mock('../src/panel/click', () => ({
  loadUserClicks: vi.fn(async () => []),
}));

import {
  decayWeight,
  excludeSeen,
  HALF_LIFE_DAYS,
  type AttentionEntry,
} from '../src/agent/attention.js';

describe('decayWeight — 时间衰减', () => {
  const now = new Date('2026-12-02T00:00:00.000Z');

  it('半衰期 30 天：30 天前权重 0.5，60 天前 0.25', () => {
    expect(HALF_LIFE_DAYS).toBe(30);
    const d30 = new Date(now.getTime() - 30 * 86_400_000);
    const d60 = new Date(now.getTime() - 60 * 86_400_000);
    expect(decayWeight(d30, now)).toBeCloseTo(0.5, 5);
    expect(decayWeight(d60, now)).toBeCloseTo(0.25, 5);
  });

  it('今天权重 1，未来时间也夹到 1（不放大）', () => {
    expect(decayWeight(now, now)).toBe(1);
    const future = new Date(now.getTime() + 10 * 86_400_000);
    expect(decayWeight(future, now)).toBe(1);
  });

  it('90 天 = 3 个半衰期，只剩 12.5%', () => {
    const d90 = new Date(now.getTime() - 90 * 86_400_000);
    expect(decayWeight(d90, now)).toBeCloseTo(0.125, 5);
  });
});

describe('excludeSeen — 曝光去重', () => {
  const attention = new Map<string, AttentionEntry>([
    ['a/one', { repo: 'a/one', weight: 2, seen: true, source: 'both' }],
    ['b/two', { repo: 'b/two', weight: 0.3, seen: true, source: 'click' }],
  ]);

  it('剔除已看过的（不管权重高低）', () => {
    const candidates = [
      { fullName: 'a/one' },
      { fullName: 'c/three' },
      { fullName: 'B/TWO' }, // 大小写不敏感
    ];
    expect(excludeSeen(candidates, attention)).toEqual([{ fullName: 'c/three' }]);
  });

  it('空画像时全部保留', () => {
    const candidates = [{ fullName: 'a/one' }, { fullName: 'c/three' }];
    expect(excludeSeen(candidates, new Map())).toEqual(candidates);
  });
});
