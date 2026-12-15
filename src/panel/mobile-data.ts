import { and, desc, eq, gte, inArray, sql } from 'drizzle-orm';
import { db } from '../db/client.js';
import { env } from '../config.js';
import { favorites, kvCache, repos, sourceItems } from '../db/schema.js';
import {
  readDailySnapshotCache,
  readSnapshotCacheForDisplay,
  type DigestSnapshotItem,
} from '../agent/digest-snapshot.js';
import { listTracked } from '../agent/tracking-service.js';
import { readSubscription } from '../agent/subscription-store.js';
import { normalizePreferences } from '../agent/preferences.js';
import {
  LLM_DAILY_LIMIT_PREF_KEY,
  normalizeLlmDailyLimit,
} from '../agent/llm-budget.js';
import { signSetKeyToken } from '../agent/setkey-token.js';
import { loadUserLlm } from '../agent/user-llm.js';
import {
  feedbackByRepo,
  loadUserSignals,
  readFeedback,
  type FeedbackKind,
} from '../agent/taste.js';
import { loadRepoSummaries, looksChinese } from '../agent/repo-summary.js';
import { loadStorySummaries } from '../agent/story-summary.js';
import { cleanStoryDescription, htmlToText } from '../shared/html-text.js';
import type { SentDigest } from '../agent/sent-digest.js';
import { shanghaiToday } from '../agent/time.js';

/** H5 四个 Tab 的数据来源。所有读取异常都降级为空，面板永不因数据挂掉。 */

export interface MobileRepo {
  fullName: string;
  /** 中文摘要优先——用户是中文受众，英文原描述只作兜底。 */
  description: string | null;
  /** 英文界面用：仓库原始描述（多是英文）；没有就不渲染描述行。 */
  descriptionEn?: string | null;
  /** 公开页/面板详情用的两句推荐；缺省时回退 description。 */
  longDescription?: string;
  /** 英文界面的两句推荐；通常等于原始描述。 */
  longDescriptionEn?: string;
  /** 「适合谁」标签（不含「适合：」前缀）；缺省不渲染。 */
  fitFor?: string;
  stars: number;
  /** 近 7 天涨星；热榜卡片写成「7 天 +1.2k★」。 */
  starsDelta?: number;
  /** 今天是否新上榜；热榜卡片写成「今天新上榜」。 */
  isNew?: boolean;
  htmlUrl: string;
  /** 主语言；热榜事实行会带上它，不再做成右上角标签。null 表示没识别出来。 */
  language: string | null;
}

export interface MobileTrending {
  items: MobileRepo[];
  /** 这批数据属于哪一天（YYYY-MM-DD）；一条都没有时为空串。 */
  date: string;
  /** 是否今天生成。false = 今天的榜还没跑，给的是最近一期。 */
  fresh: boolean;
}

/** 热榜每页多少条：翻页看，不再「展开全部」堆一屏。 */
export const TRENDING_PAGE_SIZE = 10;

function mapSnapshot(items: DigestSnapshotItem[]): MobileRepo[] {
  return items.map((item: DigestSnapshotItem) => ({
    fullName: item.fullName,
    // summary 是整句中文摘要，short 是短版；都缺才回退英文 description
    description: item.summary ?? item.short ?? item.description,
    descriptionEn: item.description,
    longDescription: item.long,
    longDescriptionEn: item.description ?? undefined,
    fitFor: item.fit,
    stars: item.stars,
    starsDelta: item.starsDelta,
    isNew: item.isNew,
    htmlUrl: item.htmlUrl,
    language: item.language,
  }));
}

/**
 * 今日热榜：当日 digest 快照（不重建、不烧 LLM）。
 *
 * 快照在北京时间 08:30 之后才有。零点到 08:30 之间「今天」还是空的——
 * 这时候往下找最近一期（最多 3 天）并标注日期，比给用户一个空白页诚实。
 * 往期那一期允许读已过期的快照行：当天重建失败时，昨天的榜单仍应能看。
 */
