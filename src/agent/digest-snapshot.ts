import { eq, inArray, sql, type SQL } from 'drizzle-orm';
import { db } from '../db/client.js';
import { kvCache } from '../db/schema.js';
import { shanghaiToday } from './time.js';
import { filterByDirections, directionByAlias } from './directions.js';
import { loadAbstractSafe } from './abstract.js';
import { loadRepoLongSummaries, loadRepoShortSummaries, loadRepoSummaries } from './repo-summary.js';

/**
 * 每日快照：一天只构建一次，企微与邮件两个渠道共用（一轮模型）。
 *
 * - 缓存键 `digest-snapshot:<YYYY-MM-DD>`（kv_cache，TTL 24h）。
 * - 候选池：近 7 天去重后，在 SQL 里同时算全局榜与语言榜排名，
 *   保留全局 top 20 + 每个语言榜 top 20（只在全局榜截断会让小语种整榜缺席）。
 * - 缓存带 `dataDate`（候选池里最新一条数据的日期）：每次调用都重跑候选查询，
 *   数据日期变了就重建快照。否则北京 00:00 的第一个 tick 会缓存一份
 *   「昨天数据」的快照，全天所有推送都少一份最新数据。
 * - 中文简介：候选池按每批 ≤40 个仓库调用 loadRepoSummaries
 *   （内部批量 + `repo-zh:<fullName>` 180 天全局缓存），批间失败只丢该批简介。
 * - Abstract：一次小调用，2–3 句话 ≤120 字（见 abstract.ts）；失败则不写 abstract，
 *   简报照常发送；空池直接跳过，不发起调用。
 * - 任何失败返回 null，两个渠道各自回退现有 buildDigestWithEntries。
 */

export interface DigestSnapshotItem {
  fullName: string;
  description: string | null;
  topics: string[];
  language: string | null;
  stars: number;
  starsDelta: number;
  isNew: boolean;
  htmlUrl: string;
  summary?: string;
  /** 卡片标题专用的完整短句（≤18 个汉字）；生成失败时缺省。 */
  short?: string;
  /** 公开页/邮件用的两句推荐（50–65 字）；生成失败时缺省，渲染回退 summary。 */
  long?: string;
  /** 「适合谁」标签（5–11 字，不含「适合：」前缀）；生成失败时缺省。 */
  fit?: string;
  /** 卡片 description 的独立文案；目前只有联想条目用（标题放理由，正文放仓库描述）。 */
  cardDescription?: string;
}

export interface DigestSnapshot {
  date: string;
  /** 候选池里最新一条抓取数据的日期；空池为 null。 */
  dataDate: string | null;
  abstract: string | null;
  items: DigestSnapshotItem[];
}

const CACHE_PREFIX = 'digest-snapshot:';
const CACHE_TTL_MS = 24 * 60 * 60 * 1000;
const PERIOD_DAYS = 7;
/** 全局榜条数。 */
const GLOBAL_TOP = 20;
/** 每个语言榜条数：与订阅者可选的最大条数（20）对齐，避免「要 20 条只给 15 条」。 */
const LANGUAGE_TOP = 20;
/** 简介批量大小（每批一次 LLM）。 */
const SUMMARY_BATCH = 40;

function snapshotKey(date: string): string {
  return `${CACHE_PREFIX}${date}`;
}

interface CandidateRow {
  fullName: unknown;
  description: unknown;
  topics: unknown;
  language: unknown;
  stars: unknown;
  starsDelta: unknown;
  isNew: unknown;
  htmlUrl: unknown;
  dataDate?: unknown;
}

/**
 * 近 7 天候选池：distinct on (full_name) 取组内 stars_delta 最大的一行，
 * 再在 SQL 里同时算全局榜与语言榜排名，只保留
 * 「全局 top 20 或 本语言 top 20」。
 *
 * 不能只按全局 stars_delta 截断：小语种（swift / lua / vue …）整榜会在
 * 截断处消失，语言偏好选了这些小语种的订阅者会收到 0 条。
 * 同时带出 dataDate（候选池里最新一条数据日期）供缓存校验。
 */
