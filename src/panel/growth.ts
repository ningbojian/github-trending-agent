import { shanghaiToday } from '../agent/time.js';
import { readKv, writeKv } from '../tarot/kv.js';

/**
 * 成长：连续多少天打开过 H5 简报（或翻过塔罗）。
 *
 * 打开面板的计数走页面 JS 加载后的 ping，链接预览机器人不执行 JS，不会误记。
 * 五档形态和 pixel-icons 里的植物点阵一一对应。
 */
const GROWTH_PREFIX = 'tarot:growth:v1:'; // 沿用塔罗时期的 key，已有连续天数不清零
const GROWTH_TTL_MS = 365 * 24 * 60 * 60 * 1000;

export const GROWTH_STEPS = [
  { at: 1, level: 1, name: '种子', nameEn: 'Seed' },
  { at: 2, level: 2, name: '小苗', nameEn: 'Sprout' },
  { at: 4, level: 3, name: '开花', nameEn: 'Bloom' },
  { at: 7, level: 4, name: '小树', nameEn: 'Sapling' },
  { at: 12, level: 5, name: '结果', nameEn: 'Fruition' },
] as const;

export interface GrowthState {
  /** 连续天数（断一天从 1 重新开始）。 */
  days: number;
  level: number;
  name: string;
  /** 档位英文名；英文界面用。 */
  nameEn: string;
  /** 距离下一档还差几天；满级为 0。 */
  toNext: number;
  nextName: string | null;
  /** 下一档英文名；满级为 null。 */
  nextNameEn: string | null;
  /** 当前档位内的进度 0–100。 */
  pct: number;
}

interface StoredGrowth {
  days: number;
  lastDate: string;
}

/** 纯函数：天数 → 档位、进度、下一档。0 天也稳定落在「种子」。 */
export function growthStateOf(days: number): GrowthState {
  const safe = Number.isInteger(days) && days > 0 ? days : 0;
  const reached = GROWTH_STEPS.filter((step) => safe >= step.at);
  const current = reached.length > 0 ? reached[reached.length - 1]! : GROWTH_STEPS[0]!;
  const next = GROWTH_STEPS.find((step) => step.at > Math.max(safe, 1)) ?? null;
  const pct =
    next === null
      ? 100
      : Math.max(
          0,
          Math.min(100, Math.round(((safe - current.at) / (next.at - current.at)) * 100)),
        );
  return {
    days: safe,
    level: current.level,
    name: current.name,
    nameEn: current.nameEn,
    toNext: next === null ? 0 : next.at - safe,
    nextName: next?.name ?? null,
    nextNameEn: next?.nameEn ?? null,
    pct,
  };
}

function parseStored(value: unknown): StoredGrowth | null {
  if (typeof value !== 'object' || value === null) return null;
  const raw = value as { days?: unknown; lastDate?: unknown };
  if (
    typeof raw.days !== 'number' ||
    !Number.isInteger(raw.days) ||
    raw.days < 0 ||
    raw.days > 100_000
  ) {
    return null;
  }
  if (typeof raw.lastDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(raw.lastDate)) {
    return null;
  }
  return { days: raw.days, lastDate: raw.lastDate };
}

/** 「我的」页读成长；读不到按 0 天算，不让 KV 故障挡住页面。 */
export async function readGrowth(
  userid: string,
  now: Date = new Date(),
): Promise<GrowthState> {
  try {
    const stored = parseStored(await readKv(`${GROWTH_PREFIX}${userid}`, now));
    return growthStateOf(stored?.days ?? 0);
  } catch (err) {
    console.warn('[growth] read failed:', err instanceof Error ? err.message : err);
    return growthStateOf(0);
  }
}

/**
 * 记「今天来过」：打开 H5（页面 JS ping）或当天第一次翻塔罗。
 * 昨天也来过就 +1，断一天从 1 重来；同一天重复调用是幂等的。
 */
export async function bumpGrowth(
  userid: string,
  now: Date = new Date(),
): Promise<GrowthState> {
  const today = shanghaiToday(now);
  const yesterday = shanghaiToday(new Date(now.getTime() - 24 * 60 * 60 * 1000));
  try {
    const stored = parseStored(await readKv(`${GROWTH_PREFIX}${userid}`, now));
    if (stored !== null && stored.lastDate === today) {
      return growthStateOf(stored.days);
    }
    const days = stored !== null && stored.lastDate === yesterday ? stored.days + 1 : 1;
    await writeKv(`${GROWTH_PREFIX}${userid}`, { days, lastDate: today }, GROWTH_TTL_MS, now);
    return growthStateOf(days);
  } catch (err) {
    console.warn('[growth] bump failed:', err instanceof Error ? err.message : err);
    return growthStateOf(0);
  }
}