export async function mobileTrending(now: Date = new Date()): Promise<MobileTrending> {
  try {
    const today = shanghaiToday(now);
    const current = await readDailySnapshotCache(now);
    if (current && current.items.length > 0) {
      return {
        items: mapSnapshot(current.items),
        date: current.date,
        fresh: current.date === today,
      };
    }
    for (let back = 1; back < 3; back += 1) {
      const at = new Date(now.getTime() - back * 24 * 60 * 60 * 1000);
      const snapshot = await readSnapshotCacheForDisplay(shanghaiToday(at));
      if (!snapshot || snapshot.items.length === 0) continue;
      return {
        items: mapSnapshot(snapshot.items),
        date: snapshot.date,
        fresh: snapshot.date === today,
      };
    }
    return { items: [], date: '', fresh: false };
  } catch {
    return { items: [], date: '', fresh: false };
  }
}

export interface MobileObservation {
  /** 观察属于哪一天（YYYY-MM-DD）。 */
  date: string;
  /** 渲染好的多行文本：第一行是标题，后面是编号判断。 */
  message: string;
  /** 英文版；旧归档没有，英文界面不显示观察。 */
  messageEn: string | null;
  /** 是否今天生成。false = 今天还没生成，给的是最近一期。 */
  fresh: boolean;
}

/**
 * 今日观察：读当天归档，没有就往前找最近一期（最多 3 天）。
 *
 * 为什么读 `archive:v1` 而不是 `observation:v1`：前者是「给面板看的轻量副本」，
 * TTL 30 天；后者 8 天且只为去重服务。观察只在推送链路里生成一次，
 * 面板绝对不能在这里触发模型调用——那会把「看一页」变成一次付费请求。
 */
export async function mobileObservation(
  now: Date = new Date(),
  days = 3,
): Promise<MobileObservation | null> {
  const today = shanghaiToday(now);
  const day = 24 * 60 * 60 * 1000;
  const keys = Array.from(
    { length: days },
    (_, back) => `archive:v1:${shanghaiToday(new Date(now.getTime() - back * day))}`,
  );
  try {
    const rows = await db()
      .select({ value: kvCache.value })
      .from(kvCache)
      .where(inArray(kvCache.key, keys));
    const found = rows
      .map(
        (row) =>
          row.value as Partial<{ date: string; message: string | null; messageEn: string | null }> | null,
      )
      .filter(
        (value): value is { date: string; message: string; messageEn?: string | null } =>
          typeof value?.date === 'string' &&
          typeof value.message === 'string' &&
          value.message.trim() !== '',
      )
      .sort((a, b) => b.date.localeCompare(a.date));
    const latest = found[0];
    if (!latest) return null;
    return {
      date: latest.date,
      message: latest.message,
      messageEn: typeof latest.messageEn === 'string' ? latest.messageEn : null,
      fresh: latest.date === today,
    };
  } catch {
    // 观察是加分项：读不到就不显示，不让热榜页跟着挂
    return null;
  }
}

export interface MobileReadingItem {
  source: 'hackernews' | 'lobsters';
  sourceId?: string;
  title: string;
  /** 中文标题（有缓存/翻译成功时）；渲染层优先用它。 */
  titleZh?: string;
  /** 原文摘要（HN story_text / Lobsters description_plain），可能为空。 */
  abstract?: string | null;
  /** 中文摘要：翻译成功（或模型按标题生成）时才有。 */
  abstractZh?: string;
  url: string;
  /** 讨论页：HN 用 item?id=，Lobsters 用 /s/<id>。 */
  discussionUrl: string;
  score: number;
  comments: number;
  /** 本周有几天出现在榜单快照里——比单日分数更能说明「一直值得读」。 */
  daysSeen: number;
}

export interface MobileReadingRow {
  source: string;
  sourceId: string;
  title: string;
  url: string;
  description?: string | null;
  metrics: Record<string, number> | null;
}

