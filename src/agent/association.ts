import { z } from 'zod';
import { ilike, or } from 'drizzle-orm';
import { db } from '../db/client.js';
import { repos } from '../db/schema.js';
import { generateObjectSafe, type LlmChoice } from './llm.js';
import { loadAttention, type AttentionEntry } from './attention.js';
import {
  readAssociationCache,
  writeAssociationCache,
  type CachedCandidate,
} from './association-cache.js';
import {
  readAssociationArchives,
  writeAssociationArchive,
  ASSOCIATION_ARCHIVE_DAYS,
  type AssociationArchive,
} from './association-archive.js';
import { shanghaiToday } from './time.js';
import { loadCooccurringRepos } from './cooccurrence.js';
import { readProfile, renderProfileForPrompt } from './profile.js';
import { readSubscription } from './subscription-store.js';
import { normalizePreferences } from './preferences.js';
import { loadUserSignals, tasteWeightFor, type UserSignals } from './taste.js';
import { loadRepoSummaries, looksChinese } from './repo-summary.js';
import { associationRuleReason, splitAssociationCard } from '../shared/association-card.js';

/**
 * 联想引擎：基于用户 attention 找「相关且未知」的仓库（领域邻接探索）。
 *
 * 核心规则（用户 2026-12-02 最终澄清）：
 * - 目标是领域邻接——同解法、不同解法都可以，只要相关且对他有新信息；
 *   不再把「必须构成不同解法」当硬约束。
 * - 已收藏/已点击/已曝光的必须排除——精准推荐最容易推"你正好已有的东西"。
 * - 大路货降权：越常见的仓库越没信息量（用户早就知道了）。
 *
 * 三层省钱架构：
 * 1. 缓存层：按「用户 × 北京日」一天一次，重复提问零成本；
 * 2. 规则层（零成本、可测）：attention 主题 → 候选匹配 → 排除 seen → 排序；
 *    分数明显领先时直接出结果，不发 LLM 请求；
 * 3. LLM 层可选：只对规则层 Top-20（描述截 60 字）做语义挑选 + 一句理由，
 *    模型不可用/超时 → 回退规则结果，功能不崩。
 */

export interface AssociationCandidate {
  fullName: string;
  description: string | null;
  stars: number;
  htmlUrl: string;
  /** 命中的主题（来自 attention 画像的 repo token）。 */
  matchedTheme: string;
  /** 排序分：主题匹配 × 新鲜度，star 只做轻微加权（避免总推大路货）。 */
  score: number;
  /** 语言与主题：随归档落库，供 H5 口味反馈使用。 */
  language: string | null;
  topics: string[];
  /**
   * 仓库中文简介（只包含真正译成中文的结果）。
   *
   * 面板与企微卡片优先显示它；英文原文只用于匹配与降级。
   */
  summaryZh?: string;
}

/**
 * 停用词：这些词在仓库名/描述里到处都是，匹配到等于没匹配。
 * 2026-12-02 实测教训：不过滤时 "github" 命中一切，推出 Vue/HelloGitHub 大路货——
 * 正是用户说的「机会推的东西我不点」。联想靠的是有意义的主题，不是字面重叠。
 */
const STOP_TOKENS = new Set([
  'github', 'repo', 'owner', 'project', 'projects', 'awesome', 'free',
  'tool', 'tools', 'code', 'daily', 'notes', 'review', 'master', 'main',
  'v1', 'v2', 'api', 'app', 'web', 'data', 'user', 'users', 'test',
]);

/**
 * 给 LLM 的候选数与描述长度。原版 120 个 × 140 字 ≈ 1.5 万输入 token，
 * 其中绝大多数是低分项——规则层已排好序，模型只看头部即可。
 * 20 × 60 字 ≈ 1200 字（约 300–600 token），成本砍掉九成以上。
 */
const LLM_POOL_SIZE = 20;
const LLM_DESC_CHARS = 60;