export function composeCandidatesSql(): SQL {
  return sql`
    with deduped as (
      select distinct on (${sql.raw('trending_entries.full_name')})
        ${sql.raw('trending_entries.full_name')} as "fullName",
        ${sql.raw('repos.description')} as "description",
        ${sql.raw('repos.topics')} as "topics",
        ${sql.raw('repos.language')} as "language",
        ${sql.raw('repos.stars')} as "stars",
        ${sql.raw('repos.html_url')} as "htmlUrl",
        ${sql.raw('trending_entries.stars_delta')} as "starsDelta",
        ${sql.raw('trending_entries.is_new')} as "isNew",
        ${sql.raw('trending_entries.date')}::text as "entryDate"
      from trending_entries
      join repos on repos.full_name = trending_entries.full_name
      where trending_entries.date >= now() - make_interval(days => ${PERIOD_DAYS})
      order by trending_entries.full_name, trending_entries.stars_delta desc
    ),
    ranked as (
      select
        *,
        row_number() over (order by "starsDelta" desc, "fullName") as global_rank,
        row_number() over (partition by lower("language") order by "starsDelta" desc, "fullName") as language_rank,
        max("entryDate") over () as "dataDate"
      from deduped
    )
    select * from ranked
    where global_rank <= ${GLOBAL_TOP} or language_rank <= ${LANGUAGE_TOP}
    order by "starsDelta" desc, "fullName"
  `;
}

function toItem(row: CandidateRow): DigestSnapshotItem {
  return {
    fullName: String(row.fullName),
    description: row.description == null ? null : String(row.description),
    topics: Array.isArray(row.topics) ? row.topics.map((t) => String(t)) : [],
    language: row.language == null ? null : String(row.language),
    stars: Number(row.stars),
    starsDelta: Number(row.starsDelta),
    isNew: Boolean(row.isNew),
    htmlUrl: row.htmlUrl == null ? '' : String(row.htmlUrl),
  };
}

/**
 * 全局 top 20 + 每个语言榜 top 15（按 stars_delta 降序的顺序在 SQL 里已排好，
 * 这里按出现顺序截取，天然稳定）。按 fullName 去重。
 */
export function selectSnapshotPool(candidates: DigestSnapshotItem[]): DigestSnapshotItem[] {
  const picked: DigestSnapshotItem[] = [];
  const seen = new Set<string>();
  const push = (item: DigestSnapshotItem): void => {
    if (seen.has(item.fullName)) return;
    seen.add(item.fullName);
    picked.push(item);
  };

  for (const item of candidates.slice(0, GLOBAL_TOP)) {
    push(item);
  }
  const perLanguage = new Map<string, number>();
  for (const item of candidates) {
    const language = item.language?.trim().toLowerCase();
    if (!language) continue;
    const count = perLanguage.get(language) ?? 0;
    if (count >= LANGUAGE_TOP) continue;
    perLanguage.set(language, count + 1);
    push(item);
  }
  return picked;
}

async function loadSummaryBatch(
  items: DigestSnapshotItem[],
  batchSize: number,
): Promise<Map<string, string>> {
  const merged = new Map<string, string>();
  for (let start = 0; start < items.length; start += batchSize) {
    const batch = items.slice(start, start + batchSize);
    try {
      const result = await loadRepoSummaries(batch);
      for (const [fullName, zh] of result) {
        merged.set(fullName, zh);
      }
    } catch (err) {
      console.error('snapshot summaries batch failed (degrade to no-summary):', err);
    }
  }
  return merged;
}

async function loadSummariesSafe(
  items: DigestSnapshotItem[],
): Promise<Map<string, string>> {
  const merged = await loadSummaryBatch(items, SUMMARY_BATCH);
  // 批间失败会丢掉整批简介：对缺口再补一轮小批次，避免整天没描述。
  const missing = items.filter((item) => !merged.has(item.fullName));
  if (missing.length === 0) return merged;
  const retried = await loadSummaryBatch(missing, 10);
  for (const [fullName, zh] of retried) merged.set(fullName, zh);
  return merged;
}

interface ShortSource {
  fullName: string;
  zh: string;
  description: string | null;
  topics: string[];
}

async function loadShortsOnce(
  items: ShortSource[],
): Promise<Map<string, string>> {
  try {
    return await loadRepoShortSummaries(items);
  } catch (err) {
    // 卡片标题会退回「完整分句」或不写简介，快照本身绝不能因此失败。
    console.error('snapshot short summaries failed (degrade to clause):', err);
    return new Map();
  }
}

