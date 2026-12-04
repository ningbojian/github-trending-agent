import { describe, expect, it, vi } from 'vitest';
import { GROWTH_STEPS, growthStateOf, streakOf } from '../src/panel/growth.js';

// 纯函数测试不该拉起数据库：把读记录那层挡掉
vi.mock('../src/panel/opportunity-claim.js', () => ({ readClaimDays: vi.fn() }));

describe('连续领奖天数', () => {
  it('从今天往前连续数', () => {
    expect(streakOf(new Set(['2026-12-04', '2026-12-03', '2026-12-02']), '2026-12-04')).toBe(3);
  });

  it('今天还没领、昨天领了，今天仍算连着', () => {
    // 上午打开面板时不该显示「连续 0 天」——当天没过完，没断
    expect(streakOf(new Set(['2026-12-03', '2026-12-02']), '2026-12-04')).toBe(2);
  });

  it('断了一天就归零', () => {
    expect(streakOf(new Set(['2026-12-01']), '2026-12-04')).toBe(0);
  });

  it('今天和昨天都没有，也是零', () => {
    expect(streakOf(new Set<string>(), '2026-12-04')).toBe(0);
  });

  it('跨月能往前数', () => {
    expect(streakOf(new Set(['2026-12-01', '2026-11-30', '2026-11-29']), '2026-12-01')).toBe(3);
  });

  it('中间缺一天就从缺口断掉', () => {
    expect(
      streakOf(new Set(['2026-12-04', '2026-12-03', '2026-12-01', '2026-11-30']), '2026-12-04'),
    ).toBe(2);
  });
});

describe('天数换算档位', () => {
  it('五个阈值分别落在五档', () => {
    expect(growthStateOf(1, true)?.level).toBe(1);
    expect(growthStateOf(2, true)?.level).toBe(2);
    expect(growthStateOf(3, true)?.level).toBe(2);
    expect(growthStateOf(4, true)?.level).toBe(3);
    expect(growthStateOf(6, true)?.level).toBe(3);
    expect(growthStateOf(7, true)?.level).toBe(4);
    expect(growthStateOf(11, true)?.level).toBe(4);
    expect(growthStateOf(12, true)?.level).toBe(5);
  });

  it('满级不再给下一档', () => {
    const g = growthStateOf(14, true);
    expect(g).not.toBeNull();
    expect(g!.level).toBe(5);
    expect(g!.nextName).toBeNull();
    expect(g!.toNext).toBe(0);
    expect(g!.pct).toBe(100);
  });

  it('档内进度按区间算，不是按总天数', () => {
    // 第 4 天长到第 3 档，下一档在 7 天：进度 0%
    expect(growthStateOf(4, true)!.pct).toBe(0);
    // 第 6 天：距第 4 天 2 天，区间 3 天（4→7），约 67%
    expect(growthStateOf(6, true)!.pct).toBe(67);
  });

  it('还没开始不渲染', () => {
    expect(growthStateOf(0, false)).toBeNull();
    expect(growthStateOf(-1, false)).toBeNull();
  });

  it('pct 永远落在 0–100', () => {
    for (const s of GROWTH_STEPS) {
      const g = growthStateOf(s.at, true)!;
      expect(g.pct).toBeGreaterThanOrEqual(0);
      expect(g.pct).toBeLessThanOrEqual(100);
    }
  });

  it('把「今天领没领」原样带出去，文案要用', () => {
    expect(growthStateOf(5, false)!.claimedToday).toBe(false);
    expect(growthStateOf(5, true)!.claimedToday).toBe(true);
  });
});