/** 把 7 天的 source_items 行聚成「每条故事一条」，再按分源配额取 5 条。 */
export function rankWeeklyReads(rows: MobileReadingRow[]): MobileReadingItem[] {
  const map = new Map<string, MobileReadingItem>();
  for (const row of rows) {
    const source = row.source === 'lobsters' ? 'lobsters' : 'hackernews';
    const key = `${source}:${row.sourceId}`;
    const score = Number(row.metrics?.points ?? row.metrics?.score ?? 0);
    const comments = Number(row.metrics?.comments ?? 0);
    // 旧数据里 HN 的 story_text 可能还是原始 HTML：读取时再洗一次，
    // 历史条目不用等重新抓取也能正常显示/翻译。
    const title = htmlToText(row.title) || row.title;
    const abstract =
      source === 'hackernews'
        ? cleanStoryDescription(row.description)
        : row.description?.trim() || null;
    const existing = map.get(key);
    if (existing === undefined) {
      map.set(key, {
        source,
        sourceId: row.sourceId,
        title,
        abstract,
        url: row.url,
        discussionUrl:
          source === 'hackernews'
            ? `https://news.ycombinator.com/item?id=${row.sourceId}`
            : `https://lobste.rs/s/${row.sourceId}`,
        score,
        comments,
        daysSeen: 1,
      });
      continue;
    }
    existing.daysSeen += 1;
    if (score > existing.score) {
      existing.score = score;
      existing.title = title;
      existing.abstract = abstract;
      existing.url = row.url;
      existing.comments = comments;
    }
  }
  const all = [...map.values()];
  const byScore = (a: MobileReadingItem, b: MobileReadingItem): number => b.score - a.score;
  const hn = all.filter((item) => item.source === 'hackernews').sort(byScore);
  const lobsters = all.filter((item) => item.source === 'lobsters').sort(byScore);
  const picked = [...hn.slice(0, 3), ...lobsters.slice(0, 2)];
  if (picked.length < 5) {
    const rest = all.filter((item) => !picked.includes(item)).sort(byScore);
    picked.push(...rest.slice(0, 5 - picked.length));
  }
  return picked;
}

/**
 * 本周值得读：source_items 里 HN / Lobsters 最近 7 天的条目。
 *
 * 数据每天 08:30 由 GitHub Actions 入库，产品运行时从未读过；这里只读不抓，
 * 零边际成本。分源配额（HN 3 + Lobsters 2）而不是合并排序——两边分数量纲不同，
 * 合并排序会让 HN 永远压死 Lobsters。查询失败降级为空，热榜页照常渲染。
 */
export async function mobileWeeklyReads(
  now: Date = new Date(),
  days = 7,
): Promise<MobileReadingItem[]> {
  try {
    const start = shanghaiToday(new Date(now.getTime() - (days - 1) * 24 * 60 * 60 * 1000));
    const rows = await db()
      .select({
        source: sourceItems.source,
        sourceId: sourceItems.sourceId,
        title: sourceItems.title,
        url: sourceItems.url,
        description: sourceItems.description,
        metrics: sourceItems.metrics,
      })
      .from(sourceItems)
      .where(
        and(
          inArray(sourceItems.source, ['hackernews', 'lobsters']),
          gte(sourceItems.capturedDate, start),
        ),
      );
    const picked = rankWeeklyReads(rows);
    // 标题/摘要转中文：同一个故事全局只翻一次（180 天缓存）。
    // 翻译失败不影响列表——渲染层退回英文原文，下周再试。
    try {
      const summaries = await loadStorySummaries(
        picked
          .filter((item) => (item.sourceId ?? '') !== '')
          .map((item) => ({
            source: item.source,
            sourceId: item.sourceId as string,
            title: item.title,
            description: item.abstract,
          })),
      );
      return picked.map((item) => {
        if (!item.sourceId) return item;
        // loadStorySummaries 的结果 key 是 `source:sourceId`（不是带前缀的 KV key）。
        const summary = summaries.get(`${item.source}:${item.sourceId}`);
        return summary
          ? { ...item, titleZh: summary.title, abstractZh: summary.abstract || undefined }
          : item;
      });
    } catch {
      return picked;
    }
  } catch {
    return [];
  }
}

/**
 * 机会卡的红心状态：仓库名小写 → like/dislike。
 *
 * readFeedback 内部已 fail-open（坏值/超期/DB 错都返回空），这里不再兜底；
 * 第一屏拿不到状态就按未点过渲染，不影响卡片本身。
 */
export async function mobileFeedback(userid: string): Promise<Map<string, FeedbackKind>> {
  return feedbackByRepo(await readFeedback(userid));
}