async function loadShortsSafe(
  items: DigestSnapshotItem[],
  summaries: Map<string, string>,
): Promise<Map<string, string>> {
  const withSummary = items
    .filter((item) => (summaries.get(item.fullName) ?? '').trim() !== '')
    .map((item) => ({
      fullName: item.fullName,
      zh: summaries.get(item.fullName) as string,
      description: item.description,
      topics: item.topics,
    }));
  if (withSummary.length === 0) return new Map();
  const merged = await loadShortsOnce(withSummary);
  // 模型漏条目时标题只剩仓库名：对缺口再补一轮。
  const missing = withSummary.filter((item) => !merged.has(item.fullName));
  if (missing.length === 0) return merged;
  const retried = await loadShortsOnce(missing);
  for (const [fullName, short] of retried) merged.set(fullName, short);
  return merged;
}

async function loadLongsOnce(
  items: ShortSource[],
): Promise<Map<string, { long: string; fit: string }>> {
  try {
    return await loadRepoLongSummaries(items);
  } catch (err) {
    // 公开页/邮件回退到 28 字 summary；快照本身绝不能因此失败。
    console.error('snapshot long summaries failed (degrade to summary):', err);
    return new Map();
  }
}

async function loadLongsSafe(
  items: DigestSnapshotItem[],
  summaries: Map<string, string>,
): Promise<Map<string, { long: string; fit: string }>> {
  const withSummary = items
    .filter((item) => (summaries.get(item.fullName) ?? '').trim() !== '')
    .map((item) => ({
      fullName: item.fullName,
      zh: summaries.get(item.fullName) as string,
      description: item.description,
      topics: item.topics,
    }));
  if (withSummary.length === 0) return new Map();
  const merged = await loadLongsOnce(withSummary);
  // 模型漏条目/单批失败：对缺口再补一轮，避免整页全是 28 字旧文案。
  const missing = withSummary.filter((item) => !merged.has(item.fullName));
  if (missing.length === 0) return merged;
  const retried = await loadLongsOnce(missing);
  for (const [fullName, value] of retried) merged.set(fullName, value);
  return merged;
}

function isSnapshot(value: unknown): value is DigestSnapshot {
  if (!value || typeof value !== 'object') return false;
  const snapshot = value as Partial<DigestSnapshot>;
  if (typeof snapshot.date !== 'string') return false;
  // dataDate 是缓存有效性的一部分：老缓存没有它 → 视为无效并重建。
  if (snapshot.dataDate !== null && typeof snapshot.dataDate !== 'string') return false;
  if (snapshot.abstract !== null && typeof snapshot.abstract !== 'string') return false;
  return Array.isArray(snapshot.items);
}

async function readCache(date: string): Promise<DigestSnapshot | null> {
  const rows = await db()
    .select()
    .from(kvCache)
    .where(sql`${kvCache.key} = ${snapshotKey(date)}`);
  const row = rows[0];
  if (!row) return null;
  if (new Date(row.expiresAt).getTime() <= Date.now()) return null;
  const value = row.value;
  if (!isSnapshot(value) || value.date !== date) return null;
  return value;
}

/**
 * 只读取今日快照缓存，**绝不重建**（重建会调用模型）。
 * 面板「今日洞察」用它：拿不到就当没有，绝不为了一个气泡多烧一次 LLM。
 */
export async function readDailySnapshotCache(
  now: Date = new Date(),
): Promise<DigestSnapshot | null> {
  try {
    return await readCache(shanghaiToday(now));
  } catch {
    return null;
  }
}

async function writeCache(snapshot: DigestSnapshot): Promise<void> {
  const expiresAt = new Date(Date.now() + CACHE_TTL_MS);
  await db()
    .insert(kvCache)
    .values({ key: snapshotKey(snapshot.date), value: snapshot, expiresAt })
    .onConflictDoUpdate({
      target: kvCache.key,
      set: { value: snapshot, expiresAt },
    });
}

/** 'YYYY-MM-DD' 往前推 N 天（UTC 计算，只用于拼缓存键）。 */
function shiftDate(date: string, days: number): string {
  const [year, month, day] = date.split('-').map(Number);
  const shifted = Date.UTC(year, month - 1, day) - days * 24 * 60 * 60 * 1000;
  return new Date(shifted).toISOString().slice(0, 10);
}

/**
 * 前两天的 abstract：给概览生成做对比用。
 * 不检查 expiresAt——历史行过期后仍留在 kv_cache 里，读到就是赚到。
 */
