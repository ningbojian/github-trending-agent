import { desc, eq } from 'drizzle-orm';
import { db } from '../db/client.js';
import { favorites, repos } from '../db/schema.js';
import { readDailySnapshotCache, type DigestSnapshotItem } from '../agent/digest-snapshot.js';
import { listTracked } from '../agent/tracking-service.js';
import { readProfile } from '../agent/profile.js';
import { readSubscription } from '../agent/subscription-store.js';
import { normalizePreferences } from '../agent/preferences.js';

/** H5 四个 Tab 的数据来源。所有读取异常都降级为空，面板永不因数据挂掉。 */

export interface MobileRepo {
  fullName: string;
  description: string | null;
  stars: number;
  htmlUrl: string;
}

/** 今日热榜：当日 digest 快照（不重建、不烧 LLM）。 */
export async function mobileTrending(): Promise<MobileRepo[]> {
  try {
    const snapshot = await readDailySnapshotCache();
    if (!snapshot) return [];
    return snapshot.items.slice(0, 10).map((item: DigestSnapshotItem) => ({
      fullName: item.fullName,
      description: item.description,
      stars: item.stars,
      htmlUrl: item.htmlUrl,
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
    return rows.map((row) => ({
      fullName: row.fullName,
      description: row.description ?? null,
      stars: row.stars ?? 0,
      htmlUrl: row.htmlUrl ?? `https://github.com/${row.fullName}`,
    }));
  } catch {
    return [];
  }
}

export interface MobileAccount {
  displayName: string | null;
  digestCount: number;
  pushTime: string;
  tracked: number;
  memoryCount: number;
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
    displayName: sub?.active ? '已订阅' : '未订阅',
    digestCount: prefs.digestCount,
    pushTime: prefs.pushTime,
    tracked: tracked.filter((t) => t.active).length,
    memoryCount: profile?.facts.length ?? 0,
  };
}
