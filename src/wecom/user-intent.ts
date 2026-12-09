/**
 * 用户侧的自然语言设置入口（与管理员模型链的 `handleAdminChainIntent` 同形）。
 *
 * 现状：改推送时间/条数/间隔、改订阅口味、取消关注、追踪仓库都只有命令语法
 * （「每天 9 点」「条数 5」「取消订阅 rpa」…）。用户说人话（「以后晚上十点再推」
 * 「前端不用推了」）会掉进搜索，被当成找项目。
 *
 * 这个模块只做一件事：对**本来就要走搜索**的消息，用用户自己的 Key 问一次
 * 「这是不是在改设置」；命中就复用现有 handler（命令文本由这里合成，校验、
 * 落库、失败文案全部只有一份），没命中/模型失败就返回 false，照常搜索。
 *
 * 边界：
 * - 只对配了自己 Key 的用户生效（choice.kind === 'user'）。没配 Key 的用户
 *   保持规则模式——运营方额度一分不花。
 * - 先用 `looksLikeSettingsIntent` 做零成本预筛，普通搜索一次模型都不多调。
 * - 不新增任何命令语法；模型理解失败时行为与今天完全一样（回退搜索）。
 */
import { z } from 'zod';
import { directionLabel, splitDirectionTokens } from '../agent/directions.js';
import { generateObjectSafe, type LlmChoice } from '../agent/llm.js';
import {
  normalizePreferences,
  type NormalizedPreferences,
} from '../agent/preferences.js';
import {
  mergePreferences,
  readSubscription,
  removeSubscriptionTerm,
} from '../agent/subscription-store.js';
import { sendWeComText } from './api.js';
import { NUMBER_TOKEN_PATTERN, parseCnNumber } from './cn-number.js';
import {
  handleDigestCount,
  handlePushInterval,
  handlePushTime,
  handleSubscribe,
} from './onboarding.js';
import type { InboundMessage } from './router.js';
import { handleMySubscription } from './subscription.js';
import {
  handleMyTracking,
  handleTrack,
  handleUntrack,
} from './tracking-commands.js';

/**
 * 零成本预筛：只有带这些词的消息才可能是在说设置。
 *
 * 宁可多问一次模型（用户自己的 Key），也不要把「推送通知相关的项目」这类
 * 正常搜索排除在外——预筛只决定「要不要问」，命中的搜索由模型判回 search。
 */
const SETTINGS_HINT_RE =
  /推(?!荐)|简报|条数|订阅|追踪|跟踪|盯着|取消关注|关注方向|关注一下|口味|设置|改成|换成|再加|加个|添个|别再|不用再|不想再|以后只/;

/** 导出给测试与调用方：预筛不过就完全不走模型。 */
export function looksLikeSettingsIntent(text: string): boolean {
  return SETTINGS_HINT_RE.test(text);
}

export const UserIntentSchema = z.object({
  intent: z.enum([
    'push_time',
    'digest_count',
    'push_interval',
    'set_topics',
    'add_topics',
    'remove_topic',
    'track_repo',
    'untrack_repo',
    'show_tracking',
    'show_subscription',
    'search',
  ]),
  /** 24 小时制 HH:MM；用户没说具体几点就是空串。 */
  pushTime: z.string(),
  /** 1–8；没提就是 0。 */
  digestCount: z.number(),
  /** 1–30；没提就是 0。 */
  intervalDays: z.number(),
  /** 订阅方向/关键词原词（set_topics / add_topics / remove_topic）。 */
  topics: z.array(z.string()),
  /** owner/repo；没提就是空串（「这个项目」由最近仓库补位）。 */
  repo: z.string(),
});

export type UserIntent = z.infer<typeof UserIntentSchema>;

export interface UserIntentContext {
  /** 当前偏好（规范化后）；读不到就传 null，模型按默认值理解。 */
  preferences?: NormalizedPreferences | null;
  /** 当前是否订阅中；未知就不写这一行。 */
  active?: boolean;
  /** 最近 30 分钟提到的仓库，用来接「这个项目」。 */
  lastRepo?: string | null;
}

