import { eq, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { kvCache, repos, trendingEntries } from '../db/schema.js';

/**
 * 历史共现：从 trending_entries 找「和用户关注的仓库同日上榜」的仓库。
 *
 * 为什么不用 stargazer：那个 API 要分页拉、且 GitHub 上的 star 用户和本项目
 * 订阅者没有交集。而趋势榜的「同日同榜」本身就是公开的行为共现——
 * 被同一批人关注过，且数据已经在库里（42 天 / 2382 个仓库），零 API 成本。
 *
 * 共现 ≠ 相关，所以这里只产出「候选仓库名」，由联想引擎的主题匹配与
 * LLM 语义重排去判断相关性——它只是把候选池从字面命中扩到行为邻接。
 */

const CACHE_PREFIX = 'cooccur:v1:';
const CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_SEEDS = 12;
const MAX_RESULTS = 60;
/** 只要近 30 天：太久的共现反映的是过期热度，不是当前关注。 */
const WINDOW_DAYS = 30;

function cacheKey(seeds: string[]): string {
  const normalized = [...new Set(seeds.map((s) => s.toLowerCase()))]
    .sort()
    .slice(0, MAX_SEEDS)
    .join(',');
  return `${CACHE_PREFIX}${normalized}`;
}

export interface CooccurRepo {
  fullName: string;
  description: string | null;
  stars: number;
  htmlUrl: string;
  count: number;
}

function isRepo(value: unknown): value is CooccurRepo {
  if (typeof value !== 'object' || value === null) return false;
  const r = value as Record<string, unknown>;
  return (
    typeof r.fullName === 'string' &&
    typeof r.stars === 'number' &&
    typeof r.htmlUrl === 'string' &&
    typeof r.count === 'number'
  );
}

/**
 * 查与 seeds 同日同榜出现过的仓库，按共现次数降序。
 * 读库失败 / 缓存坏值一律返回空数组——共现是增强信号，绝不能打挂联想。
 */
export async function loadCooccurringRepos(
  seeds: string[],
  now: Date = new Date(),
): Promise<CooccurRepo[]> {
  const cleanSeeds = [...new Set(seeds.map((s) => s.trim().toLowerCase()).filter(Boolean))].slice(
    0,
    MAX_SEEDS,
  );
  if (cleanSeeds.length === 0) return [];

  const key = cacheKey(cleanSeeds);
  try {
    const rows = await db()
      .select({ value: kvCache.value, expiresAt: kvCache.expiresAt })
      .from(kvCache)
      .where(eq(kvCache.key, key));
    const row = rows[0];
    if (row !== undefined && row.expiresAt.getTime() > now.getTime()) {
      if (Array.isArray(row.value) && row.value.every(isRepo)) return row.value;
    }
  } catch (err) {
    console.warn('[cooccur] cache read failed:', err instanceof Error ? err.message : err);
  }

  try {
    const seedValues = sql.join(cleanSeeds.map((s) => sql`${s}`), sql`, `);
    const result = await db().execute(sql`
      select
        t.full_name as ${sql.identifier('fullName')},
        r.description as ${sql.identifier('description')},
        r.stars as ${sql.identifier('stars')},
        r.html_url as ${sql.identifier('htmlUrl')},
        count(*)::int as ${sql.identifier('count')}
      from trending_entries t
      join trending_entries seed
        on seed.date = t.date
       and seed.period = t.period
       and seed.language = t.language
      join repos r on r.full_name = t.full_name
      where seed.full_name in (${seedValues})
        and t.full_name not in (${seedValues})
        and t.date >= current_date - make_interval(days => ${WINDOW_DAYS})
      group by t.full_name, r.description, r.stars, r.html_url
      order by count(*) desc, r.stars desc
      limit ${MAX_RESULTS}
    `);
    const found = (result.rows ?? []) as unknown as CooccurRepo[];
    const value = found;
    const expiresAt = new Date(now.getTime() + CACHE_TTL_MS);
    await db()
      .insert(kvCache)
      .values({ key, value, expiresAt })
      .onConflictDoUpdate({ target: kvCache.key, set: { value, expiresAt } });
    return found;
  } catch (err) {
    console.warn('[cooccur] query failed:', err instanceof Error ? err.message : err);
    return [];
  }
}
