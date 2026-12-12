import { eq, like } from 'drizzle-orm';
import { db } from '../db/client.js';
import { escapeLike } from '../db/like.js';
import { kvCache } from '../db/schema.js';
import { shanghaiToday } from './time.js';

/**
 * 已发简报的存根：面板「往期」用。
 *
 * 为什么不直接读 `digest-snapshot:`：那份快照 TTL 只有 24 小时，且是**全局**的
 * （同一天所有用户看到同一批候选）。用户想看的是「你昨天推给我的那 5 个」，
 * 那必须按人按天另存一份。金额很小：每人每天 ≤8 条，只存名字/摘要/星数。
 *
 * TTL 30 天：比归档的 14 天长一截，用户翻上个月推过什么还翻得到；
 * 再久就没意义了（仓库早就变样）。
 */

export interface SentDigestItem {
  fullName: string;
  /** 当时推送用的那句中文摘要，截到 120 字——存根不是正文，别占地方。 */
  description: string | null;
  /** 仓库原始（通常英文）描述；英文界面显示它。老记录没有，读出来是 null。 */
  descriptionEn: string | null;
  stars: number;
  htmlUrl: string;
  language: string | null;
}

export interface SentDigest {
  date: string;
  items: SentDigestItem[];
}

const PREFIX = 'digest-sent:v1:';
const TTL_MS = 30 * 24 * 60 * 60 * 1000;
/** 一天最多留 24 条：正常用户 8 条，算上「更多」补发的两批也够了。 */
const MAX_ITEMS = 24;

function sentKey(userid: string, date: string): string {
  return `${PREFIX}${userid}:${date}`;
}

function toItem(entry: {
  fullName: string;
  description?: string | null;
  descriptionEn?: string | null;
  stars?: number;
  htmlUrl?: string;
  language?: string | null;
}): SentDigestItem {
  return {
    fullName: entry.fullName,
    description: entry.description ? entry.description.slice(0, 120) : null,
    descriptionEn: entry.descriptionEn ? entry.descriptionEn.slice(0, 240) : null,
    stars: typeof entry.stars === 'number' ? entry.stars : 0,
    htmlUrl: entry.htmlUrl ?? `https://github.com/${entry.fullName}`,
    language: entry.language ?? null,
  };
}

/**
 * 记一次发送。同一天多次发送（补发「更多」批次）会追加而不是覆盖，
 * 否则往期里只剩最后一批，用户会以为前面那些没推过。
 */
export async function recordSentDigest(
  userid: string,
  entries: Array<{
    fullName: string;
    description?: string | null;
    descriptionEn?: string | null;
    stars?: number;
    htmlUrl?: string;
    language?: string | null;
  }>,
  now: Date = new Date(),
): Promise<void> {
  if (userid === '' || entries.length === 0) return;
  try {
    const date = shanghaiToday(now);
    const key = sentKey(userid, date);
    const rows = await db()
      .select({ value: kvCache.value })
      .from(kvCache)
      .where(eq(kvCache.key, key))
      .limit(1);
    const previous = Array.isArray(rows[0]?.value)
      ? (rows[0]!.value as unknown[]).filter(
          (v): v is SentDigestItem =>
            typeof v === 'object' &&
            v !== null &&
            typeof (v as SentDigestItem).fullName === 'string',
        )
      : [];
    const seen = new Set<string>();
    const merged: SentDigestItem[] = [];
    for (const item of [...previous, ...entries.map(toItem)]) {
      if (seen.has(item.fullName)) continue;
      seen.add(item.fullName);
      merged.push(item);
      if (merged.length >= MAX_ITEMS) break;
    }
    const expiresAt = new Date(now.getTime() + TTL_MS);
    await db()
      .insert(kvCache)
      .values({ key, value: merged, expiresAt })
      .onConflictDoUpdate({ target: kvCache.key, set: { value: merged, expiresAt } });
  } catch (err) {
    console.warn('[sent-digest] write failed:', err instanceof Error ? err.message : err);
  }
}

/** 读最近 limit 期已发简报，按日期倒序。读不到就空——往期是增强，不能拖垮页面。 */
export async function readSentDigests(
  userid: string,
  limit = 7,
  now: Date = new Date(),
): Promise<SentDigest[]> {
  try {
    const prefix = `${PREFIX}${userid}:`;
    const rows = await db()
      .select({ key: kvCache.key, value: kvCache.value, expiresAt: kvCache.expiresAt })
      .from(kvCache)
      .where(like(kvCache.key, `${escapeLike(prefix)}%`));
    const result: SentDigest[] = [];
    for (const row of rows) {
      const expiresAt =
        row.expiresAt instanceof Date ? row.expiresAt : new Date(String(row.expiresAt ?? ''));
      if (Number.isFinite(expiresAt.getTime()) && expiresAt.getTime() <= now.getTime()) continue;
      const date = row.key.slice(prefix.length);
      if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) continue;
      if (!Array.isArray(row.value)) continue;
      const items = (row.value as unknown[])
        .filter(
          (v): v is SentDigestItem =>
            typeof v === 'object' &&
            v !== null &&
            typeof (v as SentDigestItem).fullName === 'string',
        )
        .map((v) => ({
          fullName: v.fullName,
          description: typeof v.description === 'string' ? v.description : null,
          descriptionEn: typeof v.descriptionEn === 'string' ? v.descriptionEn : null,
          stars: typeof v.stars === 'number' ? v.stars : 0,
          htmlUrl: typeof v.htmlUrl === 'string' ? v.htmlUrl : `https://github.com/${v.fullName}`,
          language: typeof v.language === 'string' ? v.language : null,
        }));
      if (items.length === 0) continue;
      result.push({ date, items });
    }
    return result.sort((a, b) => b.date.localeCompare(a.date)).slice(0, limit);
  } catch (err) {
    console.warn('[sent-digest] read failed:', err instanceof Error ? err.message : err);
    return [];
  }
}
