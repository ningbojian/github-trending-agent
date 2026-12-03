import { desc, eq } from 'drizzle-orm';
import { db } from '../db/client.js';
import { favorites, repos } from '../db/schema.js';
import { readDailySnapshotCache, type DigestSnapshotItem } from '../agent/digest-snapshot.js';
import { listTracked } from '../agent/tracking-service.js';
import { readProfile } from '../agent/profile.js';
import { readSubscription } from '../agent/subscription-store.js';
import { normalizePreferences } from '../agent/preferences.js';
import { signSetKeyToken } from '../agent/setkey-token.js';

/** H5 四个 Tab 的数据来源。所有读取异常都降级为空，面板永不因数据挂掉。 */

export interface MobileRepo {
  fullName: string;
  /** 中文摘要优先——用户是中文受众，英文原描述只作兜底。 */
  description: string | null;
  stars: number;
  htmlUrl: string;
  /** 卡片标签用（热榜里显示语言，收藏里显示收藏） */
  tag: string;
}

/** 今日热榜：当日 digest 快照（不重建、不烧 LLM）。 */
export async function mobileTrending(): Promise<MobileRepo[]> {
  try {
    const snapshot = await readDailySnapshotCache();
    if (!snapshot) return [];
    return snapshot.items.slice(0, 10).map((item: DigestSnapshotItem) => ({
      fullName: item.fullName,
      // summary 是整句中文摘要，short 是短版；都缺才回退英文 description
      description: item.summary ?? item.short ?? item.description,
      stars: item.stars,
      htmlUrl: item.htmlUrl,
      tag: item.language ?? '热榜',
    }));
  } catch {
    return [];
  }
}

/** 我的收藏：按收藏时间倒序，join repos 拿描述/stars。 */
export async function mobileFavorites(userid: string): Promise<MobileRepo[]> {
  try {
    const rows = await db()
      .select({
        fullName: favorites.fullName,
        createdAt: favorites.createdAt,
        description: repos.description,
        stars: repos.stars,
        htmlUrl: repos.htmlUrl,
      })
      .from(favorites)
      .leftJoin(repos, eq(repos.fullName, favorites.fullName))
      .where(eq(favorites.wecomUserid, userid))
      .orderBy(desc(favorites.createdAt))
      .limit(30);
    // 收藏也优先中文摘要（从 digest 快照取），没有再用 repos 的英文描述
    const snapshot = await readDailySnapshotCache().catch(() => null);
    const zh = new Map(
      (snapshot?.items ?? []).map((i) => [i.fullName.toLowerCase(), i.summary ?? i.short ?? i.description]),
    );
    return rows.map((row) => ({
      fullName: row.fullName,
      description: zh.get(row.fullName.toLowerCase()) ?? row.description ?? null,
      stars: row.stars ?? 0,
      htmlUrl: row.htmlUrl ?? `https://github.com/${row.fullName}`,
      tag: '收藏',
    }));
  } catch {
    return [];
  }
}

export interface MobileAccount {
  active: boolean;
  digestCount: number;
  pushTime: string;
  intervalDays: number;
  tracked: number;
  trackedItems: Array<{ identifier: string; displayName: string }>;
  topics: string[];
  languages: string[];
  keywords: string[];
  facts: string[];
  setKeyUrl: string;
}

/** 我的页：订阅偏好 + 跟踪数 + 记忆数，都是轻量读。 */
export async function mobileAccount(userid: string): Promise<MobileAccount> {
  const [sub, tracked, profile] = await Promise.all([
    readSubscription(userid).catch(() => null),
    listTracked(userid).catch(() => []),
    readProfile(userid).catch(() => null),
  ]);
  const prefs = normalizePreferences(sub?.preferences ?? {});
  return {
    active: sub?.active ?? false,
    digestCount: prefs.digestCount,
    pushTime: prefs.pushTime,
    intervalDays: prefs.intervalDays,
    tracked: tracked.filter((t) => t.active).length,
    trackedItems: tracked.filter((t) => t.active).map((t) => ({
      identifier: t.identifier,
      displayName: t.displayName,
    })),
    topics: prefs.topics,
    languages: prefs.languages,
    keywords: prefs.keywords,
    facts: profile?.facts ?? [],
    setKeyUrl: `/api/set-key?t=${encodeURIComponent(signSetKeyToken(userid))}`,
  };
}