function buildIntentPrompt(text: string, context: UserIntentContext): string {
  const prefs = context.preferences ?? null;
  const lines = [
    '你是 Pulse（GitHub Trending Agent 的企微机器人）的设置助手。判断用户这句话',
    '是不是在改自己的简报设置或追踪仓库；只是找项目、问问题、闲聊都返回 search。',
    '',
    '当前设置：',
  ];
  if (prefs !== null) {
    lines.push(
      `- 推送时间：${prefs.pushTime}（北京时间）`,
      `- 每日热榜条数：${prefs.digestCount}`,
      `- 推送间隔：每 ${prefs.intervalDays} 天`,
      `- 关注方向：${prefs.topics.map(directionLabel).join('、') || '无'}`,
      `- 关注关键词：${prefs.keywords.join('、') || '无'}`,
    );
  } else {
    lines.push('- （暂时读不到，按默认值理解：09:00、8 条、每 1 天）');
  }
  if (context.active !== undefined) {
    lines.push(`- 订阅状态：${context.active ? '已订阅' : '已退订'}`);
  }
  if (context.lastRepo !== undefined && context.lastRepo !== null && context.lastRepo !== '') {
    lines.push(`- 最近提到的仓库：${context.lastRepo}`);
  }
  lines.push(
    '',
    'intent 只能是：',
    '- push_time：改推送时间。pushTime 用 24 小时制 HH:MM（「晚上十点」→ 22:00，「九点半」→ 09:30）',
    '- digest_count：改每日热榜条数（1–8）',
    '- push_interval：改推送间隔天数（1–30）',
    '- set_topics：重新设置关注方向/关键词（替换原来的，用户说「以后只看…」「改成…」）',
    '- add_topics：在现有基础上追加关注方向/关键词（用户说「也关注…」「再加…」）',
    '- remove_topic：取消某个关注方向/关键词（用户说「不想看…了」「取关…」）',
    '- track_repo：追踪某个 GitHub 仓库，repo 填 owner/repo；用户说「这个项目」时用最近仓库',
    '- untrack_repo：取消追踪某个仓库，repo 填 owner/repo 或序号；没点名就用最近仓库',
    '- show_tracking：想看自己追踪了哪些仓库',
    '- show_subscription：想看自己的推送/订阅设置',
    '- search：其它一切（找项目、问问题、闲聊）',
    '',
    '规则：',
    '- 只有明确在说「我的设置 / 我的追踪」才选设置类。提到推送、订阅、关注但实际在找项目时选 search。',
    '- topics 填用户原话里的方向或关键词，逐项拆开，不要编造；没有就空数组。',
    '- 没提到的数字填 0，没提到的字符串填空串，没提到的数组填空数组。',
    '- pushTime 只填 HH:MM；用户没说具体几点就填空串。',
    '',
    '示例 1：「以后晚上十点再推吧」→ {"intent":"push_time","pushTime":"22:00","digestCount":0,"intervalDays":0,"topics":[],"repo":""}',
    '示例 2：「每天给我推五条就行」→ {"intent":"digest_count","pushTime":"","digestCount":5,"intervalDays":0,"topics":[],"repo":""}',
    '示例 3：「隔两天推一次」→ {"intent":"push_interval","pushTime":"","digestCount":0,"intervalDays":2,"topics":[],"repo":""}',
    '示例 4：「以后只看 AI 和前端」→ {"intent":"set_topics","pushTime":"","digestCount":0,"intervalDays":0,"topics":["AI","前端"],"repo":""}',
    '示例 5：「再加个 rust」→ {"intent":"add_topics","pushTime":"","digestCount":0,"intervalDays":0,"topics":["rust"],"repo":""}',
    '示例 6：「前端不用推了」→ {"intent":"remove_topic","pushTime":"","digestCount":0,"intervalDays":0,"topics":["前端"],"repo":""}',
    '示例 7：「帮我盯着 astral-sh/ruff」→ {"intent":"track_repo","pushTime":"","digestCount":0,"intervalDays":0,"topics":[],"repo":"astral-sh/ruff"}',
    '示例 8：「别追踪它了」→ {"intent":"untrack_repo","pushTime":"","digestCount":0,"intervalDays":0,"topics":[],"repo":""}',
    '示例 9：「本周 rust 有什么火的」→ {"intent":"search","pushTime":"","digestCount":0,"intervalDays":0,"topics":[],"repo":""}',
    '示例 10：「推送通知相关的开源项目」→ {"intent":"search","pushTime":"","digestCount":0,"intervalDays":0,"topics":[],"repo":""}',
    '',
    '用户的消息：',
    `"""${text}"""`,
  );
  return lines.join('\n');
}

/**
 * 让模型理解用户的话；没配 Key / 失败 / 超时返回 null（调用方照常搜索）。
 * 只用用户自己的 Key，绝不回退运营方额度。
 */
export async function interpretUserIntent(
  text: string,
  choice: LlmChoice,
  context: UserIntentContext = {},
): Promise<UserIntent | null> {
  if (choice.kind !== 'user') return null;
  return generateObjectSafe(UserIntentSchema, buildIntentPrompt(text, context), choice.config, {
    // 互动路径等不起：8 秒没结论就当普通消息。
    timeoutMs: 8_000,
  });
}

/** 时间 token：阿拉伯数字按值解析；中文数字走 parseCnNumber。 */
function clockToken(token: string, max: number): number | null {
  if (/^\d+$/.test(token)) {
    const value = Number.parseInt(token, 10);
    return value <= max ? value : null;
  }
  return parseCnNumber(token, { max });
}