/** 从 attention 里提取主题词：repo 名 + 权重，权重高的主题优先。 */
export function extractThemes(
  attention: Map<string, AttentionEntry>,
  limit = 12,
): Array<{ token: string; weight: number }> {
  const tokens = new Map<string, number>();
  for (const entry of attention.values()) {
    const name = entry.repo.split('/')[1] ?? '';
    for (const part of name.split(/[-._]/)) {
      if (part.length < 3 || STOP_TOKENS.has(part.toLowerCase())) continue;
      tokens.set(part, (tokens.get(part) ?? 0) + entry.weight);
    }
  }
  return [...tokens]
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit)
    .map(([token, weight]) => ({ token, weight }));
}

/** 候选是否与关注领域相关的启发式：描述里出现主题词，但仓库本身不在 seen 里。 */
function matchesTheme(
  description: string | null,
  fullName: string,
  themes: Array<{ token: string; weight: number }>,
): { token: string; weight: number } | null {
  const hay = `${fullName} ${description ?? ''}`.toLowerCase();
  for (const theme of themes) {
    if (hay.includes(theme.token.toLowerCase())) return theme;
  }
  return null;
}

/**
 * 把主题匹配下推到 SQL：只回传可能命中的行。
 *
 * 语义与 matchesTheme 等价（fullName / description 的大小写不敏感子串），
 * 但不再把整张 repos 表经 Neon HTTP 拉回函数——「换一批」慢在传输，
 * 不在数据库扫描。LIKE 的通配符必须转义，否则主题里的 % / _ 会变成通配。
 */
function themeFilter(themes: Array<{ token: string }>) {
  const pattern = (token: string): string =>
    `%${token.replace(/[\\%_]/g, (m) => `\\${m}`)}%`;
  const conditions = themes.flatMap(({ token }) => [
    ilike(repos.fullName, pattern(token)),
    ilike(repos.description, pattern(token)),
  ]);
  return conditions.length > 0 ? or(...conditions) : undefined;
}

/**
 * 生成联想候选：从 repos 表取近期高星仓库，按 attention 主题匹配、排除已看过。
 * 不调模型、不联网——纯 SQL + 内存匹配。
 */
/**
 * 规则层是否已经「明显领先」到不必调 LLM。
 *
 * 判据：第一名分数 ≥ 第 (limit+1) 名的 1.5 倍，或候选总数 ≤ limit（没得挑）。
 * 这时候语义重排改变不了结果，只是白烧一次调用——直接返回规则结果。
 */
export function shouldSkipLlm(
  ranked: AssociationCandidate[],
  limit: number,
): boolean {
  if (ranked.length <= limit) return true;
  const top = ranked[0]?.score ?? 0;
  const cutoff = ranked[limit]?.score ?? 0;
  return top >= cutoff * 1.5;
}

/** 规则层直出时给一张卡片配一句模板理由（不调模型）。 */
function withRuleReason(candidate: AssociationCandidate): AssociationCandidate {
  return {
    ...candidate,
    description: `${associationRuleReason(candidate)}｜${candidate.description ?? ''}`,
  };
}

/**
 * 口味画像对单个候选的加减分。
 *
 * 复用简报的 tasteWeight（语言全额 + 话题夹在 ±2），再整体夹到 ±3：
 * 主题匹配仍然是「相关性」本身，口味只负责把同一片领域里的候选前后挪，
 * 不能让十次反馈把整个池子翻过来。语言被压到屏蔽线时不是降分，是直接丢。
 */
export function associationTasteBoost(
  language: string | null,
  topics: string[],
  signals: UserSignals,
): number {
  return Math.max(-3, Math.min(3, tasteWeightFor(language, topics, signals)));
}

/** 告诉重排模型「用户明确说过少看什么」；没有负信号就不占 prompt 一行。 */
export function tastePromptNote(signals: UserSignals): string {
  const languages = [...signals.suppressed].slice(0, 3);
  const topics = [...signals.topicBoost.entries()]
    .filter(([, weight]) => weight <= -1)
    .sort((a, b) => a[1] - b[1])
    .slice(0, 3)
    .map(([topic]) => topic);
  const terms = [...new Set([...languages, ...topics])];
  return terms.length === 0 ? '' : `用户最近明确表示少看：${terms.join('、')}。不要挑这些方向。`;
}