/**
 * 收藏页一页多少条。
 *
 * 原来一次给 30 条且没有分页——收藏多的用户永远看不到第 31 个，
 * 也没有任何「还有更多」的提示，像丢了。20 条一页，手机上滚两屏正好。
 */
export const FAVORITES_PAGE_SIZE = 20;
/** 收藏时抓元数据的超时：失败就算了，收藏本身已经成功。 */
export const BACKFILL_TIMEOUT_MS = 2500;

/**
 * 批量读 `repo-zh:` 中文简介缓存（收藏里绝大多数仓库都在简报/机会里出现过）。
 * 一条 inArray 查询，不调模型、不发网络请求。
 */
async function readZhSummaries(fullNames: string[]): Promise<Map<string, string>> {
  const map = new Map<string, string>();
  if (fullNames.length === 0) return map;
  try {
    const keys = fullNames.map((name) => `repo-zh:${name}`);
    const rows = await db()
      .select({ key: kvCache.key, value: kvCache.value })
      .from(kvCache)
      .where(inArray(kvCache.key, keys));
    for (const row of rows) {
      const value = row.value as { zh?: unknown } | null;
      const zh = typeof value?.zh === 'string' ? value.zh.trim() : '';
      if (zh === '') continue;
      map.set(row.key.slice('repo-zh:'.length).toLowerCase(), zh);
    }
  } catch {
    // 读不到就当没有——描述栏留空，不影响卡片
  }
  return map;
}

/**
 * 机会归档的中文简介（只读缓存，零模型调用）。
 *
 * 新归档在构建联想时已经带 `summaryZh`；这里救的是上线前的旧归档——
 * 命中全局 `repo-zh:` 缓存就显示中文，没命中由渲染层退回中文占位，
 * 后台再补翻（见 translateArchiveSummaries），下次进页面就是完整中文。
 */
export async function mobileArchiveSummaries(
  fullNames: string[],
): Promise<Map<string, string>> {
  return readZhSummaries(fullNames);
}

/** 后台补翻旧归档缺失的中文简介；失败只打日志，绝不影响本次渲染。 */
export async function translateArchiveSummaries(
  items: Array<{ fullName: string; description: string | null; topics?: string[] }>,
): Promise<void> {
  if (items.length === 0) return;
  try {
    await loadRepoSummaries(items);
  } catch (err) {
    console.warn(
      '[mobile] archive summary translation failed:',
      err instanceof Error ? err.message : err,
    );
  }
}

export interface SentDigestEnrichment {
  digests: SentDigest[];
  /** 旧记录缺中文简介、但 repos 里有英文描述：交给后台翻一次，下次打开就是中文。 */
  translate: Array<{ fullName: string; description: string }>;
}

/**
 * 往期简报补简介：早期只存了 fullName（description=null、stars=0），
 * 渲染出来只剩「名字 + 星数」。推送时这些仓库几乎都进过 `repo-zh` 全局缓存，
 * 所以先零成本读缓存；没命中的排队后台补翻。
 *
 * 中文界面只认真正的中文简介：存根/缓存里可能残留英文降级值（LLM 失败时
 * 直接把 description 截断写进 `zh`），不能把它当中文展示；同时把英文原文
 * 留给英文界面并排队补翻，下次打开就是中文。
 */
