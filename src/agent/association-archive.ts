import { eq, like, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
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

export interface AssociationArchive {
  date: string;
  candidates: CachedCandidate[];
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
    (c.description === null || typeof c.description === 'string')
  );
}

export function archiveKey(userid: string, date: string): string {
  return `${ARCHIVE_PREFIX}${userid}:${date}`;
}

/**
 * 写当天归档。已存在则不覆盖（同一天只留第一次生成的结果）——
 * 用 INSERT ... ON CONFLICT DO NOTHING，避免 later 的空结果冲掉好的结果。
 */
export async function writeAssociationArchive(
  userid: string,
  candidates: CachedCandidate[],
  now: Date = new Date(),
): Promise<void> {
  if (candidates.length === 0) return; // 空结果不入档，没必要占空间
  try {
    const key = archiveKey(userid, shanghaiToday(now));
    const expiresAt = new Date(now.getTime() + ARCHIVE_TTL_MS);
    await db()
      .insert(kvCache)
      .values({ key, value: candidates, expiresAt })
      .onConflictDoNothing({ target: kvCache.key });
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
  limitDays = 7,
  now: Date = new Date(),
): Promise<AssociationArchive[]> {
  try {
    const rows = await db()
      .select({ key: kvCache.key, value: kvCache.value, expiresAt: kvCache.expiresAt })
      .from(kvCache)
      .where(like(kvCache.key, `${ARCHIVE_PREFIX}${userid}:%`));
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