/**
 * 给最终候选补一条中文简介。
 *
 * 只翻最终要展示的 2–3 个（不是整个候选池）：一次批量调用、全局 180 天缓存，
 * 面板与企微卡片都能直接复用。翻译失败不影响联想本身——卡片退回原描述，
 * 绝不能因为「缺一句中文」把「机会」整条打挂。
 *
 * `choice` 决定能不能调模型：面板「换一批」传 `{kind:'none'}`，只读缓存，
 * 否则新仓库几乎必然未命中，一次摘要模型往返就是 1.5–4 秒。
 */
async function attachSummaryZh(
  items: AssociationCandidate[],
  choice: LlmChoice = { kind: 'operator' },
): Promise<AssociationCandidate[]> {
  if (items.length === 0) return items;
  try {
    const summaries = await loadRepoSummaries(
      items.map((item) => ({
        fullName: item.fullName,
        // 描述可能带「推荐理由｜」前缀；翻译只针对仓库描述本身。
        description: splitAssociationCard(item.description).cardDescription ?? item.description,
        topics: item.topics,
      })),
      choice,
    );
    return items.map((item) => {
      const zh = summaries.get(item.fullName)?.trim() ?? '';
      return zh !== '' && looksChinese(zh) ? { ...item, summaryZh: zh } : item;
    });
  } catch (err) {
    console.warn(
      '[association] summary zh failed:',
      err instanceof Error ? err.message : err,
    );
    return items;
  }
}

