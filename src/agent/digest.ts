import { and, eq, isNull, or, sql, type SQL } from 'drizzle-orm';
import { BRAND } from '../brand.js';
import { productionBaseUrl } from '../http/base-url.js';
import { buildClickLink } from '../panel/click.js';
import { signPanelToken } from '../panel/token.js';
import { getPanelVersion } from '../panel/version.js';
import { buildAssociations } from './association.js';
import { db } from '../db/client.js';
import { repos, searchCaches, subscribers, trendingEntries } from '../db/schema.js';
import { loadStarredNames } from '../github/starred-names.js';
import { note, traceError, withTrace } from '../obs/trace.js';
import { sendWeComNews, sendWeComText } from '../shared/wecom-api.js';
import {
  NEWS_MAX_ARTICLES,
  buildNewsArticles,
  deriveShort,
  type NewsArticle,
} from '../shared/news.js';
import { formatEntryLine } from '../shared/text.js';
import {
  associationRuleReason,
  isGenericAssociationReason,
  splitAssociationCard,
} from '../shared/association-card.js';
import { loadAbstractSafe } from './abstract.js';
import { applyHardFilters, passesGrowth } from './digest-filter.js';
import {
  getDailySnapshot,
  selectEntriesForPreferences,
  type DigestSnapshot,
  type DigestSnapshotItem,
} from './digest-snapshot.js';
import {
  pushedRecently,
  readPushHistory,
  recordPush,
} from './push-history.js';
import { invalidateDueState } from './due-state-cache.js';
import { recordSentDigest } from './sent-digest.js';
import { DEFAULT_DIGEST_COUNT, MAX_OPPORTUNITY_COUNT, normalizePreferences } from './preferences.js';
import { loadRepoSummaries } from './repo-summary.js';
import { normalizeRepoName } from './repo-name.js';
import { loadUserSignalsStrict, rankByTaste, type UserSignals } from './taste.js';
import { readBatch, takeMoreHint } from './digest-batch.js';
import { calendarDaysBetween, shanghaiHHMM, shanghaiMinutes, shanghaiToday } from './time.js';

/**
 * 偏好常量与规范化函数已迁到 preferences.ts（读取侧与「我的订阅」展示侧共用）。
 * 仍从本模块转出：老调用方（onboarding / 测试）不需要改导入路径。
 */
export {
  DEFAULT_DIGEST_COUNT,
  DEFAULT_PUSH_TIME,
  MAX_DIGEST_COUNT,
  MAX_INTERVAL_DAYS,
  MIN_DIGEST_COUNT,
  MIN_INTERVAL_DAYS,
  normalizePreferences,
} from './preferences.js';

export { calendarDaysBetween, shanghaiHHMM, shanghaiMinutes, shanghaiToday } from './time.js';

/**
 * 每日简报：按订阅者偏好取近 7 天 topN 热榜条目，每条一行
 * （仓库可点链接 + 中文简介），走企微文本消息推送。
 * 简介经 loadRepoSummaries（Task 1）批量生成 + 全局 kv 缓存，失败自动降级，
 * repo 列表永远存在。
 *
 * 数据获取不复用 searchTrending：后者按"用户最近一次检索"的语义写 search_caches，
 * 每日定时任务不该借用那条通道；推送成功后本模块用 saveRecentResults 按
 * **消息实际展示的顺序**（含 digestCount 与 1900 字节截断）覆盖写 search_caches，
 * 让用户收到简报后直接「收藏 N」即可引用其中条目；用户随后搜索会正常覆盖。
 */

/** 简报榜单周期：近 7 天（周榜）。 */
const PERIOD_DAYS = 7;
/** 候选池大小：关键词轻量排序后取前 N 条。 */
const POOL_SIZE = 20;
/** 企微文本消息 2048 字节上限的安全阈值（与搜索回复一致）。 */
const MAX_DIGEST_BYTES = 1900;
/** 截断标注。 */
const TRUNCATION_NOTE = '（内容过长，已截断）';
/** 榜单为空时的占位文案。 */
const EMPTY_NOTICE = '今日暂无符合条件的热榜项目。';
/** 简报页脚：用具体例子教「序号精确反馈」（用户不会自己想到可以带序号）。 */
export const DIGEST_FOOTER =
  '💡 「收藏 3」收藏第 3 条；「不感兴趣 3」只针对它；「我的订阅」看设置；「帮助」看全部';

/** 连续这么多天没有值得推的项目时，补一句「还在，只是没新东西」。 */
export const QUIET_NOTE_AFTER_DAYS = 3;

const DAY_MS = 24 * 3600 * 1000;

/**
 * 静默补助：沉默是正确的，但要能被理解成「今天没新东西」而不是「坏了」。
 * 被「不感兴趣」屏蔽时点名原因；设置了语言偏好时说明当前只看哪些。
 */
export function quietNote(languages: string[], suppressedHit: string[]): string {
  let text = '最近没有明显增长的新项目，有值得看的会第一时间推给你。';
  if (suppressedHit.length > 0) {
    text += `（已按你的「不感兴趣」屏蔽 ${suppressedHit.join('、')}）`;
  } else if (languages.length > 0) {
    text += `（当前只看 ${languages.join('/')}，发「订阅 …」可调整）`;
  }
  return text;
}

/** 简报单条：join 后的仓库 + 热榜快照字段。 */
interface DigestEntry {
  fullName: string;
  description: string | null;
  topics: string[];
  language: string | null;
  stars: number;
  starsDelta: number;
  isNew: boolean;
  htmlUrl: string;
}

/**
 * 一条实际送达的简报存根（面板「往期简报」用）。
 *
 * 早期只存 fullName，往期里就只剩「名字 + 星数」，用户不知道当时推的仓库
 * 是做什么的。这里把推送时那句中文简介、星数、语言一起留下，
 * `recordSentDigest` 按原样落 KV。
 */
export interface DigestSentEntry {
  fullName: string;
  description: string | null;
  stars: number;
  htmlUrl: string;
  language: string | null;
}

function byteLength(text: string): number {
  return Buffer.byteLength(text, 'utf8');
}