export async function enrichSentDigests(
  digests: SentDigest[],
): Promise<SentDigestEnrichment> {
  const names = new Map<string, string>();
  for (const digest of digests) {
    for (const item of digest.items) {
      const hasZhDescription =
        item.description !== null && looksChinese(item.description);
      if (hasZhDescription && item.stars > 0) continue;
      names.set(item.fullName.toLowerCase(), item.fullName);
    }
  }
  if (names.size === 0) return { digests, translate: [] };

  const wanted = [...names.values()];
  const zh = await readZhSummaries(wanted);
  const meta = new Map<
    string,
    { description: string | null; stars: number; language: string | null }
  >();
  try {
    const rows = await db()
      .select({
        fullName: repos.fullName,
        description: repos.description,
        stars: repos.stars,
        language: repos.language,
      })
      .from(repos)
      .where(inArray(repos.fullName, wanted));
    for (const row of rows) {
      meta.set(row.fullName.toLowerCase(), {
        description: row.description,
        stars: row.stars,
        language: row.language,
      });
    }
  } catch {
    // 元数据查不到就只靠中文缓存；往期能显示多少算多少，不能拖垮页面
  }

  const translate: SentDigestEnrichment['translate'] = [];
  const queued = new Set<string>();
  const enriched = digests.map((digest) => ({
    ...digest,
    items: digest.items.map((item) => {
      const key = item.fullName.toLowerCase();
      const row = meta.get(key);
      const storedZh =
        item.description !== null && looksChinese(item.description)
          ? item.description.trim()
          : null;
      const cachedZhRaw = zh.get(key);
      const cachedZh =
        cachedZhRaw !== undefined && looksChinese(cachedZhRaw)
          ? cachedZhRaw
          : null;
      const rowDescription = row?.description?.trim() || null;
      const rowZh =
        rowDescription !== null && looksChinese(rowDescription)
          ? rowDescription
          : null;
      const description = storedZh ?? cachedZh ?? rowZh ?? null;
      const storedEn = item.descriptionEn?.trim() || null;
      const storedRaw = item.description?.trim() || null;
      // 老存根没有英文原文：repos 行的原始描述就是英文，用它补上。
      const descriptionEn = storedEn ?? rowDescription ?? storedRaw ?? null;
      const translateSource =
        (descriptionEn !== null && !looksChinese(descriptionEn)
          ? descriptionEn
          : null) ??
        (storedRaw !== null && !looksChinese(storedRaw) ? storedRaw : null);
      const stars = item.stars > 0 ? item.stars : (row?.stars ?? 0);
      const language = item.language ?? row?.language ?? null;
      if (
        description === null &&
        translateSource !== null &&
        !queued.has(key)
      ) {
        queued.add(key);
        translate.push({ fullName: item.fullName, description: translateSource });
      }
      return { ...item, description, descriptionEn, stars, language };
    }),
  }));
  // 一轮页面最多补 24 条：这是展示增强，别让一次打开触发几十次模型调用。
  return { digests: enriched, translate: translate.slice(0, 24) };
}

/**
 * 确保一个仓库的元数据落进 `repos`。收藏时调用，收藏页就永远不必再发网络请求。
 *
 * 已有描述直接返回——既省 GitHub 额度，也让「收藏→取消→收藏」的连点不产生外呼。
 * token 缺省用运营方的 `GITHUB_TOKEN`：不依赖用户绑定 GitHub，谁都能补上。
 *
 * 冲突时只补空、不覆盖：热榜抓来的 description/stars 更权威，
 * 但「行存在而 description 是 null」的情况要能补上（否则永远补不进去）。
 */
export async function ensureRepoMeta(fullName: string, token?: string): Promise<void> {
  const authToken = token ?? env.GITHUB_TOKEN;
  if (!authToken) return;
  const [existing] = await db()
    .select({ description: repos.description })
    .from(repos)
    .where(eq(repos.fullName, fullName))
    .limit(1);
  if (existing?.description) return;
  const response = await fetch(`https://api.github.com/repos/${fullName}`, {
    headers: {
      authorization: `Bearer ${authToken}`,
      accept: 'application/vnd.github+json',
      'user-agent': 'ghtrending-agent/1.0',
    },
    signal: AbortSignal.timeout(BACKFILL_TIMEOUT_MS),
  });
  if (!response.ok) return;
  const data = (await response.json()) as {
    name?: unknown;
    owner?: { login?: unknown };
    description?: unknown;
    language?: unknown;
    topics?: unknown;
    stargazers_count?: unknown;
    html_url?: unknown;
  };
  const [owner, name] = fullName.split('/');
  if (!owner || !name) return;
  await db()
    .insert(repos)
    .values({
      fullName,
      name: typeof data.name === 'string' ? data.name : name,
      owner: typeof data.owner?.login === 'string' ? data.owner.login : owner,
      description: typeof data.description === 'string' ? data.description : null,
      language: typeof data.language === 'string' ? data.language : null,
      topics: Array.isArray(data.topics)
        ? data.topics.filter((t): t is string => typeof t === 'string')
        : [],
      stars: typeof data.stargazers_count === 'number' ? data.stargazers_count : 0,
      htmlUrl: typeof data.html_url === 'string' ? data.html_url : `https://github.com/${fullName}`,
    })
    .onConflictDoUpdate({
      target: repos.fullName,
      set: {
        description: sql`coalesce(${repos.description}, excluded.description)`,
        stars: sql`greatest(${repos.stars}, excluded.stars)`,
        topics: sql`case when cardinality(${repos.topics}) = 0 then excluded.topics else ${repos.topics} end`,
      },
    });
}

