import { classifyByRules, type Intent } from '../agent/intent.js';
import { productionBaseUrl } from '../http/base-url.js';
import { buildClickLink } from '../panel/click.js';
import { recordIntentMiss, shouldLogMiss } from '../agent/intent-log.js';
import { takeKeyFailHint, takeKeyHint } from '../agent/key-hint.js';
import {
  claimLlmBudgetNotice,
  consumeLlmBudget,
  llmBudgetNotice,
} from '../agent/llm-budget.js';
import { readLastRepo, rememberRepo } from '../agent/last-repo.js';
import type { LlmChoice } from '../agent/llm.js';
import { parseSearchQuery } from '../agent/parse-query.js';
import { loadRepoShortSummaries, loadRepoSummaries } from '../agent/repo-summary.js';
import { searchTrending, type SearchResultItem } from '../agent/search.js';
import { loadUserLlm } from '../agent/user-llm.js';
import { note, traceError } from '../obs/trace.js';
import { tryAgentReply } from './agent-route.js';
import { sendWeComNews, sendWeComText } from './api.js';
import { buildSetKeyLink } from './llm-settings.js';
import { NEWS_MAX_ARTICLES, buildNewsArticles, deriveShort } from './news.js';
import { saveRecentResults } from '../agent/digest.js';
import { ABOUT_REPLY, OFF_TOPIC_REPLY } from './onboarding.js';
import { routeToTools, findRepoRef } from './tool-route.js';
import { handleUserSettingsIntent } from './user-intent.js';
import { formatEntryLine, MAX_TEXT_BYTES } from './text.js';
import type { InboundMessage } from './router.js';

/**
 * 消息回复引擎：把检索结果格式化成纯文本并推送。
 * - formatSearchReply：纯函数，编号列表（仓库 + 星数 + 裸链接 + 中文简介）+ 固定页脚，超长自动截断
 * - handleSearch：parse → search（空结果去关键词重查一次）→ summaries → sendWeComText，
 *   全链兜底异常
 *
 * 为什么发 text 而不是 markdown：企微的 markdown 消息在微工作台（个人微信
 * 那一侧）不可见，用户只会收到「暂时不支持此消息类型，请在企微中查看」。
 */

/** 企微文本消息内容上限 2048 字节；1900 字节为安全阈值，超出即截断列表。 */
export { MAX_TEXT_BYTES };

/** 搜索结果页脚：用具体例子教「序号精确反馈」+ 帮助入口。 */
export const GUIDANCE_FOOTER =
  '💡 「收藏 3」收藏第 3 条；「不感兴趣 3」只针对它；发「帮助」看全部指令';

/** 截断标注：出现在列表与提示语之间。 */
const TRUNCATION_NOTE = '（结果过多，已截断）';

/** 检索为空时的引导文案。 */
export const EMPTY_RESULT_REPLY =
  '没找到符合条件的项目，试试换个说法，比如指定语言或时间范围（例：「本周 python 的 AI 项目」）。';

/** 兜底错误文案：解析/检索/发送任一环节失败时保证用户仍有回复。 */
export const ERROR_REPLY = '抱歉，处理你的查询时出了点问题，请稍后再试。';

function byteLength(text: string): number {
  return Buffer.byteLength(text, 'utf8');
}

/** 「这类问题需要模型」的软提示前缀（测试据此断言，别在别处复用）。 */
export const KEY_HINT_PREFIX = '💡 这类问题要模型才能答。';

/** 用户自己的 Key 调不通时的软提示前缀（与「没配 Key」分开）。 */
export const KEY_FAIL_HINT_PREFIX =
  '💡 你的 AI Key 这次没调通（可能额度用完、Key 失效或网络抖动）。';

function keyHintLine(wecomUserid: string): string {
  try {
    return `${KEY_HINT_PREFIX}用自己的 AI Key：${buildSetKeyLink(wecomUserid)}（15 分钟有效，只能用一次）`;
  } catch {
    // 未配置加密密钥：不给链接，只教命令。
    return `${KEY_HINT_PREFIX}发「设置模型」用自己的 AI Key 就能答。`;
  }
}