function headerLine(date: string, personalized = false): string {
  // 和内容分流同口径：有行为的用户第一眼就知道「为你挑的」在里面。
  const lead = personalized ? '为你精选' : '今日 GitHub 热榜';
  return `📊 ${BRAND.name} · ${lead}（${date}）`;
}

/**
 * 组装 topN 查询 SQL（trending_entries join repos）。
 * - 近 7 天窗口：`date >= now() - make_interval(days => 7)`
 * - languages 非空：`lower(repos.language) IN (...)`（参数化；偏好已小写化，
 *   repos.language 为 null 时 lower(null) 不匹配即天然排除）；空 → 不过滤（全量榜）
 * - 去重：`distinct on (full_name)`，组内取 stars_delta 最大的一行
 * - 外层按 stars_delta 降序取候选池
 */
function composeTopSql(languages: string[]): SQL {
  const conditions: SQL[] = [
    sql`${trendingEntries.date} >= now() - make_interval(days => ${PERIOD_DAYS})`,
  ];
  if (languages.length > 0) {
    const languageValues = sql.join(
      languages.map((language) => sql`${language}`),
      sql`, `,
    );
    conditions.push(sql`lower(${repos.language}) in (${languageValues})`);
  }

  return sql`
    select * from (
      select distinct on (${trendingEntries.fullName})
        ${trendingEntries.fullName} as ${sql.identifier('fullName')},
        ${repos.description} as ${sql.identifier('description')},
        ${repos.topics} as ${sql.identifier('topics')},
        ${repos.language} as ${sql.identifier('language')},
        ${repos.stars} as ${sql.identifier('stars')},
        ${repos.htmlUrl} as ${sql.identifier('htmlUrl')},
        ${trendingEntries.starsDelta} as ${sql.identifier('starsDelta')},
        ${trendingEntries.isNew} as ${sql.identifier('isNew')}
      from ${trendingEntries}
      join ${repos} on ${repos.fullName} = ${trendingEntries.fullName}
      where ${sql.join(conditions, sql` and `)}
      order by ${trendingEntries.fullName}, ${trendingEntries.starsDelta} desc
    ) as ${sql.identifier('deduped')}
    order by ${sql.identifier('starsDelta')} desc
    limit ${POOL_SIZE}
  `;
}

async function fetchTopEntries(languages: string[]): Promise<DigestEntry[]> {
  const { rows } = await db().execute(composeTopSql(languages));

  // SQL 已 distinct on (full_name)；此处再按 full_name 兜底去重（与检索一致）。
  const seen = new Set<string>();
  const entries: DigestEntry[] = [];
  for (const row of rows) {
    const fullName = String(row.fullName);
    if (seen.has(fullName)) {
      continue;
    }
    seen.add(fullName);
    entries.push({
      fullName,
      description: row.description == null ? null : String(row.description),
      topics: Array.isArray(row.topics) ? row.topics.map((t) => String(t)) : [],
      language: row.language == null ? null : String(row.language),
      stars: Number(row.stars),
      starsDelta: Number(row.starsDelta),
      isNew: Boolean(row.isNew),
      htmlUrl: row.htmlUrl == null ? '' : String(row.htmlUrl),
    });
  }
  return entries;
}

function matchesKeyword(entry: DigestEntry, keyword: string): boolean {
  return (
    entry.fullName.toLowerCase().includes(keyword) ||
    (entry.description ?? '').toLowerCase().includes(keyword) ||
    entry.topics.some((topic) => topic.toLowerCase().includes(keyword))
  );
}

/**
 * keywords 轻量应用：命中任一关键词的条目稳定地排到前面（Array.sort 稳定，
 * 同分保持 stars_delta 顺序），不丢弃任何条目 —— 关键词只影响排序，
 * 列表绝不因关键词清空。
 */
function rankByPreferences(
  entries: DigestEntry[],
  keywords: string[],
): DigestEntry[] {
  const active = keywords
    .map((keyword) => keyword.trim().toLowerCase())
    .filter(Boolean);
  if (active.length === 0) {
    return entries;
  }
  return [...entries].sort(
    (a, b) =>
      Number(active.some((keyword) => matchesKeyword(b, keyword))) -
      Number(active.some((keyword) => matchesKeyword(a, keyword))),
  );
}

/**
 * 加载仓库中文简介；失败时降级为空 Map（该批条目省略简介），
 * 绝不因摘要失败丢掉整份简报。
 */
async function loadSummariesSafe(
  entries: DigestEntry[],
): Promise<Map<string, string>> {
  try {
    return await loadRepoSummaries(entries);
  } catch (err) {
    console.error('loadRepoSummaries failed (degrade to no-summary):', err);
    return new Map();
  }
}

/**
 * 头部 + 单行列表 + 页脚拼接；超过 1900 字节时从尾部逐条丢弃并标注截断。
 * 空列表只回占位文案（无可收藏条目，不带收藏页脚）。
 * 返回 keptCount：最终消息里实际展示的条目数（供 entries 与缓存对齐）。
 */
function assemble(
  header: string,
  lines: string[],
  intro?: string | null,
): { text: string; keptCount: number } {
  if (lines.length === 0) {
    const parts = [header];
    if (intro) {
      parts.push('', intro);
    }
    parts.push('', EMPTY_NOTICE);
    return { text: parts.join('\n'), keptCount: 0 };
  }
  const build = (kept: string[], truncated: boolean): string => {
    const parts = [header];
    if (intro) {
      parts.push('', intro);
    }
    parts.push('', ...kept);
    if (truncated) {
      parts.push(TRUNCATION_NOTE);
    }
    parts.push(DIGEST_FOOTER);
    return parts.join('\n');
  };
  const full = build(lines, false);
  if (byteLength(full) <= MAX_DIGEST_BYTES) {
    return { text: full, keptCount: lines.length };
  }
  let kept = lines;
  while (kept.length > 0) {
    kept = kept.slice(0, -1);
    const candidate = build(kept, true);
    if (byteLength(candidate) <= MAX_DIGEST_BYTES) {
      return { text: candidate, keptCount: kept.length };
    }
  }
  // 理论不可达：截断标注 + 页脚本身远小于 1900 字节。
  return { text: build([], true), keptCount: 0 };
}