export interface FavoriteRepoMeta {
  fullName: string;
  description: string | null;
  language: string | null;
  stars: number;
}

/** GitHub GraphQL 一次批量取元数据的上限：收藏一页 20 个。 */
const FAVORITE_META_BATCH = 20;

/**
 * 历史收藏的星数补拉：绑定 GitHub 时导入的 star 只有名字，repos 里没有行，
 * 收藏页就只剩名字（stars=0）。一次 GraphQL 查询把这一页的仓库元数据全拿回来，
 * 首屏就能显示星标，同时写回 repos，下次零成本。
 *
 * GraphQL 读公开仓库只需要任意有效 token：优先用户自己的绑定 token，
 * 没有/过期时退回运营方 GITHUB_TOKEN。任何失败都返回空 Map——收藏页照常渲染。
 */
export async function backfillFavoriteMeta(
  fullNames: string[],
  token?: string,
): Promise<Map<string, FavoriteRepoMeta>> {
  const result = new Map<string, FavoriteRepoMeta>();
  const authToken = token ?? env.GITHUB_TOKEN;
  if (!authToken || fullNames.length === 0) return result;

  const unique = new Map<string, { fullName: string; owner: string; name: string }>();
  for (const fullName of fullNames) {
    const [owner, name] = fullName.split('/');
    if (!owner || !name) continue;
    unique.set(fullName.toLowerCase(), { fullName, owner, name });
  }
  const entries = [...unique.values()].slice(0, FAVORITE_META_BATCH);
  if (entries.length === 0) return result;

  const defs: string[] = [];
  const fields: string[] = [];
  const variables: Record<string, string> = {};
  entries.forEach((entry, index) => {
    defs.push(`$o${index}: String!`, `$n${index}: String!`);
    variables[`o${index}`] = entry.owner;
    variables[`n${index}`] = entry.name;
    fields.push(
      `r${index}: repository(owner: $o${index}, name: $n${index}) { nameWithOwner description stargazerCount primaryLanguage { name } url }`,
    );
  });

  let data: Record<string, unknown>;
  try {
    const response = await fetch('https://api.github.com/graphql', {
      method: 'POST',
      headers: {
        authorization: `Bearer ${authToken}`,
        accept: 'application/vnd.github+json',
        'content-type': 'application/json',
        'user-agent': 'ghtrending-agent/1.0',
      },
      body: JSON.stringify({
        query: `query(${defs.join(', ')}) { ${fields.join(' ')} }`,
        variables,
      }),
      signal: AbortSignal.timeout(BACKFILL_TIMEOUT_MS),
    });
    if (!response.ok) return result;
    const payload = (await response.json()) as { data?: Record<string, unknown> };
    data = payload.data ?? {};
  } catch {
    return result;
  }

  const inserts: Array<{
    fullName: string;
    name: string;
    owner: string;
    description: string | null;
    language: string | null;
    topics: string[];
    stars: number;
    htmlUrl: string;
  }> = [];
  const seen = new Set<string>();
  for (const [alias, raw] of Object.entries(data)) {
    const index = Number(alias.slice(1));
    const entry = entries[index];
    if (!entry || typeof raw !== 'object' || raw === null) continue;
    const repo = raw as {
      nameWithOwner?: unknown;
      description?: unknown;
      stargazerCount?: unknown;
      primaryLanguage?: { name?: unknown } | null;
      url?: unknown;
    };
    if (typeof repo.nameWithOwner !== 'string' || typeof repo.stargazerCount !== 'number') {
      continue;
    }
    const meta: FavoriteRepoMeta = {
      fullName: repo.nameWithOwner,
      description: typeof repo.description === 'string' ? repo.description : null,
      language:
        typeof repo.primaryLanguage?.name === 'string' ? repo.primaryLanguage.name : null,
      stars: repo.stargazerCount,
    };
    // 调用方按收藏行里的原始大小写查；同时写入 GitHub 的规范名，下一轮 join 能命中。
    result.set(entry.fullName.toLowerCase(), meta);
    result.set(meta.fullName.toLowerCase(), meta);
    if (seen.has(meta.fullName.toLowerCase())) continue;
    seen.add(meta.fullName.toLowerCase());
    const [owner, name] = meta.fullName.split('/');
    inserts.push({
      fullName: meta.fullName,
      name: name ?? entry.name,
      owner: owner ?? entry.owner,
      description: meta.description,
      language: meta.language,
      topics: [],
      stars: meta.stars,
      htmlUrl: typeof repo.url === 'string' ? repo.url : `https://github.com/${meta.fullName}`,
    });
  }

  if (inserts.length > 0) {
    try {
      await db()
        .insert(repos)
        .values(inserts)
        .onConflictDoUpdate({
          target: repos.fullName,
          set: {
            description: sql`coalesce(${repos.description}, excluded.description)`,
            stars: sql`greatest(${repos.stars}, excluded.stars)`,
            language: sql`coalesce(${repos.language}, excluded.language)`,
          },
        });
    } catch (err) {
      // 写库失败不影响这一屏：返回值已经能让卡片显示星数
      console.warn(
        '[mobile] favorite meta backfill failed:',
        err instanceof Error ? err.message : err,
      );
    }
  }
  return result;
}

