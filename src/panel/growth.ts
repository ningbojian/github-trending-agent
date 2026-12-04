import { readClaimDays } from './opportunity-claim.js';
import { shanghaiToday } from '../agent/time.js';

/**
 * 连续领奖天数 → 植物档位。
 *
 * 五档对应五种形态（种子/苗/花/小树/结果），阈值放在这里而不是散在视图里，
 * 调梯度只改这一个数组。第 1 天就有东西可看，满级 12 天封顶。
 */
export const GROWTH_STEPS = [
  { at: 1, level: 1, name: '种子' },
  { at: 2, level: 2, name: '小苗' },
  { at: 4, level: 3, name: '开花' },
  { at: 7, level: 4, name: '小树' },
  { at: 12, level: 5, name: '结果' },
] as const;

export interface GrowthState {
  /** 连续天数（今天没领、但昨天领了，今天仍算连着的——当天没过完不算断）。 */
  days: number;
  level: number;
  name: string;
  /** 下一档还差几天；满级为 0。 */
  toNext: number;
  nextName: string | null;
  /** 当前档内的进度，0–100；满级 100。 */
  pct: number;
  /** 今天领过没有。没领时文案是「领了变 N 天」，不是「已满级」。 */
  claimedToday: boolean;
}

/** YYYY-MM-DD 往前一天。用 UTC 算，避免本地时区把日期拨错。 */
function prevDay(date: string): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
}

/**
 * 从今天往回数连续有记录的天数。
 * 今天还没记录时，退一天继续数——用户上午打开，不该显示「连续 0 天」。
 */
export function streakOf(days: Set<string>, today: string, max = 40): number {
  let cursor = today;
  if (!days.has(cursor)) {
    cursor = prevDay(cursor);
    if (!days.has(cursor)) return 0;
  }
  let n = 0;
  while (days.has(cursor) && n < max) {
    n++;
    cursor = prevDay(cursor);
  }
  return n;
}

/** 天数 → 档位、下一档、进度。days 为 0 时返回 null（还没开始，不渲染）。 */
export function growthStateOf(days: number, claimedToday: boolean): GrowthState | null {
  if (days <= 0) return null;
  let idx = 0;
  for (let i = 0; i < GROWTH_STEPS.length; i++) {
    if (days >= GROWTH_STEPS[i]!.at) idx = i;
  }
  const cur = GROWTH_STEPS[idx]!;
  const next = GROWTH_STEPS[idx + 1] ?? null;
  const pct = next === null ? 100 : Math.round(((days - cur.at) / (next.at - cur.at)) * 100);
  return {
    days,
    level: cur.level,
    name: cur.name,
    toNext: next === null ? 0 : next.at - days,
    nextName: next?.name ?? null,
    pct: Math.max(0, Math.min(100, pct)),
    claimedToday,
  };
}

/** 读这用户的成长状态。读失败当作还没开始，页面照常开。 */
export async function readGrowth(userid: string, now: Date = new Date()): Promise<GrowthState | null> {
  const today = shanghaiToday(now);
  const days = await readClaimDays(userid, now);
  return growthStateOf(streakOf(days, today), days.has(today));
}