/**
 * 构建单个订阅者的每日简报文本 + 消息里实际展示的可收藏条目
 * （全中文文案，纯文本单行 + 裸链接 + 中文简介）。
 * - preferences.languages 为空/缺失 → 全量语言榜；非空（已小写化）→ lower(repos.language) IN 过滤
 * - keywords 轻量提升排序（不丢弃条目）
 * - 条数按 preferences.digestCount（clamp 1–8，默认 8；企微 news 一条最多 8 篇）
 * - 头部日期按北京时间（now 可注入，供测试与 Task 5 复用）
 * - 简介失败（null/抛错/缓存未命中降级）→ 无破折号后段，repo 列表始终存在
 * - entries 顺序 = 消息行顺序（排序 + digestCount 截断 + 1900 字节截断之后）；
 *   空榜 → []。「收藏 N」按此序号引用，绝不指向消息里看不到的条目。
 */
export async function buildDigestWithEntries(
  sub: {
    preferences: {
      languages?: unknown;
      keywords?: unknown;
      digestCount?: unknown;
    };
  },
  now: Date = new Date(),
  accept?: (entry: DigestEntry) => boolean,
): Promise<{ content: string; entries: DigestSentEntry[] }> {
  const { languages, keywords, digestCount } = normalizePreferences(
    sub.preferences,
  );
  const pool = await fetchTopEntries(languages);
  const ranked = rankByPreferences(pool, keywords);
  const shownEntries = (accept === undefined ? ranked : ranked.filter(accept)).slice(
    0,
    digestCount,
  );
  const summaries = await loadSummariesSafe(shownEntries);
  const lines = shownEntries.map((entry, index) =>
    formatEntryLine(index + 1, entry, summaries.get(entry.fullName), shownEntries.map(e => e.fullName)),
  );
  // 与快照路径同口径的开头概览：只在真正有列表时生成，失败为 null（简报照常发）。
  const intro = await loadAbstractSafe(shownEntries, summaries);
  const { text, keptCount } = assemble(headerLine(shanghaiToday(now)), lines, intro);
  return {
    content: text,
    entries: shownEntries
      .slice(0, keptCount)
      .map((entry) => ({
        fullName: entry.fullName,
        description: summaries.get(entry.fullName) ?? entry.description,
        stars: entry.stars,
        htmlUrl: entry.htmlUrl,
        language: entry.language,
      })),
  };
}

/**
 * 从当日快照构建单个订阅者的简报（企微渠道）：
 * - 选择层与邮件共用 selectEntriesForPreferences（语言过滤 + 关键词排序 + 条数）
 * - Abstract 作为开头概览（快照构建失败时省略，格式与既有简报一致）
 * - 仍走 assemble 的 1900 字节截断；entries 与消息实际展示顺序对齐
 */
export async function buildDigestFromSnapshot(
  sub: {
    preferences: {
      languages?: unknown;
      keywords?: unknown;
      topics?: unknown;
      digestCount?: unknown;
    };
  },
  snapshot: DigestSnapshot,
  accept?: (item: DigestSnapshotItem) => boolean,
  personalized = false,
): Promise<{ content: string; entries: DigestSentEntry[] }> {
  const { languages, keywords, topics, digestCount } = normalizePreferences(
    sub.preferences,
  );
  const selected = selectEntriesForPreferences(
    snapshot.items,
    {
      languages,
      keywords,
      topics,
      digestCount,
    },
    DEFAULT_DIGEST_COUNT,
    accept,
  );
  const lines = selected.map((item, index) =>
    formatEntryLine(index + 1, item, item.summary, selected.map(e => e.fullName)),
  );
  const { text, keptCount } = assemble(
    headerLine(snapshot.date, personalized),
    lines,
    snapshot.abstract,
  );
  return {
    content: text,
    entries: selected
      .slice(0, keptCount)
      .map((entry) => ({
        fullName: entry.fullName,
        description: entry.summary ?? entry.cardDescription ?? entry.description,
        stars: entry.stars,
        htmlUrl: entry.htmlUrl,
        language: entry.language,
      })),
  };
}

/**
 * 联想卡片的中文仓库描述：`repo-zh` 缓存优先，回退原始英文 description。
 * 只在推送路径调用（每天每人最多 3 条）；失败不拖垮推送，直接回退。
 */
async function withAssociationSummaries<
  T extends { fullName: string; description: string | null; summaryZh?: string },
>(items: T[]): Promise<Array<T & { summary?: string | null }>> {
  // 构建联想时已经翻好并随候选带回来了：直接用，不再重复调一次模型。
  if (items.every((item) => (item.summaryZh ?? '').trim() !== '')) {
    return items.map((item) => ({ ...item, summary: item.summaryZh ?? null }));
  }
  const raw = new Map(
    items.map((item) => [
      item.fullName,
      splitAssociationCard(item.description).cardDescription ?? null,
    ]),
  );
  const fallback = items.map((item) => ({
    ...item,
    summary: raw.get(item.fullName) ?? null,
  }));
  if (items.length === 0) return fallback;
  try {
    const summaries = await loadRepoSummaries(
      items.map((item) => ({
        fullName: item.fullName,
        description: raw.get(item.fullName) ?? null,
      })),
    );
    return items.map((item) => ({
      ...item,
      summary: summaries.get(item.fullName) ?? raw.get(item.fullName) ?? null,
    }));
  } catch (err) {
    console.warn(
      '[digest] association summaries failed:',
      err instanceof Error ? err.message : err,
    );
    return fallback;
  }
}

/**
 * 从当日快照构建 news 卡片（企微的主格式）：
 * - 选择层与文本/邮件同源（语言过滤 + 关键词排序 + accept），再截到 8 篇；
 * - entries 与卡片顺序逐一对应，`收藏 N` 才能指向用户看到的那一条；
 * - 第 1 篇 OG 海报、其余条目不发图的规则在 `wecom/news.ts` 里。
 */