export interface FavoritesPage {
  items: MobileRepo[];
  /** 收藏总数（不是本页条数）。 */
  total: number;
  /** 归一化后的页码（越界会被夹回合法范围）。 */
  page: number;
  pages: number;
}

/**
 * 我的收藏：按收藏时间倒序分页，join repos 拿描述/stars/语言。
 *
 * 收藏行只存 fullName，元数据全靠 join——历史收藏里有不少行在 repos 里根本没有
 * 对应记录（「收藏 N」来自搜索结果、绑定 GitHub 时导入的 star 只有名字），
 * 于是卡片上没有星数。这里先用本地数据兜底：中文简介缓存 → repos 行 →
 * 当天快照的星数；仍缺的由收藏页用 GraphQL 批量补拉（backfillFavoriteMeta）。
 */
export async function mobileFavorites(
  userid: string,
  page = 1,
): Promise<FavoritesPage> {
  try {
    const [countRow] = await db()
      .select({ n: sql<number>`count(*)::int` })
      .from(favorites)
      .where(eq(favorites.wecomUserid, userid));
    const total = Number(countRow?.n ?? 0);
    const pages = Math.max(1, Math.ceil(total / FAVORITES_PAGE_SIZE));
    const current = Math.min(Math.max(1, Math.trunc(page) || 1), pages);

    const rows = await db()
      .select({
        fullName: favorites.fullName,
        description: repos.description,
        stars: repos.stars,
        htmlUrl: repos.htmlUrl,
        language: repos.language,
      })
      .from(favorites)
      // 仓库名大小写不敏感：favorites 可能存的是搜索/导入时的写法，
      // repos 是 GitHub 规范名；直接 eq 会让同一仓库 join 不上、星数变 0。
      .leftJoin(repos, sql`lower(${repos.fullName}) = lower(${favorites.fullName})`)
      .where(eq(favorites.wecomUserid, userid))
      .orderBy(desc(favorites.createdAt))
      .limit(FAVORITES_PAGE_SIZE)
      .offset((current - 1) * FAVORITES_PAGE_SIZE);
    if (rows.length === 0) return { items: [], total, page: current, pages };

    const snapshot = await readDailySnapshotCache().catch(() => null);
    const zhFromSnapshot = new Map(
      (snapshot?.items ?? []).map((i) => [
        i.fullName.toLowerCase(),
        i.summary ?? i.short ?? i.description,
      ]),
    );
    // 今天榜单里出现过的仓库自带星数：join 没命中时先用它，少发一次外部请求。
    const starsFromSnapshot = new Map(
      (snapshot?.items ?? []).map((i) => [i.fullName.toLowerCase(), i.stars]),
    );
    const zh = await readZhSummaries(rows.map((row) => row.fullName));

    return {
      items: rows.map((row) => {
        const key = row.fullName.toLowerCase();
        return {
          fullName: row.fullName,
          description: zhFromSnapshot.get(key) ?? zh.get(key) ?? row.description ?? null,
          descriptionEn: row.description ?? null,
          stars: row.stars ?? starsFromSnapshot.get(key) ?? 0,
          htmlUrl: row.htmlUrl ?? `https://github.com/${row.fullName}`,
          language: row.language ?? null,
        };
      }),
      total,
      page: current,
      pages,
    };
  } catch {
    return { items: [], total: 0, page: 1, pages: 1 };
  }
}