const SPOKEN_TIME_RE = new RegExp(
  `^(${NUMBER_TOKEN_PATTERN})(?:\\s*[:：点时]\\s*(${NUMBER_TOKEN_PATTERN})?)?\\s*(半)?\\s*分?$`,
);

/**
 * 把模型给的/用户说的时间归一到定时器能兑现的 HH:MM：
 * 分钟向上取整到 30 分（10:15 → 10:30），上限 23:30；过小的小时留给
 * handlePushTime 回「最早 09:00」，不在这里静默改。
 */
export function parseSpokenPushTime(raw: string): string | null {
  const match = SPOKEN_TIME_RE.exec(raw.trim());
  if (match === null) return null;
  const hour = clockToken(match[1] ?? '', 23);
  if (hour === null) return null;
  const minuteToken = match[2];
  const minute =
    match[3] === '半' ? 30 : minuteToken === undefined ? 0 : clockToken(minuteToken, 59);
  if (minute === null) return null;
  // 「十点一刻」这种：向上取整到半点/整点，避免出现定时器兑现不了的精度。
  const total = Math.min(23 * 60 + 30, Math.ceil((hour * 60 + minute) / 30) * 30);
  return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
}

/** 清洗模型给出的方向/关键词：剥标点、按空白拆开、去重。 */
function cleanTerms(raw: string[]): string[] {
  const out: string[] = [];
  for (const item of raw) {
    const pieces = String(item)
      .replace(/[。！？!?；;，,、()（）]/g, ' ')
      .trim()
      .split(/\s+/)
      .filter((piece) => piece.length > 0);
    for (const piece of pieces) {
      if (!out.includes(piece)) out.push(piece);
    }
  }
  return out;
}

function termsLine(topics: string[], keywords: string[]): string {
  const parts: string[] = [];
  if (topics.length > 0) parts.push(`方向：${topics.map(directionLabel).join('、')}`);
  if (keywords.length > 0) parts.push(`关键词：${keywords.join('、')}`);
  return parts.join('；');
}

async function applyPushTime(msg: InboundMessage, raw: string): Promise<void> {
  const pushTime = parseSpokenPushTime(raw);
  if (pushTime === null) {
    await sendWeComText(msg.fromUserName, '想改成几点推送？直接说时间就行，比如「晚上十点」。');
    return;
  }
  await handlePushTime({ ...msg, content: `推送时间 ${pushTime}` });
}

async function applyDigestCount(msg: InboundMessage, value: number): Promise<void> {
  const n = Math.floor(value);
  if (!Number.isFinite(n) || n <= 0) {
    await sendWeComText(msg.fromUserName, '想每天推几条？说个数字就行（1–8 条）。');
    return;
  }
  if (n > 8) {
    await sendWeComText(
      msg.fromUserName,
      '一条消息最多放 8 个项目（企业微信的限制）。设成 8 条可以吗？',
    );
    return;
  }
  await handleDigestCount({ ...msg, content: `条数 ${n}` });
}

async function applyPushInterval(msg: InboundMessage, value: number): Promise<void> {
  const n = Math.floor(value);
  if (!Number.isFinite(n) || n < 1 || n > 30) {
    await sendWeComText(msg.fromUserName, '想隔几天推一次？说「两天一次」这种就行（1–30 天）。');
    return;
  }
  await handlePushInterval({ ...msg, content: `每 ${n} 天` });
}

async function applySetTopics(msg: InboundMessage, raw: string[]): Promise<void> {
  const terms = cleanTerms(raw);
  if (terms.length === 0) {
    await sendWeComText(msg.fromUserName, '想关注哪些方向或关键词？直接说就行，比如「AI 和前端」。');
    return;
  }
  await handleSubscribe({ ...msg, content: `订阅 ${terms.join(' ')}` });
}

async function applyAddTopics(msg: InboundMessage, raw: string[]): Promise<void> {
  const terms = cleanTerms(raw);
  if (terms.length === 0) {
    await sendWeComText(msg.fromUserName, '想加上哪些方向或关键词？直接说就行，比如「再加个 rust」。');
    return;
  }
  const { topics, keywords } = splitDirectionTokens(terms);
  try {
    const snapshot = await readSubscription(msg.fromUserName);
    const current = normalizePreferences(snapshot?.preferences ?? {});
    const addedTopics = topics.filter((topic) => !current.topics.includes(topic));
    const addedKeywords = keywords.filter(
      (keyword) => !current.keywords.includes(keyword.toLowerCase()),
    );
    if (addedTopics.length === 0 && addedKeywords.length === 0) {
      await sendWeComText(msg.fromUserName, '这些已经在你的关注里了，没有重复添加。');
      return;
    }
    await mergePreferences(msg.fromUserName, {
      topics: [...current.topics, ...addedTopics],
      keywords: [...current.keywords, ...addedKeywords.map((keyword) => keyword.toLowerCase())],
    });
    await sendWeComText(
      msg.fromUserName,
      `✅ 已加上：${termsLine(addedTopics, addedKeywords)}。热榜即时生效，机会明天按新方向生成。`,
    );
  } catch (err) {
    console.error('applyAddTopics failed:', err);
    await sendWeComText(msg.fromUserName, '关注方向没保存成功，请稍后再试。');
  }
}