export async function buildDigestNewsFromSnapshot(
  sub: {
    wecomUserid?: string;
    preferences: {
      languages?: unknown;
      keywords?: unknown;
      topics?: unknown;
      digestCount?: unknown;
    };
  },
  snapshot: DigestSnapshot,
  options: {
    accept?: (item: DigestSnapshotItem) => boolean;
    /** 个性化推送：机会优先 + 热榜补足 + 末尾 H5 入口（共 8 条）。 */
    personalized?: {
      opportunities: Array<{
        fullName: string;
        description: string | null;
        stars: number;
        htmlUrl: string;
        /** 中文仓库描述（联想卡片正文）；缺省回退 description。 */
        summary?: string | null;
        /** 规则层理由重算用：主题、语言、话题。 */
        matchedTheme?: string;
        language?: string | null;
        topics?: string[];
      }>;
      panelUrl: string;
    };
  } = {},
): Promise<{ articles: NewsArticle[]; entries: { fullName: string }[] }> {
  const { languages, keywords, topics, digestCount, opportunityCount } =
    normalizePreferences(sub.preferences);
  const trending = selectEntriesForPreferences(
    snapshot.items,
    { languages, keywords, topics, digestCount },
    DEFAULT_DIGEST_COUNT,
    options.accept,
  );

  // 个性化分流：机会在前（受用户的 opportunityCount 限制）+ 热榜补足 + 末尾固定 H5 入口。
  // 无机会（新用户/无行为/用户设 0 条）→ 全热榜 7 条 + 入口，天然降级。
  // 入口位置固定是产品决定——用户要「知道去哪找」，不轮播。
  const personal = options.personalized;
  const opportunitySlots = Math.min(
    personal?.opportunities.length ?? 0,
    opportunityCount,
  );
  const trendingCount = Math.max(0, NEWS_MAX_ARTICLES - 1 - opportunitySlots);
  const opportunityNames = new Set(
    (personal?.opportunities ?? [])
      .slice(0, opportunitySlots)
      .map((o) => o.fullName.toLowerCase()),
  );
  const byName = new Map(snapshot.items.map((item) => [item.fullName, item]));

  // 机会条目补成 snapshot item 形状，让下游 buildNewsArticles 统一处理。
  const opportunityItems: DigestSnapshotItem[] = (personal?.opportunities ?? [])
    .slice(0, opportunitySlots)
    .map((o) => {
      const fromSnapshot = byName.get(o.fullName);
      const card = splitAssociationCard(o.description);
      // 旧规则层的理由只有「与你关注的 X 相关」，所有卡片一个样；
      // 企微卡片也按候选自己的语言/话题/星数重算，和 H5 保持一致。
      const rawReason = card.reason?.trim() ?? '';
      const reason =
        rawReason !== '' && !isGenericAssociationReason(rawReason)
          ? rawReason
          : associationRuleReason({
              fullName: o.fullName,
              matchedTheme: o.matchedTheme ?? '',
              language: o.language ?? fromSnapshot?.language ?? null,
              topics: o.topics ?? fromSnapshot?.topics ?? [],
              stars: o.stars,
            });
      return {
        fullName: o.fullName,
        description: card.cardDescription ?? o.description,
        stars: o.stars,
        htmlUrl: o.htmlUrl,
        starsDelta: fromSnapshot?.starsDelta ?? 0,
        isNew: fromSnapshot?.isNew ?? false,
        language: o.language ?? fromSnapshot?.language ?? null,
        topics: o.topics ?? fromSnapshot?.topics ?? [],
        summary: o.summary ?? card.cardDescription ?? o.description ?? undefined,
        short: deriveShort(reason) || undefined,
        cardDescription: o.summary ?? card.cardDescription,
      };
    });
  const selected = personal
    ? [
        ...opportunityItems,
        ...trending
          .filter((t) => !opportunityNames.has(t.fullName.toLowerCase()))
          .slice(0, trendingCount),
      ]
    : trending.slice(0, NEWS_MAX_ARTICLES);

  // 企微推送的链接走短链：点一下记一次真实 attention（+ 曝光去重）。
  // 本地/无生产域名时回退裸 GitHub，保证卡片永远点得开。
  const base = productionBaseUrl();
  const linkOf = (entry: { fullName: string }): string | undefined => {
    const raw = byName.get(entry.fullName)?.htmlUrl;
    if (base === null || sub.wecomUserid === undefined || sub.wecomUserid === '') {
      return raw;
    }
    return buildClickLink(base, sub.wecomUserid, entry.fullName);
  };
  let articles = buildNewsArticles(
    selected.map((item) => ({
      fullName: item.fullName,
      stars: item.stars,
      starsDelta: item.starsDelta,
      isNew: item.isNew,
      language: item.language,
      summary: item.summary,
      short: item.short,
      cardDescription: item.cardDescription,
      // 机会不是热榜条目，没有可比的当日增量：标题只留总星。
      hideDelta: opportunityNames.has(item.fullName.toLowerCase()),
    })),
    { htmlUrlOf: linkOf },
  );

  // 末尾固定 H5 面板入口卡（位置固定是产品决定，用户要「知道去哪找」）。
  // 入口卡的 url 走面板 token 短链，不记 repo 点击。
  // 不写牌面/结果：塔罗是进面板翻的，摘要里剧透就没有翻牌那一下了。
  if (personal && articles.length < NEWS_MAX_ARTICLES) {
    articles = [
      ...articles,
      {
        title: '打开完整面板 · 抽塔罗',
        description: '今天的三张塔罗 · 热榜 · 收藏，都在里面',
        url: personal.panelUrl,
      },
    ].slice(0, NEWS_MAX_ARTICLES);
  }

  return {
    articles,
    entries: selected.map((item) => ({
      fullName: item.fullName,
      description: item.summary ?? item.cardDescription ?? item.description,
      // 往期英文界面用仓库原文；快照里那份最接近 GitHub 原描述。
      descriptionEn: byName.get(item.fullName)?.description ?? item.description,
      stars: item.stars,
      htmlUrl: byName.get(item.fullName)?.htmlUrl ?? `https://github.com/${item.fullName}`,
      language: item.language,
    })),
  };
}

/**
 * 构建单个订阅者的每日简报文本（Task 2/6 消费的薄封装，只返回 content）。
 */
export async function buildDigestForSubscriber(
  sub: {
    preferences: {
      languages?: unknown;
      keywords?: unknown;
      digestCount?: unknown;
    };
  },
  now: Date = new Date(),
): Promise<string> {
  const { content } = await buildDigestWithEntries(sub, now);
  return content;
}

