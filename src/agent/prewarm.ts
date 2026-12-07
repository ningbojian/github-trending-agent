import { eq } from 'drizzle-orm';
import { db } from '../db/client.js';
import { subscribers } from '../db/schema.js';
import { buildAssociations } from './association.js';
import { eligibleForPush } from './digest.js';
import { getDailySnapshot } from './digest-snapshot.js';
import { MAX_OPPORTUNITY_COUNT, normalizePreferences } from './preferences.js';
import { shanghaiMinutes, shanghaiToday } from './time.js';

/**
 * 推送预热：把「到点现算」拆成「提前算好，到点只发」。
 *
 * 为什么需要：定时器每 30 分钟才 tick 一次，而联想（机会）生成实测要
 * 40–160 秒。10:00 的推送如果等到 10:00 的 tick 才开始算，用户会在
 * 10:04 才收到——这就是「设了 10 点、每次 10:04 到」的根因。
 *
 * 预热只做两件最贵的事：
 * - 构建当天快照（`getDailySnapshot`，全局一次，有构建锁）；
 * - 为当天要收简报的人生成联想（`buildAssociations`，按用户按天缓存）。
 * 真正的发送仍然走 `pushDigests`，门控 / 抢占 / 发送逻辑一律不变。
 *
 * 安全边界：09:00 之前不预热。08:30 的抓取还没落库时构建快照会把昨天的
 * 数据缓存成「今天」，`getDailySnapshot` 之后虽然会按 dataDate 重建，但
 * 白烧一轮模型；宁可让 09:00 的首批用户按老路径慢一点。
 */

export type PrewarmScope = 'all' | 'upcoming';

export interface PrewarmOptions {
  scope?: PrewarmScope;
  /** 本轮预热的时间预算（毫秒）；超时后剩下的留给下一 tick。 */
  budgetMs?: number;
  clock?: () => number;
  now?: Date;
}

export interface PrewarmResult {
  users: number;
  opportunities: number;
  skipped: number;
}

/** 下一个半点（00 或 30 分）的当日分钟数；10:00 → 10:30，10:30 → 11:00。 */
export function nextPushSlotMinutes(now: Date): number {
  const minutes = shanghaiMinutes(now);
  return Math.floor(minutes / 30) * 30 + 30;
}

function pushTimeMinutes(pushTime: string): number {
  const [hour = '0', minute = '0'] = pushTime.split(':');
  return Number(hour) * 60 + Number(minute);
}

/**
 * 预热当天要发的简报（快照 + 机会）。
 *
 * - `scope: 'all'`：每日管线落库后调用，覆盖当天所有可发用户（含 09:00 档）；
 * - `scope: 'upcoming'`：每个 cron tick 调用，只预热「下一个半点」要发的人。
 *   兜底的是 scope=all 没覆盖到的变化：新订阅 / 间隔刚好到期 / 上一轮超预算或失败，
 *   以及用户刚改了推送时间。口味改动**不会**让当天缓存失效（次日 key 天然为空），
 *   所以这里不负责「改口味后重新生成」——那正是要避免的临推送现算。
 */
export async function prewarmDigests(
  options: PrewarmOptions = {},
): Promise<PrewarmResult> {
  const now = options.now ?? new Date();
  const scope = options.scope ?? 'upcoming';
  const clock = options.clock ?? Date.now;
  const budgetMs = options.budgetMs ?? 120_000;
  const startedAt = clock();
  const result: PrewarmResult = { users: 0, opportunities: 0, skipped: 0 };

  // 定时 tick 的预热在 09:00 前不跑：当天榜单还没抓完，构建出来的是昨天的池子。
  // 管线调用（scope=all）在抓取落库之后执行，不受这条限制。
  if (scope === 'upcoming' && shanghaiMinutes(now) < 9 * 60) return result;

  const slot = nextPushSlotMinutes(now);
  const today = shanghaiToday(now);

  let rows: Array<{
    wecomUserid: string;
    preferences: unknown;
    lastDigestAt: Date | null;
  }>;
  try {
    rows = await db()
      .select({
        wecomUserid: subscribers.wecomUserid,
        preferences: subscribers.preferences,
        lastDigestAt: subscribers.lastDigestAt,
      })
      .from(subscribers)
      .where(eq(subscribers.active, true));
  } catch (err) {
    console.error('[prewarm] list subscribers failed:', err);
    return result;
  }

  const targets = rows.filter((row) => {
    const prefs = normalizePreferences(row.preferences ?? {});
    if (!eligibleForPush(row.lastDigestAt ?? null, prefs.intervalDays, today)) {
      return false;
    }
    if (scope === 'all') return true;
    return pushTimeMinutes(prefs.pushTime) === slot;
  });
  // 不可发的人（间隔没到 / 不是这一档）也算 skipped：看指标时「今天共几人、预热了几人」一眼能对上。
  result.skipped += rows.length - targets.length;
  if (targets.length === 0) return result;

  // 快照是全局的：先建一次，后面每个用户的联想生成都能命中。
  // 失败也不阻断——联想缓存与快照互相独立，发送侧还有回退。
  try {
    await getDailySnapshot(now);
  } catch (err) {
    console.warn('[prewarm] snapshot failed:', err);
  }

  let handled = 0;
  for (const row of targets) {
    if (clock() - startedAt > budgetMs) {
      result.skipped += targets.length - handled;
      break;
    }
    handled += 1;
    const prefs = normalizePreferences(row.preferences ?? {});
    if (prefs.opportunityCount === 0) {
      result.skipped += 1;
      continue;
    }
    try {
      // 统一按上限 3 条预热：联想缓存按「用户 + 日期」存，发送侧再按用户当期条数截断。
      // 这样白天把机会条数从 1 调到 3 也能直接命中，不必等到第二天。
      const list = await buildAssociations(row.wecomUserid, {
        limit: MAX_OPPORTUNITY_COUNT,
        now,
      });
      result.users += 1;
      result.opportunities += list.length;
    } catch (err) {
      result.skipped += 1;
      console.warn('[prewarm] associations failed:', err);
    }
  }

  return result;
}