function keyFailHintLine(wecomUserid: string): string {
  try {
    return `${KEY_FAIL_HINT_PREFIX}点这里换一个：${buildSetKeyLink(wecomUserid)}（15 分钟有效，只能用一次）。在此之前我按规则帮你搜。`;
  } catch {
    return `${KEY_FAIL_HINT_PREFIX}发「设置模型」换一个。在此之前我按规则帮你搜。`;
  }
}

/**
 * 没配 Key 却问了需要模型的问题时，在检索结果后追一句提示。
 * 不提示的情形：7 天冷却中、追加后会超过文本上限、存储异常。
 */
async function appendKeyHint(
  wecomUserid: string,
  reply: string,
): Promise<string> {
  const hint = keyHintLine(wecomUserid);
  if (byteLength(reply) + byteLength(hint) + 2 > MAX_TEXT_BYTES) return reply;
  if (!(await takeKeyHint(wecomUserid))) return reply;
  return `${reply}\n\n${hint}`;
}

/**
 * 用户 Key 调不通时的提示，作为独立一条发在结果之后（24 小时冷却）。
 * 不拼进正文：正文可能接近 2048 字节上限，而且卡片路径本来就没法追加。
 */
async function sendKeyFailHint(wecomUserid: string): Promise<void> {
  if (!(await takeKeyFailHint(wecomUserid))) return;
  await sendWeComText(wecomUserid, keyFailHintLine(wecomUserid));
}

function buildReply(lines: string[], truncated: boolean): string {
  const tail = truncated
    ? `${TRUNCATION_NOTE}\n${GUIDANCE_FOOTER}`
    : GUIDANCE_FOOTER;
  return lines.length === 0 ? tail : `${lines.join('\n')}\n${tail}`;
}

/**
 * 把检索结果格式化为编号列表 + 固定页脚（全中文交互文案）。
 * 每条一行：`1. owner/repo ★1234 (+567)（新上榜） — 中文简介 https://github.com/owner/repo`；
 * 简介从 summaries 按 fullName 注入（Task 1 的 loadRepoSummaries 产物），
 * 缺失即省略破折号后段（不回退英文 description）。
 * 超过 1900 字节（企微文本消息 2048 字节上限的安全阈值）时从尾部逐条丢弃，
 * 并在页脚前标注截断。空列表返回空串（空结果引导由 handleSearch 负责）。
 */
export function formatSearchReply(
  items: SearchResultItem[],
  summaries: Map<string, string>,
): string {
  if (items.length === 0) {
    return '';
  }
  const allLines = items.map((item, i) =>
    formatEntryLine(i + 1, item, summaries.get(item.fullName), items.map(e => e.fullName)),
  );
  const full = buildReply(allLines, false);
  if (byteLength(full) <= MAX_TEXT_BYTES) {
    return full;
  }
  // 从尾部逐条丢弃，直到 剩余列表 + 截断标注 + 页脚 放得下（topN ≤ 25，代价可忽略）。
  let lines = allLines;
  while (lines.length > 0) {
    lines = lines.slice(0, -1);
    const candidate = buildReply(lines, true);
    if (byteLength(candidate) <= MAX_TEXT_BYTES) {
      return candidate;
    }
  }
  // 理论不可达：截断标注 + 页脚本身远小于 1900 字节。
  return buildReply([], true);
}

/**
 * 加载仓库中文简介；失败时降级为空 Map（该批条目省略简介），
 * 绝不因摘要失败丢掉已到手的搜索结果。
 */
async function loadSummariesSafe(
  items: SearchResultItem[],
  choice: LlmChoice,
): Promise<Map<string, string>> {
  try {
    return await loadRepoSummaries(items, choice);
  } catch (err) {
    console.error('loadRepoSummaries failed (degrade to no-summary):', err);
    traceError(err);
    return new Map();
  }
}

/**
 * 卡片标题里的 ≤18 字短句。
 *
 * 只靠 `deriveShort(完整简介)` 会在「第一句超过 40 列」时直接放弃，
 * 卡片就只剩仓库名一行——用户实测同一批里有的两行、有的一行。
 * 这里补一次 `loadRepoShortSummaries`：缓存优先，缺的才用用户自己的 Key 生成。
 */