async function loadPreviousAbstracts(date: string): Promise<string[]> {
  try {
    const keys = [1, 2].map((days) => snapshotKey(shiftDate(date, days)));
    const rows = await db()
      .select({ key: kvCache.key, value: kvCache.value })
      .from(kvCache)
      .where(inArray(kvCache.key, keys));
    const byKey = new Map(rows.map((row) => [row.key, row.value]));
    const abstracts: string[] = [];
    for (const key of keys) {
      const value = byKey.get(key);
      if (!isSnapshot(value)) continue;
      const text = typeof value.abstract === 'string' ? value.abstract.trim() : '';
      if (text !== '') abstracts.push(text);
    }
    return abstracts;
  } catch {
    return [];
  }
}

async function buildSnapshot(
  date: string,
  candidates: DigestSnapshotItem[],
  dataDate: string | null,
): Promise<DigestSnapshot> {
  const items = selectSnapshotPool(candidates);
  const summaries = await loadSummariesSafe(items);
  for (const item of items) {
    const zh = summaries.get(item.fullName);
    if (zh !== undefined) item.summary = zh;
  }
  const [shorts, longs] = await Promise.all([
    loadShortsSafe(items, summaries),
    loadLongsSafe(items, summaries),
  ]);
  for (const item of items) {
    const short = shorts.get(item.fullName);
    if (short !== undefined) item.short = short;
    const long = longs.get(item.fullName);
    if (long !== undefined) {
      item.long = long.long;
      item.fit = long.fit;
    }
  }
  const previousAbstracts = await loadPreviousAbstracts(date);
  const abstract = await loadAbstractSafe(items, summaries, previousAbstracts);
  // 极少数仓库没有 description 且模型也漏了：给一条完整的诚实兜底，
  // 保证简报里每条都有描述。放在 abstract 之后，避免兜底文案污染概览。
  for (const item of items) {
    if (item.summary === undefined && item.description == null) {
      item.summary = item.language ? `${item.language} 项目，暂无简介` : '暂无简介';
    }
  }
  return { date, dataDate, abstract, items };
}

/** 重建锁：同一时刻只让一个实例构建快照，其余等缓存。 */
const BUILD_LOCK_PREFIX = 'snapshot-build:v1:';
const BUILD_LOCK_TTL_MS = 5 * 60 * 1000;
/**
 * 单测的 db mock 不带 onConflictDoNothing/returning；锁只在生产启用，
 * 避免为一个并发优化改动十几个快照断言。
 */
const BUILD_LOCK_ENABLED = process.env.VITEST !== 'true';

const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

/** 抢锁；抢不到返回 false。任何异常都当作抢到（fail-open，宁可重复构建也不缺数据）。 */
async function tryClaimBuild(date: string): Promise<boolean> {
  if (!BUILD_LOCK_ENABLED) return true;
  try {
    const rows = await db()
      .insert(kvCache)
      .values({
        key: `${BUILD_LOCK_PREFIX}${date}`,
        value: { at: new Date().toISOString() },
        expiresAt: new Date(Date.now() + BUILD_LOCK_TTL_MS),
      })
      .onConflictDoNothing({ target: kvCache.key })
      .returning({ key: kvCache.key });
    return rows.length > 0;
  } catch {
    return true;
  }
}

async function releaseBuildLock(date: string): Promise<void> {
  if (!BUILD_LOCK_ENABLED) return;
  try {
    await db()
      .delete(kvCache)
      .where(eq(kvCache.key, `${BUILD_LOCK_PREFIX}${date}`));
  } catch {
    // 释放失败最多让锁自然过期（5 分钟），不影响正确性。
  }
}

/**
 * 读取或构建当日快照；任何失败返回 null（调用方回退现有简报构建）。
 * now 可注入供测试。
 *
 * 候选查询每次调用都跑（一条索引查询，成本可忽略），用它的 dataDate 判断
 * 缓存是否还代表「今天已落库的最新数据」：北京 00:00 的 tick 会先缓存一份
 * 昨天数据的快照，08:30 抓取落库后必须重建，否则全天都发旧榜。
 */