export async function buildAssociations(
  userid: string,
  options: {
    limit?: number;
    now?: Date;
    extraThemes?: string[];
    exclude?: string[];
    /** 「换一批」用：只走规则层，不调语义重排——面板按钮不能等一次模型往返。 */
    skipLlm?: boolean;
    /** 调用方已经读过归档（H5 换一批）：传进来省一次归档 LIKE 查询。 */
    priorArchives?: AssociationArchive[];
    /** 调用方已经读过今天的归档候选：传进来省 writeAssociationArchive 的一次 readDay。 */
    todayArchive?: CachedCandidate[];
  } = {},
): Promise<AssociationCandidate[]> {
  const limit = options.limit ?? 3;
  const now = options.now ?? new Date();
  const extraThemes = options.extraThemes ?? [];
  // 「换一批」用：把已经展示过/领过的排除掉。给了这个就**不吃缓存**——
  // 缓存里就是用户已经看到的那一批，吃缓存等于原地不动。
  const exclude = new Set(
    (options.exclude ?? []).map((v) => v.trim().toLowerCase()).filter((v) => v !== ''),
  );

  // 缓存命中：一天内的重复提问直接走库，零 LLM 调用。
  // 但用户刚显式回答了关注方向时不能吃缓存——否则回答被旧结果吞掉。
  if (extraThemes.length === 0 && exclude.size === 0) {
    const cached = await readAssociationCache(userid, now);
    if (cached !== null) {
      // 旧缓存没 language/topics（扩展字段前写的）——补默认值，保证下游类型安全
      return cached.slice(0, limit).map((c) => ({
        ...c,
        language: c.language ?? null,
        topics: c.topics ?? [],
        summaryZh: c.summaryZh,
      }));
    }
  }

  // attention 与订阅偏好互不依赖，并起来省一个 RTT；读失败都当没有。
  const [attention, subscription] = await Promise.all([
    loadAttention(userid, now),
    extraThemes.length === 0 ? readSubscription(userid).catch(() => null) : Promise.resolve(null),
  ]);
  // 用户主动保存的方向（首屏「选 1–3 个」/ 设置页）：新用户还没有任何点击收藏时，
  // 这是唯一的主题来源——否则「明天的机会按这个找」就是一句空话。
  // 显式追问（extraThemes，微信里现答的方向）是当次探索，优先且互不混用。
  const savedTopics =
    extraThemes.length > 0 ? [] : normalizePreferences(subscription?.preferences ?? {}).topics;
  const cleanThemes = (tokens: string[]): Array<{ token: string; weight: number }> =>
    tokens
      .filter((t) => t.length >= 3 && !STOP_TOKENS.has(t.toLowerCase()))
      .map((token) => ({ token, weight: 2 }));
  const themes = [
    ...extractThemes(attention),
    ...cleanThemes(savedTopics),
    ...cleanThemes(extraThemes),
  ];
  if (themes.length === 0) return [];

  // 候选池：主题匹配下推到 SQL（fullName/description 的 ILIKE），只回传可能命中的行。
  // 不按 star 预截断——79k★ 的 codegraph 这种「正好合适」的中长尾必须进池。
  // 口味画像与池子并行读；画像读不到只影响排序，不影响功能。
  // 同时读最近 14 天归档：已经展示过的仓库不能明天再当「新机会」推一遍；
  // 调用方已经读过时直接复用（H5 换一批），省一次 LIKE 查询。
  const [pool, signals, priorArchives] = await Promise.all([
    db()
      .select({
        fullName: repos.fullName,
        description: repos.description,
        stars: repos.stars,
        htmlUrl: repos.htmlUrl,
        language: repos.language,
        topics: repos.topics,
      })
      .from(repos)
      .where(themeFilter(themes)),
    loadUserSignals(userid, now),
    options.priorArchives !== undefined
      ? Promise.resolve(options.priorArchives)
      : extraThemes.length === 0
        ? readAssociationArchives(userid, ASSOCIATION_ARCHIVE_DAYS, now)
        : Promise.resolve([]),
  ]);
  const today = shanghaiToday(now);
  const shownBefore = new Set<string>();
  for (const archive of priorArchives) {
    // 今天的归档就是当前这一批/今天已展示的批次，交给当天缓存与 exclude 处理。
    if (archive.date === today) continue;
    for (const candidate of archive.candidates) {
      shownBefore.add(candidate.fullName.toLowerCase());
    }
  }

  const candidates: AssociationCandidate[] = [];
  for (const row of pool) {
    const key = row.fullName.toLowerCase();
    if (attention.has(key) || exclude.has(key) || shownBefore.has(key)) continue; // 曝光去重 + 换一批 / 跨天排除
    const theme = matchesTheme(row.description, row.fullName, themes);
    if (theme === null) continue;
    // 「不感兴趣」压到屏蔽线的语言直接丢：这不是降权，是用户说过不想看。
    const language = row.language?.trim().toLowerCase() ?? '';
    if (language !== '' && signals.suppressed.has(language)) continue;
    // 大路货惩罚：>200k★ 降权（用户明确说 330k 的 superpowers 他早装过、不会点）。
    // 但完全不加权也不行——极冷门的仓库没有验证价值。用一个温和的钟形曲线。
    const stars = Math.max(1, row.stars);
    const starFactor = stars > 200_000 ? 0.7 : stars < 1_000 ? 0.85 : 1;
    candidates.push({
      fullName: row.fullName,
      description: row.description,
      stars: row.stars,
      htmlUrl: row.htmlUrl,
      matchedTheme: theme.token,
      score:
        theme.weight * starFactor +
        associationTasteBoost(row.language ?? null, row.topics ?? [], signals),
      language: row.language ?? null,
      topics: row.topics ?? [],
    });
  }

  // ② 历史共现：用 trending_entries 的同日同榜关系扩展候选池。
  // 零 API 成本；拿到的仓库即使字面撞不上主题，也可能是「同一批人关注」的邻接项目。
  // 得分压在主题命中之下（0.6 vs 主题权重 ≥1），避免共现噪音盖过精准匹配。
  const seenNames = new Set(candidates.map((c) => c.fullName.toLowerCase()));
  const seeds = [...attention.values()].map((e) => e.repo);
  const cooccurring = await loadCooccurringRepos(seeds, now);
  for (const co of cooccurring) {
    const key = co.fullName.toLowerCase();
    if (attention.has(key) || seenNames.has(key) || exclude.has(key) || shownBefore.has(key)) continue; // 曝光去重 + 不与字面候选重复 / 跨天排除
    candidates.push({
      fullName: co.fullName,
      description: co.description,
      stars: co.stars,
      htmlUrl: co.htmlUrl,
      matchedTheme: '共现',
      score: 0.6,
      // 共现候选来自另一条查询，没带 language/topics；反馈时后端会回查 repos 兜底
      language: null,
      topics: [],
    });
    seenNames.add(key);
  }

  const ranked = candidates.sort((a, b) => b.score - a.score);
  if (ranked.length === 0) return [];

  // 换一批是「马上要看到结果」的交互：摘要只读 180 天缓存，未命中走规则兜底，
  // 绝不在这里等一次模型往返（1.5–4 秒）；每日推送仍走运营方模型。
  const summaryChoice: LlmChoice =
    options.skipLlm === true ? { kind: 'none' } : { kind: 'operator' };

  // 同一份结果写两处：短期缓存（省钱）+ 长期归档（H5 时间流回看）。
  // 显式主题（主动引导的回答）是当次探索，不入档——否则会污染历史。
  const persist = async (result: AssociationCandidate[]): Promise<void> => {
    const cached: CachedCandidate[] = result.map((c) => ({
      fullName: c.fullName,
      description: c.description,
      stars: c.stars,
      htmlUrl: c.htmlUrl,
      matchedTheme: c.matchedTheme,
      score: c.score,
      language: c.language,
      topics: c.topics,
      summaryZh: c.summaryZh,
    }));
    // 换一批不写短期缓存：把「排除后的这一批」写进当天缓存，
    // 会让微信里再发「机会」时只拿到剩下的碎渣。归档照写——那正是要累积的。
    if (extraThemes.length === 0 && exclude.size === 0) await writeAssociationCache(userid, cached, now);
    if (extraThemes.length === 0) {
      await writeAssociationArchive(userid, cached, now, options.todayArchive);
    }
  };

  // 省钱第一层：规则层已明显领先（或候选不够挑）→ 直接出，不发 LLM 请求。
  // skipLlm 是面板「换一批」的快速通道：只排规则，宁可少一点语义润色也不让用户等。
  if (options.skipLlm === true || shouldSkipLlm(ranked, limit)) {
    const result = await attachSummaryZh(
      ranked.slice(0, limit).map(withRuleReason),
      summaryChoice,
    );
    await persist(result);
    return result;
  }

  // 省钱第二层：prompt 只给规则层Top-N（描述截短），不再塞 120 个候选。
  // 规则层已按主题权重排好序，模型只需在这个短名单里挑，输入 token 砍九成。
  const seenRepos = [...attention.values()]
    .sort((a, b) => b.weight - a.weight)
    .slice(0, 25)
    .map((e) => e.repo);
  // 用户自己写的背景（「我在做前端」「在准备后端面试」）：只喂给理由的措辞，
  // 不参与挑选。读失败当没有——它不该让推荐整条挂掉。
  const facts = renderProfileForPrompt(await readProfile(userid).catch(() => null));
  const semanticPool = ranked.slice(0, LLM_POOL_SIZE);
  const llmPicks = await rerankBySemantics(
    semanticPool,
    seenRepos,
    limit,
    facts,
    tastePromptNote(signals),
  );
  // 模型常「宁缺毋滥」只挑 1–2 个。名额空着会让「今天 N 个机会」和卡片数对不上，
  // 第三张也会失去固定位。规则层按分数补齐，理由走模板；模型失败（null）
  // 时整批退规则层，保持原降级行为。
  let picked: AssociationCandidate[];
  if (llmPicks === null) {
    picked = ranked.slice(0, limit).map(withRuleReason);
  } else {
    const chosen = llmPicks.slice(0, limit);
    const pickedKeys = new Set(chosen.map((c) => c.fullName.toLowerCase()));
    const fillers = ranked
      .filter((c) => !pickedKeys.has(c.fullName.toLowerCase()))
      .slice(0, Math.max(0, limit - chosen.length))
      .map(withRuleReason);
    picked = [...chosen, ...fillers];
  }
  const result = await attachSummaryZh(picked, summaryChoice);
  await persist(result);
  return result;
}