async function loadShortsSafe(
  items: Array<{ fullName: string; zh: string; description: string | null }>,
  choice: LlmChoice,
): Promise<Map<string, string>> {
  try {
    return await loadRepoShortSummaries(items, choice);
  } catch (err) {
    console.error('loadRepoShortSummaries failed (degrade to no-short):', err);
    traceError(err);
    return new Map();
  }
}

/**
 * 规则层没学到的样本才记（匿名；同日同句只留一行）。不 await：
 * 日志是副产品，绝不许拖慢给用户的回复。
 */
function logIntentMiss(
  ruleIntent: Intent | null,
  finalIntent: Intent,
  resultCount: number,
  text: string,
): void {
  if (shouldLogMiss({ ruleIntent, finalIntent, resultCount, text })) {
    void recordIntentMiss(text, finalIntent);
  }
}

/**
 * 搜索 handler：意图判断 → parse → search → format → sendWeComText。
 *
 * 意图边界（只拦明显无关）：先跑零成本规则（intent.ts），命中直接回文案；
 * 规则拿不准才交给 LLM 的结构化解析，再看它的 intent 字段。
 * about / off_topic 分支**绝不调用 searchTrending**——既不消耗检索配额，
 * 也不写 search_caches，保证「收藏 N」始终指向用户最后收到的真实列表。
 * 拿不准一律按搜索处理：漏判退化成老行为，不会误伤「今天有什么」这类正常提问。
 *
 * Token 归属：互动一律用**用户自己的 Key**（`设置模型` 配的）；没配就
 * `{ kind: 'none' }` —— 规则解析 + 只读共享缓存，运营方额度一分不花。
 * 每日推送仍走运营方 Key（app 内其他路径，不经过这里）。
 *
 * 匿名意图日志：规则漏判的 about / off_topic、0 条结果的搜索、≤10 字的短句
 * 会记一条匿名样本（src/agent/intent-log.ts），用来反推下一批该补的规则；
 * 正常搜索不记，样本里也不含任何身份字段。
 *
 * 首次检索为空且 query 带关键词时，去掉 keywords 再查一次（关键词常是
 * 用户主题词而非榜单词，ILIKE 易 0 命中，直接放弃等于「没找到」误伤）。
 * 空结果回引导文案；有结果加载中文简介后推送编号列表。
 * 任何异常（LLM/检索/发送）都被兜住，保证用户总能收到某种中文回复；
 * 异常不外抛，router 的 dispatchSafely 只作第二道安全网。
 */