/**
 * 把简报实际展示的条目按 search.ts 同语义覆盖写入 search_caches
 * （先 delete 该用户全部行，再 insert 一行；每用户至多一行）。
 * 空列表不写——绝不让空榜清掉用户上一次有效缓存。
 */
export async function saveRecentResults(
  wecomUserid: string,
  items: { fullName: string }[],
): Promise<void> {
  if (items.length === 0) {
    return;
  }
  const database = db();
  // 原子 upsert：一条语句由数据库保证「每用户至多一行」。
  // 此前 delete+insert 两次 await 之间有并发窗口——用户刚收到简报就发
  // 「收藏 N」时可能读到已删未插的空缓存。唯一约束 + onConflictDoUpdate
  // 从根上消除这个中间态（迁移 0007）。
  await database
    .insert(searchCaches)
    // 缓存只存「收藏 N」要用的标识；简介/星数留给 sent-digest 存根，别撑大这行。
    .values({
      wecomUserid,
      results: items.map((item) => ({ fullName: item.fullName })),
    })
    .onConflictDoUpdate({
      target: searchCaches.wecomUserid,
      set: {
        results: sql`excluded.results`,
        createdAt: sql`now()`,
      },
    });
}

/**
 * 失效该用户 search_caches 行（best-effort 兜底，可能 reject，由调用方吞掉）。
 * saveRecentResults 失败后调用：delete 步骤失败时旧行原样残留（insert 未执行），
 * 「收藏 N」会引用用户没收到的旧列表——失效后落回「无缓存」三态引导文案。
 * （若 delete 成功而 insert 失败，本就没有行，失效是幂等的。）
 */
export async function invalidateRecentResults(
  wecomUserid: string,
): Promise<void> {
  await db()
    .delete(searchCaches)
    .where(eq(searchCaches.wecomUserid, wecomUserid));
}

/**
 * pushDigests 返回值：sent=实际发送；skipped=门控未到/当日已发/未满间隔/抢占
 * 落败（含并发竞争）；failed=抢占成功后构建或发送失败（已回滚，下一小时重试）。
 */
export interface PushDigestsResult {
  sent: number;
  skipped: number;
  failed: number;
}

export interface PushDigestsOptions {
  /**
   * 整轮推送的时间预算（毫秒）。默认 240 秒：函数上限是 300 秒，
   * 留出快照构建、周复盘与收尾的余量。
   */
  budgetMs?: number;
  /** 只处理这一个用户（漏跑自愈用）；缺省处理全部 active 订阅者。 */
  onlyUserId?: string;
  /** 忽略「还没到推送时间」的门控（用户手动要简报时用）；间隔与当日已发仍然生效。 */
  ignorePushTime?: boolean;
  /**
   * 调用方已经取到的当天快照（cron 与邮件共用）。
   * `undefined` = 自行读取；`null` = 已知当天没有快照，走逐订阅者回退。
   */
  snapshot?: DigestSnapshot | null;
  /** 注入时钟（单测用）。 */
  clock?: () => number;
}

/** 默认 240 秒：给 maxDuration=300 留 60 秒余量。 */
export const PUSH_BUDGET_MS = 240_000;

/** 「HH:MM」→ 当日分钟数（pushTime 已经过 PUSH_TIME_RE 校验）。 */
function pushTimeMinutes(pushTime: string): number {
  const [hour, minute] = pushTime.split(':');
  return Number(hour) * 60 + Number(minute);
}

/**
 * 该订阅者今日是否可发（JS 侧门控，与抢占 SQL 的条件同语义）：
 * - 从未发送（last_digest_at 为 null）→ 可发；
 * - 上次发送的北京日期在「今天」或之后（当天已发/时钟偏移的未来时间）→ 不可发；
 * - 否则要求**北京日期差 >= intervalDays**。
 *
 * 间隔按日历日而不是精确 24 小时：claim 写入的是实际发送时刻，若再要求满
 * 24 小时，一次 tick 延迟（GitHub Actions 的每小时 cron 实测会晚十几分钟）
 * 就会让次日同一时刻差几分钟被跳过，实际推送时间从此永久后移。
 * 抢占 SQL 仍是并发下的权威（两进程同时读到 null 时只有一方能 UPDATE 成功）。
 */
export function eligibleForPush(
  lastDigestAt: Date | null,
  intervalDays: number,
  today: string,
): boolean {
  if (lastDigestAt === null) {
    return true;
  }
  const lastDay = shanghaiToday(lastDigestAt);
  if (lastDay >= today) {
    return false;
  }
  return calendarDaysBetween(lastDay, today) >= intervalDays;
}

/**
 * 条件 UPDATE 抢占（原子，防并发重复发送）：
 * `SET last_digest_at = now() WHERE id=$1 AND active AND
 *  (last_digest_at IS NULL OR (北京日期 < 今日 AND 北京日期差 >= intervalDays))`
 * 返回 true=抢到（可以构建发送）；false=已发过/并发对方先抢到。
 * 日期比较用 AT TIME ZONE 'Asia/Shanghai'——last_digest_at 是 timestamptz，
 * 转北京时间墙钟再取 date 才是用户的「今天」；date - date 得整数天，
 * 与 JS 侧 `calendarDaysBetween` 同语义（不是 now() - interval）。
 */
async function claimDigest(id: number, intervalDays: number): Promise<boolean> {
  const condition = and(
    eq(subscribers.id, id),
    eq(subscribers.active, true),
    or(
      isNull(subscribers.lastDigestAt),
      and(
        sql`(${subscribers.lastDigestAt} AT TIME ZONE 'Asia/Shanghai')::date < (now() AT TIME ZONE 'Asia/Shanghai')::date`,
        sql`((now() AT TIME ZONE 'Asia/Shanghai')::date - (${subscribers.lastDigestAt} AT TIME ZONE 'Asia/Shanghai')::date) >= ${intervalDays}`,
      ),
    ),
  ) as SQL;
  const rows = await db()
    .update(subscribers)
    .set({ lastDigestAt: sql`now()` })
    .where(condition)
    .returning({ id: subscribers.id });
  return rows.length > 0;
}

/**
 * 抢占成功后的失败回滚：把 last_digest_at 置回 NULL，让下一小时的整点
 * tick 重新满足抢占条件（重试）。回滚自身失败仅记日志——绝不向外抛。
 */