const associationSchema = z.object({
  picks: z.array(
    z.object({
      repo: z.string().describe('候选列表里的完整 owner/repo，必须原样来自候选'),
      reason: z
        .string()
        .describe(
          '一句话：它和用户的关注领域相关在哪里、新在哪里；必须带具体证据（语言/话题/解决的问题），不要只写「与你的关注 X 相关」',
        ),
    }),
  ),
});

/**
 * 拼重排提示词。抽成纯函数是为了能被测到——
 * 这段文字是「推荐质量」本身，改一个字都可能让模型跑偏，值得单独锁住。
 */
export function buildRerankPrompt(
  candidates: AssociationCandidate[],
  seenRepos: string[],
  limit: number,
  facts = '',
  tasteNote = '',
): string {
  const candidateList = candidates
    .slice(0, LLM_POOL_SIZE)
    .map((c) => `- ${c.fullName}: ${(c.description ?? '(无描述)').slice(0, LLM_DESC_CHARS)}`)
    .join('\n');
  return [
    '你在帮一位开发者发现「与他关注领域相关、且他还不知道」的仓库。',
    '他收藏/点击过的仓库（代表他的关注方向，不要重复推这些）：',
    seenRepos.map((r) => `- ${r}`).join('\n'),
    '',
    // few-shot：2026-12-01 用户亲自验证过的三个判断，两个正例一个反例。
    // 放这里是为了让模型知道「相关」的具体尺度，而不只是抽象规则。
    '这位用户验证过的判断标准（照着这个尺度挑）：',
    '- 反例：superpowers（330k★）——他早就装过，再推就是噪音；',
    '- 正例：OpenViking——和他关注的方向相同，但整合路径不同，愿意点开；',
    '- 正例：codegraph（79k★）——不在热榜前列，但正好解决他的问题，最想点。',
    '可见：他在意的是「同一片领域里还有哪些路」，不是更热门或更相似的项目。',
    '',
    // 背景记忆：只借它的「角度」，不借它的「判断」。
    // 记忆写的是「我是谁」，不是「我要什么」——拿它改排序会把推荐带偏，
    // 而拿它改理由，用户才会觉得「这句是跟我说的」。
    ...(facts === ''
      ? []
      : [
          facts,
          '上面这些背景只用来决定 reason 从什么角度说（例如他做前端，就多说「这个能接到你现在的项目里」）；',
          '它不能改变你挑哪几个仓库——挑谁仍然只看领域相关性与「他是否已经知道」。',
          '',
        ]),
    // 用户亲口说的「少看」比模型推断的「相关」优先；没有负信号就不占一行。
    ...(tasteNote === '' ? [] : [tasteNote, '']),
    '候选仓库：',
    candidateList,
    '',
    '严格按以下规则挑选：',
    '1. 先从他的收藏里归纳出他真正在意的方向（例如 agent skills、长期记忆、代码理解）；',
    '2. 再挑与这些方向相关的仓库——同一解法、不同解法都可以，只要领域相关且对他有新信息；',
    '3. 不要选他已有的、更大更热门的、或者人尽皆知的大路货（他明确说过 330k 那种不会点）；',
    `4. 最多挑 ${limit} 个，宁缺毋滥；`,
    '5. repo 必须原样来自候选列表，reason 用一句中文说清「为什么和他相关、新在哪里」；',
    '   不要只写「与你的关注 X 相关」，要带上候选自己的证据（语言、话题、它解决什么问题）。',
  ].join('\n');
}

/** 让模型从短名单里挑「相关且未知」的，并给理由。失败返回 null（降级）。 */
async function rerankBySemantics(
  candidates: AssociationCandidate[],
  seenRepos: string[],
  limit: number,
  facts = '',
  tasteNote = '',
): Promise<AssociationCandidate[] | null> {
  const out = await generateObjectSafe(
    associationSchema,
    buildRerankPrompt(candidates, seenRepos, limit, facts, tasteNote),
  );
  if (out === null || !Array.isArray(out.picks)) return null;
  const byName = new Map(candidates.map((c) => [c.fullName.toLowerCase(), c]));
  const picked: AssociationCandidate[] = [];
  for (const pick of out.picks) {
    const found = byName.get(pick.repo.trim().toLowerCase());
    if (found !== undefined && !picked.includes(found)) {
      // 把模型的理由挂到 description 前缀，前端卡片直接显示。
      picked.push({ ...found, description: `${pick.reason}｜${found.description ?? ''}` });
    }
  }
  return picked.length > 0 ? picked : null;
}