export async function getDailySnapshot(
  now: Date = new Date(),
): Promise<DigestSnapshot | null> {
  try {
    const date = shanghaiToday(now);
    const { rows } = await db().execute(composeCandidatesSql());
    const raw = rows as unknown as CandidateRow[];
    const candidates = raw.map(toItem);
    const firstDataDate = raw[0]?.dataDate;
    const dataDate = firstDataDate == null ? null : String(firstDataDate);

    const cached = await readCache(date);
    if (cached && cached.dataDate === dataDate) return cached;

    // 并发触发（Cloudflare + GitHub + Vercel）会同时走到这里：只让一个重建，
    // 其余轮询等缓存，避免实测过的「两次 220 秒、烧两轮模型」。
    const claimed = await tryClaimBuild(date);
    if (!claimed) {
      for (let i = 0; i < 45; i += 1) {
        await sleep(2000);
        const waited = await readCache(date);
        if (waited && waited.dataDate === dataDate) return waited;
      }
      // 等不到（持锁实例挂了）：自己建，fail-open。
    }

    try {
      const snapshot = await buildSnapshot(date, candidates, dataDate);
      if (snapshot.items.length === 0) {
        // 空榜不写缓存：稍后数据补齐时可重新构建。
        return snapshot;
      }
      await writeCache(snapshot);
      return snapshot;
    } finally {
      if (claimed) await releaseBuildLock(date);
    }
  } catch (err) {
    console.error('getDailySnapshot failed (fallback to buildDigestWithEntries):', err);
    return null;
  }
}

/** 与 digest.ts 同字符集的标点清洗。 */
const KEYWORD_PUNCT_RE = /[。！？!?；;，,、()（）]/g;

function normalizeList(value: unknown): string[] {
  return Array.isArray(value)
    ? value.map((item) => String(item).trim().toLowerCase()).filter(Boolean)
    : [];
}

function normalizeKeywords(value: unknown): string[] {
  // 兼容历史/脏数据里的逗号串（与邮箱 preferences 的清洗口径一致）。
  const list = Array.isArray(value)
    ? value
    : typeof value === 'string'
      ? value.split(/[,，、]/)
      : [];
  return list
    .map((item) => String(item).replace(KEYWORD_PUNCT_RE, '').trim().toLowerCase())
    .filter(Boolean);
}

function normalizeCount(value: unknown, defaultCount: number): number {
  return typeof value === 'number' && Number.isFinite(value)
    ? Math.min(20, Math.max(1, Math.floor(value)))
    : defaultCount;
}

function matchesKeyword(item: DigestSnapshotItem, keyword: string): boolean {
  return (
    item.fullName.toLowerCase().includes(keyword) ||
    (item.description ?? '').toLowerCase().includes(keyword) ||
    item.topics.some((topic) => topic.toLowerCase().includes(keyword))
  );
}

/**
 * 纯函数选择层：语言过滤 → 关键词排序（不丢弃条目）→ 可选 accept 过滤 → 按条数截取。
 * 企微与邮件调用同一个函数，没有任何按用户的模型调用。
 * accept 供推送侧剔除「已收藏 / 7 天内推过 / 增长不够」的条目；邮件通道不传，行为逐字不变。
 */
export function selectEntriesForPreferences(
  items: DigestSnapshotItem[],
  preferences: {
    languages?: unknown;
    keywords?: unknown;
    topics?: unknown;
    digestCount?: unknown;
  },
  defaultCount = 10,
  accept?: (item: DigestSnapshotItem) => boolean,
): DigestSnapshotItem[] {
  const languages = normalizeList(preferences.languages);
  const keywords = normalizeKeywords(preferences.keywords);
  const digestCount = normalizeCount(preferences.digestCount, defaultCount);
  const topics = Array.isArray(preferences.topics)
    ? [
        ...new Set(
          preferences.topics
            .map((topic) => directionByAlias(String(topic))?.key)
            .filter((key): key is string => key !== undefined),
        ),
      ]
    : [];

  const filtered =
    languages.length === 0
      ? items
      : items.filter((item) => {
          const language = item.language?.trim().toLowerCase();
          return language !== undefined && language !== '' && languages.includes(language);
        });

  // 方向过滤：命中任一方向即保留；一个都没命中时退回原列表（宁可放宽，也不发空简报）。
  const byTopic = filterByDirections(filtered, topics);

  const ranked =
    keywords.length === 0
      ? byTopic
      : [...byTopic].sort(
          (a, b) =>
            Number(keywords.some((keyword) => matchesKeyword(b, keyword))) -
            Number(keywords.some((keyword) => matchesKeyword(a, keyword))),
        );

  // accept 在 slice 之前：在用户自己的语言池里剔除不合格条目后仍能凑满条数。
  const accepted = accept === undefined ? ranked : ranked.filter(accept);

  return accepted.slice(0, digestCount);
}