async function rollbackClaim(id: number): Promise<void> {
  try {
    await db()
      .update(subscribers)
      .set({ lastDigestAt: null })
      .where(eq(subscribers.id, id));
  } catch (err) {
    console.error(`rollback last_digest_at failed for subscriber ${id}:`, err);
  }
}

/**
 * 首日简报（加入应用时的礼包）发送成功后记为「今日已发」：
 * 让当天的整点 tick 因「北京日期已发」而跳过，避免同一天收到两份简报。
 *
 * 回填的是**北京当日 00:00** 而不是 now()。原因：pushDigests 的间隔门控同时要求
 * `last_digest_at <= now() - intervalDays 天`；若记成 now()（如 14:00），次日 09:00
 * 只过了 19 小时，永远不满足 24h，用户会被永久推到「每天 14:00」（且逐次漂移）。
 * 回填当日 00:00 等价于「今天这个名额已经用掉」，明天起恢复按 pushTime 正常推送
 * （对 intervalDays=N 同样成立：第 N 天的 pushTime 必已满 N×24h）。
 * 定时推送不走此函数（那边用条件 UPDATE 抢占，见 claimDigest）。
 */
export async function markDigestSent(wecomUserid: string): Promise<void> {
  try {
    await db()
      .update(subscribers)
      .set({
        lastDigestAt: sql`(date_trunc('day', now() AT TIME ZONE 'Asia/Shanghai') AT TIME ZONE 'Asia/Shanghai')`,
      })
      .where(eq(subscribers.wecomUserid, wecomUserid));
  } finally {
    // 更新即使抛错也可能已在服务端生效：失效缓存，别让旧窗口继续当权威。
    await invalidateDueState();
  }
}

/**
 * 向所有 active 订阅者推送每日简报（文本通道），按 Task 5 门控逐个放行：
 * 1. 北京时间分钟数 `nowMin >= pushMin`（pushTime 非法按 09:00）；
 * 2. 当日未发且已满 intervalDays 天（JS 预检，避免无谓写库）；
 * 3. 条件 UPDATE 抢占（并发权威；落败 → skipped，绝不重复发送）；
 * 4. 抢占成功后构建 → 发送 → 按消息展示顺序写 search_caches。
 * 逐个 try/catch：抢占后的任何失败（构建/发送）把 last_digest_at 回滚为 NULL
 * 并计入 failed，下一小时重试；单个订阅者失败不影响其余。
 * 返回 { sent, skipped, failed }。
 * 发送成功后写 search_caches（「收藏 N」引用刚收到的简报）；
 * 发送失败不写缓存——绝不让序号指向用户没收到的列表。
 */
/**
 * 漏跑自愈：调度器没触发时，用户任意一条消息都能补发今天的简报。
 *
 * 为什么需要：cron 依赖 GitHub Actions 排程，实测会整段漏跑；而用户设置的
 * 推送时间一旦晚于最后一次成功触发，当天就永远收不到。这里在入站消息上做
 * 一次「今天该发但没发」的检查，命中就走与定时推送完全相同的发送链路
 * （claim / news / search_caches / lastSentAt 都在 pushDigests 里）。
 *
 * 没到点、当天已发、已暂停、间隔未到 → 直接返回，单次成本只有一条 select。
 */
export async function catchUpDigestIfDue(
  wecomUserid: string,
  now: Date = new Date(),
): Promise<boolean> {
  const row = (
    await db()
      .select()
      .from(subscribers)
      .where(eq(subscribers.wecomUserid, wecomUserid))
      .limit(1)
  )[0];
  if (!row?.active) return false;

  const prefs = normalizePreferences(row.preferences);
  if (shanghaiMinutes(now) < pushTimeMinutes(prefs.pushTime)) return false;
  if (
    !eligibleForPush(
      row.lastDigestAt ? new Date(row.lastDigestAt) : null,
      prefs.intervalDays,
      shanghaiToday(now),
    )
  ) {
    return false;
  }

  const result = await pushDigests(now, {
    onlyUserId: wecomUserid,
    budgetMs: 60_000,
  });
  return result.sent > 0;
}

/**
 * 「更多」：从当日候选池里接着取下一批（最多 8 条）。
 *
 * 与主推送共用全部筛选：口味排序、增长门槛、收藏过滤、7 天历史去重，
 * 再排除今天已经额外发过的（当日游标）。返回剩余候选数，用于提示「还有 N 个」。
 */
export interface ExtraDigestResult {
  articles: NewsArticle[];
  entries: { fullName: string }[];
  remaining: number;
}

export async function buildExtraDigest(
  wecomUserid: string,
  options: { limit?: number; now?: Date } = {},
): Promise<ExtraDigestResult | null> {
  const now = options.now ?? new Date();
  const limit = Math.min(
    Math.max(1, Math.floor(options.limit ?? NEWS_MAX_ARTICLES)),
    NEWS_MAX_ARTICLES,
  );
  const sub = (
    await db()
      .select()
      .from(subscribers)
      .where(eq(subscribers.wecomUserid, wecomUserid))
      .limit(1)
  )[0];
  if (!sub || !sub.active) return null;

  const snapshot = await getDailySnapshot(now);
  if (!snapshot) return null;

  const [signals, history, batch] = await Promise.all([
    loadUserSignalsStrict(wecomUserid, now),
    readPushHistory(wecomUserid, now),
    readBatch(wecomUserid, now),
  ]);
  const shown = new Set(batch.shown.map(normalizeRepoName));
  const pool = rankByTaste(
    applyHardFilters(snapshot.items, { signals, history, now }),
    signals,
  )
    .filter((item) => passesGrowth(item))
    .filter((item) => !shown.has(normalizeRepoName(item.fullName)));

  const picked = pool.slice(0, limit);
  if (picked.length === 0) {
    return { articles: [], entries: [], remaining: 0 };
  }

  const byName = new Map(snapshot.items.map((item) => [item.fullName, item]));
  const articles = buildNewsArticles(
    picked.map((item) => ({
      fullName: item.fullName,
      stars: item.stars,
      starsDelta: item.starsDelta,
      isNew: item.isNew,
      language: item.language,
      summary: item.summary,
      short: item.short,
      cardDescription: item.cardDescription,
    })),
    { htmlUrlOf: (entry) => byName.get(entry.fullName)?.htmlUrl },
  );

  return {
    articles,
    entries: picked.map((item) => ({ fullName: item.fullName })),
    remaining: pool.length - picked.length,
  };
}

