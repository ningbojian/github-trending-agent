import { eq } from 'drizzle-orm';
import { db } from '../db/client.js';
import { kvCache } from '../db/schema.js';
import { shanghaiToday } from './time.js';

/**
 * 联想结果缓存：按「用户 × 北京日期」一天一次，避免每次点「机会」都烧一次 LLM。
 *
 * 为什么按天而不是按 attention 指纹：attention 一天内会因点击/收藏频繁变化，
 * 若把它纳入 key，用户每点一张卡片就重新调模型——省钱的目的直接落空。
 * 联想本来就不是秒级时效的东西，一天一次足够。
 *
 * 缓存值只存候选的结构化字段（不含渲染后的卡片），命中后由调用方重新渲染。
 * 任何读写异常都降级为「未命中」——缓存是省钱手段，绝不能让它把功能打挂。
 *
 * 口味变化（手动设置 / 红心反馈）**不删当天缓存**：缓存 key 自带北京日期，
 * 今天已预热的结果保持不变，明天的 key 天然是新的、会按新口味重新生成。
 * 这样「预热之后改口味」不会让下一次推送重新现算、又慢几分钟。
 */

const CACHE_PREFIX = 'association:v1:';

/** 北京时间次日零点前的毫秒数——让缓存恰好活到当天结束。 */
function ttlUntilTomorrow(now: Date): number {
  const tomorrow = new Date(now.getTime() + 24 * 60 * 60 * 1000);
  const day = shanghaiToday(tomorrow);
  const [year, month, date] = day.split('-').map(Number);
  const nextMidnightShanghai = Date.UTC(year, month - 1, date) - 8 * 60 * 60 * 1000;
  return Math.max(60_000, nextMidnightShanghai - now.getTime());
}

export function associationCacheKey(userid: string, now: Date = new Date()): string {
  return `${CACHE_PREFIX}${userid}:${shanghaiToday(now)}`;
}

/** 缓存里的候选——只保留重建 AssociationCandidate 所需的最小字段。 */
export interface CachedCandidate {
  fullName: string;
  description: string | null;
  stars: number;
  htmlUrl: string;
  matchedTheme: string;
  score: number;
  /**
   * 语言和主题：H5「感兴趣/不感兴趣」口味反馈要用（recordFeedback 需要
   * DigestCandidate 的 language/topics）。可选——旧归档没这两个字段也能读。
   */
  language?: string | null;
  topics?: string[];
  /**
   * 仓库中文简介（构建联想时顺手生成并缓存）。
   * 面板和企微卡片优先显示它；旧归档没有这个字段也能正常读。
   */
  summaryZh?: string;
  /**
   * 当天金币奖品的固定标记。
   *
   * 只在「当天第一批」归档里挑一个候选打上（第三名，不够就最后一名）；
   * 之后「换一批」追加新批次时原样保留。这样奖品不会随着新批次插入而漂移，
   * 领完后也能在当天列表里常驻，不用再依赖「第一个未领」动态推算。
   */
  pinned?: boolean;
}

function isCandidate(value: unknown): value is CachedCandidate {
  if (typeof value !== 'object' || value === null) return false;
  const c = value as Record<string, unknown>;
  const base =
    typeof c.fullName === 'string' &&
    typeof c.stars === 'number' &&
    typeof c.htmlUrl === 'string' &&
    typeof c.matchedTheme === 'string' &&
    typeof c.score === 'number' &&
    (c.description === null || typeof c.description === 'string');
  if (!base) return false;
  // 新字段可选，但出现时必须形状正确——脏数据不当候选
  if (c.language !== undefined && c.language !== null && typeof c.language !== 'string') return false;
  if (c.topics !== undefined && (!Array.isArray(c.topics) || !c.topics.every((t) => typeof t === 'string'))) return false;
  if (c.summaryZh !== undefined && typeof c.summaryZh !== 'string') return false;
  if (c.pinned !== undefined && typeof c.pinned !== 'boolean') return false;
  return true;
}

export async function readAssociationCache(
  userid: string,
  now: Date = new Date(),
): Promise<CachedCandidate[] | null> {
  try {
    const rows = await db()
      .select({ value: kvCache.value, expiresAt: kvCache.expiresAt })
      .from(kvCache)
      .where(eq(kvCache.key, associationCacheKey(userid, now)));
    const row = rows[0];
    if (!row) return null;
    const expiresAt =
      row.expiresAt instanceof Date
        ? row.expiresAt
        : new Date(String(row.expiresAt ?? ''));
    if (Number.isFinite(expiresAt.getTime()) && expiresAt.getTime() <= now.getTime()) {
      return null;
    }
    if (!Array.isArray(row.value) || !row.value.every(isCandidate)) return null;
    return row.value;
  } catch (err) {
    console.warn('[association] cache read failed:', err instanceof Error ? err.message : err);
    return null;
  }
}

export async function writeAssociationCache(
  userid: string,
  candidates: CachedCandidate[],
  now: Date = new Date(),
): Promise<void> {
  try {
    const value = candidates;
    const expiresAt = new Date(now.getTime() + ttlUntilTomorrow(now));
    await db()
      .insert(kvCache)
      .values({ key: associationCacheKey(userid, now), value, expiresAt })
      .onConflictDoUpdate({
        target: kvCache.key,
        set: { value, expiresAt },
      });
  } catch (err) {
    console.warn('[association] cache write failed:', err instanceof Error ? err.message : err);
  }
}