/**
 * 这个用户已经收藏了哪些仓库（小写 fullName）。
 * 机会/热榜的收藏按钮要靠它区分「收藏」与「已收藏」——否则点完刷新一看还是
 * 「收藏」，用户会以为没成功。
 */
export async function favoriteNames(userid: string): Promise<Set<string>> {
  try {
    const rows = await db()
      .select({ fullName: favorites.fullName })
      .from(favorites)
      .where(eq(favorites.wecomUserid, userid));
    return new Set(rows.map((row) => row.fullName.toLowerCase()));
  } catch {
    return new Set();
  }
}

export interface MobileTaste {
  /** 红心记录：感兴趣 / 不感兴趣各多少个。 */
  likes: number;
  dislikes: number;
  /** 已收藏仓库数。 */
  favorites: number;
  /** 正向信号（来自收藏 + 红心），按权重取前几。 */
  languages: Array<{ name: string; weight: number }>;
  topics: Array<{ name: string; weight: number }>;
  /** 被「不感兴趣」压到屏蔽线的语言。 */
  suppressed: string[];
}

export interface MobileAccount {
  active: boolean;
  digestCount: number;
  opportunityCount: number;
  pushTime: string;
  intervalDays: number;
  tracked: number;
  trackedItems: Array<{ identifier: string; displayName: string }>;
  topics: string[];
  languages: string[];
  keywords: string[];
  /** 真正攒出来的口味（收藏 + 红心），和上面手动设置的三组分开显示。 */
  taste: MobileTaste;
  /** 设置模型页的一次性 token（15 分钟、只能用一次），面板拼 H5 内页链接用。 */
  setKeyToken: string;
  /** AI Key 现状：换 Key 前先告诉用户「现在用的是哪套」。 */
  llm: { custom: boolean; model: string | null; dailyLimit: number };
}

/**
 * 我的页：订阅偏好 + 跟踪数 + 口味 + 模型状态，都是轻量读。
 *
 * 不再读 profile（「我的记忆」）：H5 上那块已经整块删掉，
 * 少一次 DB 往返，也少一个用户不知道填什么好的输入框。
 */
export async function mobileAccount(userid: string): Promise<MobileAccount> {
  const [sub, tracked, llm, signals, events] = await Promise.all([
    readSubscription(userid).catch(() => null),
    listTracked(userid).catch(() => []),
    loadUserLlm(userid).catch(() => null),
    loadUserSignals(userid).catch(() => null),
    readFeedback(userid).catch(() => []),
  ]);
  const prefs = normalizePreferences(sub?.preferences ?? {});
  const ranked = (weights: Map<string, number> | undefined): Array<{ name: string; weight: number }> =>
    [...(weights ?? new Map<string, number>())]
      .filter(([, weight]) => weight > 0)
      .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
      .slice(0, 4)
      .map(([name, weight]) => ({ name, weight }));
  return {
    active: sub?.active ?? false,
    digestCount: prefs.digestCount,
    opportunityCount: prefs.opportunityCount,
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
    taste: {
      likes: events.filter((event) => event.kind === 'like').length,
      dislikes: events.filter((event) => event.kind === 'dislike').length,
      favorites: signals?.starred.size ?? 0,
      languages: ranked(signals?.languageBoost),
      topics: ranked(signals?.topicBoost),
      suppressed: [...(signals?.suppressed ?? [])].sort(),
    },
    setKeyToken: signSetKeyToken(userid),
    llm: {
      custom: llm !== null,
      model: llm?.model ?? null,
      dailyLimit: normalizeLlmDailyLimit(sub?.preferences[LLM_DAILY_LIMIT_PREF_KEY]),
    },
  };
}