export async function pushDigests(
  now: Date = new Date(),
  options: PushDigestsOptions = {},
): Promise<PushDigestsResult> {
  const budgetMs = options.budgetMs ?? PUSH_BUDGET_MS;
  const clock = options.clock ?? Date.now;
  const startedAt = clock();
  const rows = (await db()
    .select()
    .from(subscribers)
    .where(eq(subscribers.active, true))).filter(
    (row) =>
      options.onlyUserId === undefined ||
      row.wecomUserid === options.onlyUserId,
  );

  // 当日快照只构建/读取一次，两个渠道共用；失败返回 null → 逐订阅者回退。
  const snapshot =
    options.snapshot !== undefined ? options.snapshot : await getDailySnapshot(now);

  const nowMinutes = shanghaiMinutes(now);
  const today = shanghaiToday(now);

  let sent = 0;
  let skipped = 0;
  let failed = 0;
  let processed = 0;
  for (const sub of rows) {
    // 时间预算：超时后既不再抢占也不再发送，剩下的留给下一个整点。
    // 不做这一步的话，函数会在 maxDuration 处被直接杀掉——已抢占但未发送的
    // 订阅者要等回滚，而排在后面的人整轮都没被看到。
    if (clock() - startedAt > budgetMs) {
      const remaining = rows.length - processed;
      skipped += remaining;
      console.warn(
        `[digest] time budget exceeded (${budgetMs}ms), ${remaining} 位订阅者留到下一个整点`,
      );
      break;
    }
    processed += 1;
    // claimed 只在抢占确认成功后为 true：外层 catch 据此决定是否回滚
    // （抢占语句自身抛错 = 未生效，无需回滚）。
    let claimed = false;
    try {
      const { pushTime, intervalDays, opportunityCount } = normalizePreferences(sub.preferences);
      if (!options.ignorePushTime && nowMinutes < pushTimeMinutes(pushTime)) {
        skipped += 1;
        continue;
      }
      if (!eligibleForPush(sub.lastDigestAt ?? null, intervalDays, today)) {
        skipped += 1;
        continue;
      }
      claimed = await claimDigest(sub.id, intervalDays);
      if (!claimed) {
        skipped += 1;
        continue;
      }
      // 只给真正要发的这次调用建 trace：没到点/间隔未到/抢锁失败的订阅者
      // 每个整点都会跑一遍，全记下来只会把真正有用的记录淹掉。
      await withTrace({ kind: 'push', userid: sub.wecomUserid }, async () => {
      note('digest-source', snapshot ? 'snapshot' : 'rebuild');
      // 严格版：画像读不到就抛，外层 catch 记 failed + 回滚 claim，下个整点重试。
      // 绝不发一份「不知道自己收藏了什么」的简报——那正是用户投诉的那个 bug。
      let signals: UserSignals;
      try {
        signals = await loadUserSignalsStrict(sub.wecomUserid, now);
      } catch (err) {
        note('signals-failed', err instanceof Error ? err.message : String(err));
        throw err;
      }
      // 网页端 star：本地 favorites 没有行，但用户确实收藏过。
      // 只并入「不推」集合，不参与语言加权（否则同一批收藏会被算两遍）。
      const webStars = await loadStarredNames(
        sub.wecomUserid,
        sub.githubTokenEnc ?? null,
        sub.githubLogin ?? null,
        now,
      );
      if (webStars !== null) {
        for (const name of webStars.names) signals.starred.add(name);
        note(
          'github-stars',
          `${webStars.cached ? '缓存' : '拉取'} ${webStars.names.length}`,
        );
      }
      const history = await readPushHistory(sub.wecomUserid, now);
      note(
        'signals',
        `收藏 ${signals.starred.size} / 屏蔽 ${
          signals.suppressed.size > 0 ? [...signals.suppressed].join(',') : '无'
        }`,
      );

      // 同一个谓词，两条路径共用：要么作用在预筛过的 pool 上，要么交给
      // buildDigestWithEntries 逐条判定（退化路径自己查库，拿不到 pool）。
      const accept = (item: {
        fullName: string;
        language: string | null;
        starsDelta: number;
        isNew: boolean;
      }): boolean => {
        const language = (item.language ?? '').trim().toLowerCase();
        return (
          passesGrowth(item) &&
          !signals.starred.has(normalizeRepoName(item.fullName)) &&
          (language === '' || !signals.suppressed.has(language)) &&
          !pushedRecently(history, item.fullName, now)
        );
      };

      // news 是企微的主格式；纯文本只在「拿不到站点域名」或「news 发送失败」时兜底。
      let content: string | null = null;
      let articles: NewsArticle[] | null = null;
      let entries: { fullName: string }[];
      let newsSource: { snapshot: DigestSnapshot; pool: DigestSnapshotItem[] } | null = null;
      let hasPersonalized = false; // news 回退纯文本时，标题要和分流口径一致

      if (snapshot) {
        const pool = rankByTaste(
          applyHardFilters(snapshot.items, { signals, history, now }),
          signals,
        );
        // 拆成两条：看板可以分别聚合「候选量」与「去重后剩余」，不用解析文案。
        note('dedup-before', String(snapshot.items.length));
        note('dedup-after', String(pool.length));
        newsSource = { snapshot, pool };

        // 个性化分流：有行为的用户先生成机会（3 条，缓存/归档一天一次），
        // 无行为的用户 buildAssociations 自然返回空 → 全热榜，无需额外判断。
        type Personalized = NonNullable<Parameters<typeof buildDigestNewsFromSnapshot>[2]>['personalized'];
        let personalized: Personalized;
        const digestBase = productionBaseUrl();
        if (digestBase !== null && sub.wecomUserid !== undefined && sub.wecomUserid !== '') {
          try {
            // 用户把机会条数设为 0 时不再生成联想，省一次模型调用；
            // 面板入口仍然保留（personalized 对象照常构建）。
            // 有缓存时不管 limit 都能拿到预热好的 3 条；缓存缺失（新订阅 / 预热失败 /
            // 上一轮超预算）时也必须按上限生成再截断——否则今天只缓存 1 条，用户把
            // 机会条数从 1 调到 3 也永远命中不到更多，只能等明天。
            const opportunities =
              opportunityCount > 0
                ? (
                    await buildAssociations(sub.wecomUserid, {
                      limit: MAX_OPPORTUNITY_COUNT,
                      now,
                    })
                  ).slice(0, opportunityCount)
                : [];
            const cards = await withAssociationSummaries(opportunities);
            const version = await getPanelVersion(sub.wecomUserid);
            const panelToken = signPanelToken(sub.wecomUserid, version, now);
            personalized = {
              opportunities: cards.map((o) => ({
                fullName: o.fullName,
                description: o.description,
                stars: o.stars,
                htmlUrl: o.htmlUrl,
                summary: o.summary,
                matchedTheme: o.matchedTheme,
                language: o.language,
                topics: o.topics,
              })),
              panelUrl: `${digestBase}/api/panel?view=mobile&t=${encodeURIComponent(panelToken)}`,
            };
            hasPersonalized = opportunities.length > 0;
            note('personalized', `opportunities ${opportunities.length}`);
          } catch (err) {
            console.warn('[digest] personalized build failed:', err instanceof Error ? err.message : err);
          }
        }
        const news = await buildDigestNewsFromSnapshot(
          sub,
          { ...snapshot, items: pool },
          { accept, personalized },
        );
        articles = news.articles;
        entries = news.entries;
      } else {
        const built = await buildDigestWithEntries(sub, now, accept);
        content = built.content;
        entries = built.entries;
      }

      if (entries.length === 0) {
        note('digest-empty', '没有通过硬过滤 + 增长门槛的条目');
        // 静默分支不写 search_caches（「收藏 N」仍指向上一份真实列表），
        // 也不回滚 claim（当天不再每小时重试）。
        const lastSentAt = history?.lastSentAt ?? null;
        const quietDays =
          lastSentAt === null ? null : (now.getTime() - Date.parse(lastSentAt)) / DAY_MS;
        if (
          quietDays !== null &&
          Number.isFinite(quietDays) &&
          quietDays >= QUIET_NOTE_AFTER_DAYS
        ) {
          const { languages } = normalizePreferences(sub.preferences);
          await sendWeComText(
            sub.wecomUserid,
            quietNote(languages, [...signals.suppressed]),
          );
          note('quiet', `距上次 ${Math.floor(quietDays)} 天，补一句`);
          sent += 1;
          await recordPush(sub.wecomUserid, [], now);
        } else {
          note('quiet', '静默（近期已发过或从未发过）');
          skipped += 1;
        }
        return;
      }

      // 微信只发每日简报一条；「今日观察」不再单独推送，
      // 只生成并写入 archive，供面板历史回看。

      if (articles !== null && newsSource !== null) {
        note('format', `news ${articles.length} 篇`);
        try {
          await sendWeComNews(sub.wecomUserid, articles);
          note('send', `news ok ${articles.length} 篇`);
        } catch (err) {
          // news 被拒（参数/errcode）或网络失败：同一条消息退回纯文本。
          // 此时 news 一条都没送达，不会造成重复推送。
          note('news-fallback', err instanceof Error ? err.message : String(err));
          const fallback = await buildDigestFromSnapshot(
            sub,
            { ...newsSource.snapshot, items: newsSource.pool },
            accept,
            hasPersonalized,
          );
          if (fallback.entries.length === 0) throw err;
          content = fallback.content;
          entries = fallback.entries;
          await sendWeComText(sub.wecomUserid, content);
          note('send', `text ok ${Buffer.byteLength(content, 'utf8')} 字节（news 回退）`);
        }
      } else {
        note('format', 'text');
        if (content === null) throw new Error('digest content missing');
        await sendWeComText(sub.wecomUserid, content);
        note('send', `ok ${Buffer.byteLength(content, 'utf8')} 字节`);
      }
      // 每周提示一次「可以回『更多』」：news 卡片没有位置放这句话，
      // 不提示的话大部分用户永远不知道还有后续批次。
      if (articles !== null && newsSource !== null) {
        const extra =
          newsSource.pool.filter((item) => passesGrowth(item)).length -
          entries.length;
        if (extra > 0 && (await takeMoreHint(sub.wecomUserid, now))) {
          await sendWeComText(
            sub.wecomUserid,
            `还想看更多？回「更多」接着看（每天最多 3 批，今天还有 ${extra} 个候选）。`,
          );
          note('more-hint', `${extra} 个候选`);
        }
      }
      sent += 1;
      await recordPush(
        sub.wecomUserid,
        entries.map((entry) => entry.fullName),
        now,
      );
      // 面板「往期简报」的存根：按人按天留一份，TTL 30 天。
      // 不 await 会丢（函数可能立刻结束），但它只是记录，失败也不能影响发送计数。
      await recordSentDigest(sub.wecomUserid, entries, now);
      try {
        await saveRecentResults(sub.wecomUserid, entries);
      } catch (err) {
        // 写缓存失败 → 失效旧缓存，让「收藏 N」落回无缓存三态文案；
        // 失效本身失败仅记日志（DB 全挂时不能外抛、不能翻转发送计数）。
        // 注意：消息已发出，不触发 last_digest_at 回滚。
        console.error(`saveRecentResults failed for ${sub.wecomUserid}:`, err);
        try {
          await invalidateRecentResults(sub.wecomUserid);
        } catch (invalidateErr) {
          console.error(
            `invalidateRecentResults failed for ${sub.wecomUserid}:`,
            invalidateErr,
          );
        }
      }
      });
    } catch (err) {
      failed += 1;
      console.error(`pushDigests failed for ${sub.wecomUserid}:`, err);
      traceError(err);
      if (claimed) {
        await rollbackClaim(sub.id);
      }
    }
  }
  if (sent > 0) {
    // 至少有一个人发送成功（last_digest_at 已更新）：让 due 窗口立即反映。
    await invalidateDueState();
  }
  return { sent, skipped, failed };
}
