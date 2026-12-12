import { eq, like } from 'drizzle-orm';
import { db } from '../db/client.js';
import { escapeLike } from '../db/like.js';
import { kvCache } from '../db/schema.js';
import { shanghaiToday } from './time.js';
import type { CachedCandidate } from './association-cache.js';

/**
 * 联想结果归档：支撑 H5「机会」页按日期往下堆的时间流。
 *
 * 和 association-cache 的区别：
 * - cache 是省钱手段，TTL 到次日零点，过期就丢；
 * - archive 是给用户回看的历史，TTL 14 天，同一天的联想只写一次。
 *
 * 为什么不直接延长 cache 的 TTL：cache 的语义是「当天别重算」，未来若加
 * 「刷新」类功能会覆盖它；归档是只追加的历史，两者解耦更安全。
 * 读写异常一律降级：归档是展示增强，绝不能让联想主链路挂掉。
 */

const ARCHIVE_PREFIX = 'assoc-archive:v1:';
/** 保留 14 天——和面板历史简报的窗口一致。 */
const ARCHIVE_TTL_MS = 14 * 24 * 60 * 60 * 1000;

/**
 * 归档窗口（天）。机会页读归档、领奖池都用这个数。
 *
 * 原来是 7，但归档 TTL 是 14、成长条最高档要连续 12 天——
 * 池子比成长条还短，就会出现「树快满级了却没项目可领」。
 */
export const ASSOCIATION_ARCHIVE_DAYS = 14;

/** 一天最多留多少个候选：换一批会往里追加，不封顶会无限长。 */
const MAX_CANDIDATES_PER_DAY = 24;

export interface AssociationArchive {
  date: string;
  candidates: CachedCandidate[];
}

/**
 * 固定当天第三张候选：只认第一个 pinned，旧数据没有就在第三名补一个。
 * （pinned 是早期金币玩法留下的稳定标记，现在只用于保持换一批时的顺序。）
 *
 * 奖品身份必须稳定——「换一批」会把新批次插到最前，如果每次渲染都取
 * 「第一个未领」，奖品就会跳到新批次第一张，用户会看到上一批被藏起来的卡
 * 又冒出来。固定在索引 2（第三张，不够就最后一张）后，新批次只往后挤。
 * 放在封顶之前执行，保证 24 条上限永远不会把奖品挤掉。
 */
function ensurePinned(merged: CachedCandidate[]): CachedCandidate[] {
  if (merged.length === 0) return merged;
  const pin = merged.find((c) => c.pinned) ?? merged[Math.min(2, merged.length - 1)]!;
  const pinKey = pin.fullName.toLowerCase();
  const rest = merged.filter((c) => c.fullName.toLowerCase() !== pinKey);
  const at = Math.min(2, rest.length);
  return [
    ...rest.slice(0, at),
    { ...pin, pinned: true },
    ...rest.slice(at),
  ].slice(0, MAX_CANDIDATES_PER_DAY);
}

function isCandidate(value: unknown): value is CachedCandidate {
  if (typeof value !== 'object' || value === null) return false;
  const c = value as Record<string, unknown>;
  return (
    typeof c.fullName === 'string' &&
    typeof c.stars === 'number' &&
    typeof c.htmlUrl === 'string' &&
    typeof c.matchedTheme === 'string' &&
    typeof c.score === 'number' &&
    (c.description === null || typeof c.description === 'string') &&
    (c.summaryZh === undefined || typeof c.summaryZh === 'string') &&
    (c.pinned === undefined || typeof c.pinned === 'boolean')
  );
}

export function archiveKey(userid: string, date: string): string {
  return `${ARCHIVE_PREFIX}${userid}:${date}`;
}

/** 读某一天已入档的候选；没有/坏值返回空数组。 */
async function readDay(userid: string, date: string): Promise<CachedCandidate[]> {
  try {
    const rows = await db()
      .select({ value: kvCache.value })
      .from(kvCache)
      .where(eq(kvCache.key, archiveKey(userid, date)))
      .limit(1);
    const value = rows[0]?.value;
    if (!Array.isArray(value)) return [];
    return value.filter(isCandidate);
  } catch {
    return [];
  }
}

/**
 * 写当天归档：**追加**，不覆盖。
 *
 * 原来是 ON CONFLICT DO NOTHING（同一天只留第一批）。但「换一批」会往同一天
 * 再要一批候选，丢掉前一批等于把用户还没领的机会弄丢。
 * 新来的排前面——页面从上往下读，最新的应该先被看到。
 */
export async function writeAssociationArchive(
  userid: string,
  candidates: CachedCandidate[],
  now: Date = new Date(),
  /**
   * 调用方已经读过今天的归档时传进来，省一次 readDay。
   * 传 `undefined` 仍会自己读；传空数组表示「今天还没有归档」。
   */
  existingToday?: CachedCandidate[],
): Promise<void> {
  if (candidates.length === 0) return; // 空结果不入档，没必要占空间
  try {
    const date = shanghaiToday(now);
    const key = archiveKey(userid, date);
    const existing = existingToday ?? (await readDay(userid, date));
    const seen = new Set<string>();
    const merged: CachedCandidate[] = [];
    for (const candidate of [...candidates, ...existing]) {
      const id = candidate.fullName.toLowerCase();
      if (seen.has(id)) continue;
      seen.add(id);
      merged.push(candidate);
    }
    const pinned = ensurePinned(merged);
    const expiresAt = new Date(now.getTime() + ARCHIVE_TTL_MS);
    await db()
      .insert(kvCache)
      .values({ key, value: pinned, expiresAt })
      .onConflictDoUpdate({ target: kvCache.key, set: { value: pinned, expiresAt } });
  } catch (err) {
    console.warn('[assoc-archive] write failed:', err instanceof Error ? err.message : err);
  }
}

/**
 * 读最近 limitDays 天的归档，按日期倒序（今天在前）。
 * 只用一条 LIKE 查询 + 内存过滤，数据量小（每用户每天一条）。
 */
export async function readAssociationArchives(
  userid: string,
  limitDays = ASSOCIATION_ARCHIVE_DAYS,
  now: Date = new Date(),
): Promise<AssociationArchive[]> {
  try {
    const rows = await db()
      .select({ key: kvCache.key, value: kvCache.value, expiresAt: kvCache.expiresAt })
      .from(kvCache)
      .where(like(kvCache.key, `${ARCHIVE_PREFIX}${escapeLike(userid)}:%`));
    const result: AssociationArchive[] = [];
    for (const row of rows) {
      const expiresAt =
        row.expiresAt instanceof Date ? row.expiresAt : new Date(String(row.expiresAt ?? ''));
      if (Number.isFinite(expiresAt.getTime()) && expiresAt.getTime() <= now.getTime()) continue;
      const date = row.key.slice(`${ARCHIVE_PREFIX}${userid}:`.length);
      if (!Array.isArray(row.value) || !row.value.every(isCandidate)) continue;
      result.push({ date, candidates: row.value });
    }
    return result.sort((a, b) => b.date.localeCompare(a.date)).slice(0, limitDays);
  } catch (err) {
    console.warn('[assoc-archive] read failed:', err instanceof Error ? err.message : err);
    return [];
  }
}