async function applyRemoveTopics(msg: InboundMessage, raw: string[]): Promise<void> {
  const terms = cleanTerms(raw);
  if (terms.length === 0) {
    await sendWeComText(msg.fromUserName, '想取消哪个关注？直接说方向或关键词就行。');
    return;
  }
  const removed: string[] = [];
  const missing: string[] = [];
  const failed: string[] = [];
  for (const term of terms) {
    try {
      const result = await removeSubscriptionTerm(msg.fromUserName, term);
      if (result.removed) removed.push(term);
      else missing.push(term);
    } catch (err) {
      console.error('removeSubscriptionTerm failed:', err);
      failed.push(term);
    }
  }
  const lines: string[] = [];
  if (removed.length > 0) lines.push(`✅ 已取消关注：${removed.join('、')}。`);
  if (missing.length > 0) lines.push(`订阅里没有「${missing.join('、')}」，没有改动。`);
  if (failed.length > 0) lines.push(`「${failed.join('、')}」没改成，请稍后再试。`);
  await sendWeComText(msg.fromUserName, lines.join('\n'));
}

async function applyTrack(msg: InboundMessage, rawRepo: string, lastRepo?: string | null): Promise<void> {
  const repo = rawRepo.trim() || (lastRepo ?? '').trim();
  if (repo === '') {
    await sendWeComText(
      msg.fromUserName,
      '想追踪哪个仓库？直接说仓库名就行，比如 astral-sh/ruff。',
    );
    return;
  }
  await handleTrack({ ...msg, content: `追踪 ${repo}` });
}

async function applyUntrack(msg: InboundMessage, rawRepo: string, lastRepo?: string | null): Promise<void> {
  const target = rawRepo.trim() || (lastRepo ?? '').trim();
  if (target === '') {
    await sendWeComText(msg.fromUserName, '想取消追踪哪个仓库？直接说名字就行。');
    return;
  }
  await handleUntrack({ ...msg, content: `取消追踪 ${target}` });
}

/** 读当前偏好；DB 读失败按「不知道」处理，不阻塞意图理解。 */
async function readPreferencesSafe(
  userid: string,
): Promise<{ preferences: NormalizedPreferences | null; active?: boolean }> {
  try {
    const snapshot = await readSubscription(userid);
    if (snapshot == null) return { preferences: null };
    return {
      preferences: normalizePreferences(snapshot.preferences),
      active: snapshot.active,
    };
  } catch (err) {
    console.warn('user-intent readSubscription failed:', err);
    return { preferences: null };
  }
}

/**
 * 用户自然语言入口。返回 true 表示这句话已经被设置/追踪意图消费（已回复）；
 * 返回 false 表示不是设置意图、没配 Key 或理解失败，调用方继续走搜索。
 */
export async function handleUserSettingsIntent(
  msg: InboundMessage,
  choice: LlmChoice,
  context: { lastRepo?: string | null } = {},
): Promise<boolean> {
  if (choice.kind !== 'user') return false;
  if (!looksLikeSettingsIntent(msg.content)) return false;

  const current = await readPreferencesSafe(msg.fromUserName);
  const intent = await interpretUserIntent(msg.content, choice, {
    ...current,
    lastRepo: context.lastRepo ?? null,
  }).catch(() => null);
  if (intent === null || intent.intent === 'search') return false;

  switch (intent.intent) {
    case 'push_time':
      await applyPushTime(msg, intent.pushTime);
      return true;
    case 'digest_count':
      await applyDigestCount(msg, intent.digestCount);
      return true;
    case 'push_interval':
      await applyPushInterval(msg, intent.intervalDays);
      return true;
    case 'set_topics':
      await applySetTopics(msg, intent.topics);
      return true;
    case 'add_topics':
      await applyAddTopics(msg, intent.topics);
      return true;
    case 'remove_topic':
      await applyRemoveTopics(msg, intent.topics);
      return true;
    case 'track_repo':
      await applyTrack(msg, intent.repo, context.lastRepo);
      return true;
    case 'untrack_repo':
      await applyUntrack(msg, intent.repo, context.lastRepo);
      return true;
    case 'show_tracking':
      await handleMyTracking(msg);
      return true;
    case 'show_subscription':
      await handleMySubscription(msg);
      return true;
    default:
      return false;
  }
}