export async function handleSearch(msg: InboundMessage): Promise<void> {
  try {
    const ruled = classifyByRules(msg.content);
    note('rule-intent', ruled ?? 'null');
    if (ruled === 'about') {
      note('reply', 'about');
      await sendWeComText(msg.fromUserName, ABOUT_REPLY);
      return;
    }
    if (ruled === 'off_topic') {
      note('reply', 'off_topic');
      await sendWeComText(msg.fromUserName, OFF_TOPIC_REPLY);
      return;
    }

    const userLlm = await loadUserLlm(msg.fromUserName);
    let choice: LlmChoice = userLlm
      ? { kind: 'user', config: userLlm }
      : { kind: 'none' };
    note('llm-choice', userLlm ? `user:${userLlm.model}` : 'none');
    // 用户 Key 的每日互动上限（成本护栏，见 llm-budget.ts）：超了不报错，
    // 退回免费规则 + 共享缓存；每天只提示一次，且不再追加「配 Key」的软提示。
    let budgetExhausted = false;
    if (userLlm !== null) {
      const budget = await consumeLlmBudget(msg.fromUserName);
      if (!budget.allowed) {
        budgetExhausted = true;
        choice = { kind: 'none' };
        note('llm-budget', `${budget.used}/${budget.limit}`);
        try {
          if (await claimLlmBudgetNotice(msg.fromUserName)) {
            await sendWeComText(msg.fromUserName, llmBudgetNotice(budget.limit));
          }
        } catch (err) {
          console.warn('llm budget notice failed:', err);
        }
      }
    }

    // 规则前置：只有「点名仓库 / 深挖 / 靠不靠谱 / 改订阅」这类消息才进工具链路。
    // 普通搜索必须留在这条零模型、读共享缓存的路径上——进了工具就要烧 token，
    // 而「今天有什么」的回答质量并不会因为模型多跑一轮而变好。
    // 短期记忆：上一条提到的仓库，给「这个项目靠不靠谱」这类追问补位。
    const lastRepo = await readLastRepo(msg.fromUserName);
    // 用户侧自然语言设置（与管理员模型链同形）：只对配了自己 Key 的用户、
    // 且消息带设置词时问一次模型；命中就复用命令 handler，没命中/失败照常搜索。
    try {
      if (await handleUserSettingsIntent(msg, choice, { lastRepo })) {
        note('reply', 'settings-intent');
        return;
      }
    } catch (err) {
      console.warn('user settings intent failed:', err);
    }
    const toolRoute = routeToTools(msg.content, { lastRepo });
    // 任何消息里点名了仓库都记 30 分钟——下一句不带仓库名也接得上。
    const mentioned = findRepoRef(msg.content);
    if (mentioned !== null) void rememberRepo(msg.fromUserName, mentioned);
    // 用户要的是模型能力（深挖 / 值不值得用），但没配 Key → 后面补一句提示。
    const wantsModel = toolRoute.kind === 'tools';
    if (toolRoute.kind === 'search' && /^深挖/.test(msg.content.trim())) {
      // 说了「深挖」却没给出仓库：别默默回一份榜单，直接告诉他缺什么。
      await sendWeComText(
        msg.fromUserName,
        '想深挖哪个仓库？发「深挖 owner/repo」，或者先说一次仓库名——我记住 30 分钟，之后说「这个项目」就行。',
      );
      return;
    }
    if (toolRoute.kind === 'tools') {
      const handled = await tryAgentReply(msg, {
        choice,
        formatItems: formatSearchReply,
      });
      if (handled) {
        note('reply', `tool:${toolRoute.tool}`);
        return;
      }
      note('agent-route', '放弃 → 回退检索');
    }

    let userLlmFailed = false;
    const query = await parseSearchQuery(msg.content, choice, {
      onUserLlmFailure: () => {
        userLlmFailed = true;
      },
    });
    const showKeyFailHint =
      userLlmFailed && wantsModel && choice.kind === 'user';
    note(
      'query',
      `intent=${query.intent} langs=[${query.languages.join(',')}] ` +
        `kw=[${query.keywords.join(',')}] period=${query.period} topN=${query.topN}`,
    );
    if (query.intent === 'about') {
      note('reply', 'about');
      logIntentMiss(ruled, 'about', 0, msg.content);
      await sendWeComText(msg.fromUserName, ABOUT_REPLY);
      return;
    }
    if (query.intent === 'off_topic') {
      note('reply', 'off_topic');
      logIntentMiss(ruled, 'off_topic', 0, msg.content);
      await sendWeComText(msg.fromUserName, OFF_TOPIC_REPLY);
      return;
    }

    let items = await searchTrending(query, msg.fromUserName);
    let retriedKeywords = false;
    if (items.length === 0 && query.keywords.length > 0) {
      items = await searchTrending(
        { ...query, keywords: [] },
        msg.fromUserName,
      );
      retriedKeywords = true;
      note('search-retry', '去掉关键词再查一次');
    }
    note('search', `${items.length} 条`);
    if (items.length === 0) {
      note('reply', 'empty');
      logIntentMiss(ruled, 'search', 0, msg.content);
      await sendWeComText(msg.fromUserName, EMPTY_RESULT_REPLY);
      if (showKeyFailHint) await sendKeyFailHint(msg.fromUserName);
      return;
    }
    logIntentMiss(ruled, 'search', items.length, msg.content);
    const summaries = await loadSummariesSafe(items, choice);
    note('summaries', `${summaries.size}/${items.length} 有中文简介`);

    // 搜索结果本质是「一批仓库 + 链接」：前 8 条用 news 卡片（与每日简报同一形态），
    // 比编号文本更直观。带「没找到关键词、退回总榜」的说明时不切卡片——那句话必须看得见。
    const shown = items.slice(0, NEWS_MAX_ARTICLES);
    // 标题尾部短句单独生成：完整简介的第一句可能超宽，deriveShort 会直接放弃。
    // 只补「自己拼不出短句」的条目，能拼出来的不再多调一次模型。
    const shorts = await loadShortsSafe(
      shown.flatMap((item) => {
        const zh = summaries.get(item.fullName);
        return zh === undefined || deriveShort(zh) !== ''
          ? []
          : [{ fullName: item.fullName, zh, description: item.description }];
      }),
      choice,
    );
    note('shorts', `${shorts.size}/${shown.length} 有卡片短句`);
    if (!retriedKeywords && shown.length > 0) {
      try {
        const byName = new Map(shown.map((item) => [item.fullName, item]));
        const base = productionBaseUrl();
        const linkOf = (entry: { fullName: string }): string | undefined => {
          const raw = byName.get(entry.fullName)?.htmlUrl;
          if (base === null) return raw;
          return buildClickLink(base, msg.fromUserName, entry.fullName);
        };
        const articles = buildNewsArticles(
          shown.map((item) => ({
            fullName: item.fullName,
            stars: item.stars,
            starsDelta: item.starsDelta,
            isNew: item.isNew,
            language: item.language,
            summary: summaries.get(item.fullName),
            short: shorts.get(item.fullName),
            // 标题尾部用短句；卡片的 description 仍放完整简介（首篇大图卡会显示）。
            cardDescription: summaries.get(item.fullName),
          })),
          { htmlUrlOf: linkOf },
        );
        await sendWeComNews(msg.fromUserName, articles);
        note('send', `news ${articles.length} 篇`);
        // 写入的条目必须等于用户实际看到的卡片数：「收藏 N」才对得上。
        await saveRecentResults(
          msg.fromUserName,
          shown.map((item) => ({ fullName: item.fullName })),
        );
        if (items.length > shown.length) {
          await sendWeComText(
            msg.fromUserName,
            `只放了前 ${shown.length} 条；还有 ${items.length - shown.length} 条，说得更具体一点可以缩小范围。`,
          );
        }
        if (wantsModel && choice.kind === 'none' && !budgetExhausted) {
          if (await takeKeyHint(msg.fromUserName)) {
            await sendWeComText(msg.fromUserName, keyHintLine(msg.fromUserName));
            note('key-hint', 'shown');
          }
        }
        if (showKeyFailHint) {
          await sendKeyFailHint(msg.fromUserName);
          note('key-fail-hint', 'shown');
        }
        return;
      } catch (err) {
        // 卡片被拒：退回编号文本，绝不静默。
        note('news-fallback', err instanceof Error ? err.message : String(err));
      }
    }

    let reply = formatSearchReply(items, summaries);
    if (retriedKeywords) {
      // 没有匹配项时退回总榜，但必须说清楚——否则用户会以为「又把日报发了一遍」。
      reply = `没找到「${query.keywords.join('、')}」相关的项目，先看本周总榜：\n\n${reply}`;
    }
    if (wantsModel && choice.kind === 'none' && !budgetExhausted) {
      const withHint = await appendKeyHint(msg.fromUserName, reply);
      if (withHint !== reply) note('key-hint', 'shown');
      reply = withHint;
    }
    await sendWeComText(msg.fromUserName, reply);
    if (showKeyFailHint) {
      await sendKeyFailHint(msg.fromUserName);
      note('key-fail-hint', 'shown');
    }
    note('send', `ok ${Buffer.byteLength(reply, 'utf8')} 字节`);
  } catch (err) {
    console.error('handleSearch failed:', err);
    traceError(err);
    try {
      await sendWeComText(msg.fromUserName, ERROR_REPLY);
    } catch (fallbackErr) {
      // 连兜底发送也失败：仅记日志，吞掉不重试（防递归）。
      console.error('search error-reply send failed:', fallbackErr);
    }
  }
}
