import { eq } from 'drizzle-orm';
import { MAX_INTERVAL_DAYS } from '../agent/digest.js';
import { mergePreferences } from '../agent/subscription-store.js';
import { invalidateDueState } from '../agent/due-state-cache.js';
import { directionLabel, splitDirectionTokens } from '../agent/directions.js';
import { setPending } from '../agent/pending.js';
import { db } from '../db/client.js';
import { subscribers } from '../db/schema.js';
import { sendWeComText } from './api.js';
import { parseCnNumber } from './cn-number.js';
import type { InboundMessage } from './router.js';

/**
 * 订阅开通与偏好设置（Task 13）：
 * - ensureSubscriber：首条消息自动开通订阅者行（新用户返回 true，router 据此先发欢迎语）；
 *   DB 错误 log warn 后 fail-open 返回 false —— 一条坏 insert 绝不阻塞聊天分发
 * - handleSubscribe：「订阅 <偏好>」→ preferences = { languages: [], keywords: tokens }
 *   整体替换（简单可预期；tokens 与 Task 10 简报的 keywords 提升同形），
 *   并同写 active: true —— 退订后再次订阅即恢复每日简报
 * - handleUnsubscribe：「退订」（精确匹配）→ active=false；不触碰 GitHub 绑定与收藏
 * Task 5 新增：
 * - handlePushTime：「每天 H 点」/「推送时间 HH:MM」→ preferences.pushTime（北京时间）
 * - handlePushInterval：「每 N 天」→ preferences.intervalDays（1–30）
 */

/**
 * 新用户欢迎语（Task 6 起由 welcome.ts 定义并在此转出，保持既有导入路径稳定）。
 */
export { WELCOME_MESSAGE } from './welcome.js';

/** 裸「订阅」（无可解析关键词）时的用法提示。 */
export const SUBSCRIBE_USAGE_REPLY =
  '用法：「订阅 <偏好>」，多个偏好用逗号、顿号或空格分隔，例如：订阅 python,ai,agent';

/** 「订阅」更新成功的确认文案（回显当前偏好关键词）。 */
export const SUBSCRIBE_REPLY_PREFIX = '✅ 已订阅每日简报，当前偏好关键词：';

/** 「订阅」更新成功的确认文案尾句。 */
export const SUBSCRIBE_REPLY_SUFFIX = '（命中关键词的项目会优先展示）';

/** 「退订」确认文案（简报停止推送；GitHub 绑定与收藏不受影响）。 */
export const UNSUBSCRIBE_REPLY =
  '已退订每日简报，之后不再推送。发「订阅 <偏好>」可随时重新订阅。';

/** 「订阅」更新失败的兜底文案。 */
export const SUBSCRIBE_FAILURE_REPLY = '订阅失败，请稍后再试';

/** 「退订」更新失败的兜底文案。 */
export const UNSUBSCRIBE_FAILURE_REPLY = '退订失败，请稍后再试';

/** 「条数 N」设置成功的确认文案前缀（只设热榜条数，机会条数在面板）。 */
export const DIGEST_COUNT_REPLY_PREFIX = '✅ 热榜条数已设为 ';

/** 「条数 N」确认文案尾句（同时声明合法范围与另一份条数的入口）。 */
export const DIGEST_COUNT_REPLY_SUFFIX = '（1–8；机会条数在面板设 0–3，一条消息最多 8 条）';

/** 「条数 N」用法/非法输入提示（不写库）。 */
export const DIGEST_COUNT_USAGE_REPLY =
  '用法：「条数 N」，N 为 1–8 的整数，设置热榜条数（机会条数在面板调），例如：条数 5';

/** 「条数 N」更新失败的兜底文案。 */
export const DIGEST_COUNT_FAILURE_REPLY = '条数设置失败，请稍后再试';

/** 「每天 H 点」/「推送时间 HH:MM」确认文案（回执必须注明北京时间）。 */
export const PUSH_TIME_REPLY_PREFIX = '✅ 简报推送时间已设为 ';
export const PUSH_TIME_REPLY_SUFFIX = '（北京时间）';
/** 榜单每天 08:30 才抓取；早于这个时间推送只能拿到昨天的候选池。 */
export const EARLIEST_PUSH_TIME = '09:00';
export const PUSH_TIME_TOO_EARLY_REPLY =
  '榜单每天早上 08:30 才更新，推送时间最早 09:00。原设置未改动，可以发「每天 9 点」。';

/** 「每天 …」/「推送时间 …」用法/非法输入提示（不写库）。 */
export const PUSH_TIME_USAGE_REPLY =
  '用法：「每天 H 点」或「推送时间 HH:30」（北京时间，整点或半点），例如：每天 9 点、推送时间 21:30';

/** 「每天 …」/「推送时间 …」更新失败的兜底文案。 */
export const PUSH_TIME_FAILURE_REPLY = '推送时间设置失败，请稍后再试';

/** 「每 N 天」确认文案（回执声明合法范围）。 */
export const INTERVAL_REPLY_PREFIX = '✅ 简报推送间隔已设为每 ';
export const INTERVAL_REPLY_SUFFIX = ' 天（1–30，未到间隔不重复推送）';

/** 「每 N 天」用法/非法输入提示（不写库）。 */
export const INTERVAL_USAGE_REPLY =
  '用法：「每 N 天」，N 为 1–30 的整数，例如：每 2 天';

/** 「每 N 天」更新失败的兜底文案。 */
export const INTERVAL_FAILURE_REPLY = '推送间隔设置失败，请稍后再试';

/**
 * 问「你是谁 / 能干什么」时的产品介绍（3 行：身份 + 可用问法 + 帮助入口）。
 * 不检索、不写 search_caches —— 「收藏 N」必须始终指向最后一次真实列表。
 */
export const ABOUT_REPLY = [
  '我是 Pulse：每天把你关注方向里增长最快的开源项目整理成简报推给你，也可以直接向我提问。',
  '可以这样问：「本周 python 的 ai 项目」「star 增长最快的 rust 项目」「前 5 个新项目」。',
  '发「帮助」看常用指令、「帮助 全部」看完整清单。',
].join('\n');

/**
 * 明显与 GitHub 找项目无关的话题（天气、股票、翻译、写诗、报时…）的边界引导。
 * 同样不检索、不写缓存。
 */
export const OFF_TOPIC_REPLY = [
  '这个问题我答不了——我只负责 GitHub 热门项目。',
  '可以这样问：「本周 python 的 ai 项目」「star 增长最快的 rust 项目」「前 5 个新项目」。',
  '发「帮助」看常用指令、「帮助 全部」看完整清单。',
].join('\n');

// ---------------------------------------------------------------------------
// handleHelp
// ---------------------------------------------------------------------------

/** 「帮助」回复：全中文完整用法说明（覆盖全部用户指令）。 */
export const HELP_MESSAGE = [
  '📖 完整指令',
  '',
  '【简报】订阅决定「推什么、何时推」',
  '· 每日简报：加入即自动开通（默认 09:00 北京时间）；退订随时停止',
  '· 我的订阅：查看当前设置',
  '· 订阅 <偏好>：按方向/关键词，如「订阅 agent,前端」',
  '· 取消订阅 <关键词>：只去掉一个词，不退订',
  '· 热榜条数：回「条数 N」设置热榜条数（1–8；机会条数在面板调）',
  '· 推送时间：整点或半点（北京时间，09:00–23:30）',
  '· 每 N 天：间隔 1–30 天，1 为每天',
  '',
  '【找项目】',
  '· 自然语言搜索：直接说需求，如「本周 python 的 ai 项目」；条数用「前 5 个」控制',
  '· 机会 / 联想：2–3 个「相关且你还不知道」的仓库，从你点过、收藏过的方向找',
  '· 口味：感兴趣 / 不感兴趣（如「不感兴趣 3」；连提两次才屏蔽；热榜即时，机会明天生效）',
  '· 收藏 N / 取消收藏 N / 我的收藏',
  '· 绑定：授权 GitHub 后才能收藏',
  '',
  '【跟踪】关注某个仓库的 release / star 变化，不是热榜偏好',
  '· 追踪 owner/repo / 我的追踪 / 取消追踪 N',
  '',
  '【记忆】只让对话回答更懂你，不改变推送内容',
  '· 记住 <情况> / 我的记忆 / 忘掉 <词>',
  '',
  '【其他】',
  '· 设置模型 / 我的模型 / 清除模型',
  '· 我的面板：H5 看热榜、观察、机会、收藏与设置',
].join('\n');

/** 「帮助」短菜单：只放最常用的入口，完整清单用「帮助 全部」。 */
export const HELP_SHORT_MESSAGE = [
  '📊 Pulse',
  '每天 09:00 推热榜简报；观察和往期简报都在面板里。',
  '',
  '🔍 找项目：直接说需求，如「本周 python 的 ai 项目」',
  '🧭 机会：回「机会」看 2–3 个和你点过/收藏过方向相关的仓库',
  '⭐ 收藏：回「收藏 3」；「我的收藏」看全部',
  '📌 跟踪：回「追踪 owner/repo」；「我的追踪」管理',
  '⚙️ 设置：回「我的订阅」；「我的面板」改时间 / 热榜条数 / 机会条数',
  '',
  '回复「帮助 全部」看完整指令。',
].join('\n');

/**
 * 「帮助」handler：默认发短菜单，避免密密麻麻；用户明确要「全部」时才发
 * 完整清单。不读不写 DB。发送失败以 rejected promise 传播，由 router 兜底。
 */
export async function handleHelp(msg: InboundMessage): Promise<void> {
  const full = msg.content.includes('全部');
  await sendWeComText(msg.fromUserName, full ? HELP_MESSAGE : HELP_SHORT_MESSAGE);
}

// ---------------------------------------------------------------------------
// ensureSubscriber
// ---------------------------------------------------------------------------

/**
 * 确保发送者已有订阅者行：缺失则 insert（active=true、空偏好）并返回 true（新用户）；
 * 已存在返回 false。任何 DB 错误 log warn 后返回 false（fail-open，不向外抛）。
 * 由 router 在 text 分发前调用；display_name 暂无来源（企微回调只带 userid），
 * 按 notNull 约束写空串占位。
 */
export async function ensureSubscriber(msg: InboundMessage): Promise<boolean> {
  try {
    const rows = await db()
      .select()
      .from(subscribers)
      .where(eq(subscribers.wecomUserid, msg.fromUserName));
    if (rows.length > 0) {
      return false;
    }
    await db()
      .insert(subscribers)
      .values({
        wecomUserid: msg.fromUserName,
        displayName: '',
        preferences: { languages: [], keywords: [] },
        active: true,
      });
    // 新用户默认 09:00 可发：立刻让 due 缓存失效，别让当天的旧窗口挡住他。
    await invalidateDueState();
    return true;
  } catch (err) {
    console.warn('ensureSubscriber failed:', err);
    return false;
  }
}

// ---------------------------------------------------------------------------
// handleSubscribe / handleUnsubscribe
// ---------------------------------------------------------------------------

/** 「订阅」前缀（与 router 的分发正则保持一致；「退订」首字不同，不会互相吞）。 */
const SUBSCRIBE_PREFIX = '订阅';

/** 偏好分隔符：中英文逗号、顿号、空白 + 中文句读与英文句读（。！？!?；;）。 */
const KEYWORD_SEPARATOR_RE = /[,，、。！？!?；;\s]+/;

/** token 内标点清洗：与 parse-query 同一字符集（剔除后空串由调用方丢弃）。 */
const KEYWORD_PUNCT_RE = /[。！？!?；;，,、()（）]/g;

/**
 * 解析偏好 tokens：按 中文/英文逗号、顿号、句读、空白 切分，
 * 剔除 token 内中英文标点，trim 后丢弃空串（「订阅 AI。」→ ['AI']）。
 */
function parseKeywords(rest: string): string[] {
  return rest
    .split(KEYWORD_SEPARATOR_RE)
    .map((token) => token.replace(KEYWORD_PUNCT_RE, '').trim())
    .filter((token) => token.length > 0);
}

function subscribedReply(topics: string[], keywords: string[]): string {
  // 热榜筛选用的是保存后的偏好，下一次发送就生效；机会（联想）按当天缓存，
  // 明天的下一次生成才用新方向。别把「明天生效」说成整份简报都延迟。
  const tail = '热榜即时按新偏好调整；明天的机会按关注方向与收藏生成。';
  if (topics.length === 0) {
    return `${SUBSCRIBE_REPLY_PREFIX}${keywords.join('、')}${SUBSCRIBE_REPLY_SUFFIX}${tail}`;
  }
  const parts = [`方向：${topics.map(directionLabel).join('、')}`];
  if (keywords.length > 0) parts.push(`关键词：${keywords.join('、')}`);
  return `✅ 已订阅每日简报，${parts.join('；')}。${tail}`;
}

/**
 * 「订阅 <偏好>」handler：
 * - 前缀不匹配 → 静默返回（router 层已拦；直接调用同此守卫）
 * - 无可解析关键词（裸「订阅」）→ 用法提示，不写库
 * - languages/keywords 整体替换（languages 重置为空数组），其余偏好
 *   （digestCount / pushTime / intervalDays 以及未来的未知键）由共享的
 *   mergePreferences 原样保留
 * - 同时写 active: true：退订（active=false）后再次订阅即恢复每日简报，
 *   与 UNSUBSCRIBE_REPLY / HELP / README 承诺的「可随时重新订阅」一致
 */
export async function handleSubscribe(msg: InboundMessage): Promise<void> {
  try {
    const content = msg.content.trim();
    if (!content.startsWith(SUBSCRIBE_PREFIX)) {
      return;
    }
    const tokens = parseKeywords(content.slice(SUBSCRIBE_PREFIX.length));
    if (tokens.length === 0) {
      await sendWeComText(msg.fromUserName, SUBSCRIBE_USAGE_REPLY);
      return;
    }
    // 认得出的词进「方向」（agent / 前端 / 数据库…），认不出的原样留作关键词。
    const { topics, keywords } = splitDirectionTokens(tokens);
    await mergePreferences(
      msg.fromUserName,
      { languages: [], topics, keywords },
      { active: true },
    );
    await sendWeComText(msg.fromUserName, subscribedReply(topics, keywords));
  } catch (err) {
    console.error('handleSubscribe failed:', err);
    try {
      await sendWeComText(msg.fromUserName, SUBSCRIBE_FAILURE_REPLY);
    } catch (fallbackErr) {
      // 吞掉兜底发送失败：仅记日志，不重试（防递归）。
      console.error('subscribe fallback reply failed:', fallbackErr);
    }
  }
}

export const UNSUBSCRIBE_CONFIRM_REPLY =
  '确定要退订每日简报吗？回复「确认退订」停止推送；回复其他内容保持不变。';
export const UNSUBSCRIBE_NOTHING_REPLY =
  '没有待确认的退订。发「退订」会先让你确认一次。';
export const UNSUBSCRIBE_ALREADY_REPLY =
  '你已经是退订状态。发「订阅 <方向或关键词>」可以恢复每日简报。';

/**
 * 「退订」handler（精确匹配）：
 * - **不直接写库**：先记一个 5 分钟的待确认状态，回一句确认提示；
 *   用户回「确认退订」才真正停止推送（防误触）。
 * - 已经是退订状态 → 直接说明，不再走确认。
 */
export async function handleUnsubscribe(msg: InboundMessage): Promise<void> {
  try {
    if (msg.content.trim() !== '退订') {
      return;
    }
    const row = (
      await db()
        .select()
        .from(subscribers)
        .where(eq(subscribers.wecomUserid, msg.fromUserName))
        .limit(1)
    )[0];
    if (row !== undefined && row.active === false) {
      await sendWeComText(msg.fromUserName, UNSUBSCRIBE_ALREADY_REPLY);
      return;
    }
    await setPending(msg.fromUserName, {
      kind: 'unsubscribe-confirm',
      at: new Date().toISOString(),
    });
    await sendWeComText(msg.fromUserName, UNSUBSCRIBE_CONFIRM_REPLY);
  } catch (err) {
    console.error('handleUnsubscribe failed:', err);
    try {
      await sendWeComText(msg.fromUserName, UNSUBSCRIBE_FAILURE_REPLY);
    } catch (fallbackErr) {
      // 吞掉兜底发送失败：仅记日志，不重试（防递归）。
      console.error('unsubscribe fallback reply failed:', fallbackErr);
    }
  }
}

/** 「确认退订」：真正写 active=false。只在有待确认状态时由 router 调用。 */
export async function handleConfirmUnsubscribe(msg: InboundMessage): Promise<void> {
  try {
    await db()
      .update(subscribers)
      .set({ active: false })
      .where(eq(subscribers.wecomUserid, msg.fromUserName));
    // 退订后不再进入 due 窗口。
    await invalidateDueState();
    await sendWeComText(msg.fromUserName, UNSUBSCRIBE_REPLY);
  } catch (err) {
    console.error('handleConfirmUnsubscribe failed:', err);
    try {
      await sendWeComText(msg.fromUserName, UNSUBSCRIBE_FAILURE_REPLY);
    } catch {
      // 同上：兜底失败只记日志。
    }
  }
}

// ---------------------------------------------------------------------------
// handleDigestCount
// ---------------------------------------------------------------------------

/** 「条数」前缀（与 router 的分发正则保持一致）。 */
const DIGEST_COUNT_PREFIX = '条数';

/**
 * 「条数 N」handler（router 按「条数」前缀分发）：
 * - 解析「条数 N」：N 必须是 1–8 整数（阿拉伯/中文数字都接受）；裸「条数」/
 *   非数字/越界 → 用法提示，不写库（越界 REJECTED 而非静默 clamp）
 * - 读-合并-写：只更新 preferences.digestCount，保留原 languages/keywords
 * - digest.ts 消费端再做 clamp 1–8 + 默认 8 兜底（脏数据防御双保险）
 */
export async function handleDigestCount(msg: InboundMessage): Promise<void> {
  try {
    const content = msg.content.trim();
    const match = new RegExp(
      `^${DIGEST_COUNT_PREFIX}\\s*([0-9一二三四五六七八九十两]+)$`,
    ).exec(content);
    const n = match === null ? null : parseCnNumber(match[1] ?? '', { max: 8 });
    if (n === null) {
      await sendWeComText(msg.fromUserName, DIGEST_COUNT_USAGE_REPLY);
      return;
    }
    await mergePreferences(msg.fromUserName, { digestCount: n });
    await sendWeComText(
      msg.fromUserName,
      `${DIGEST_COUNT_REPLY_PREFIX}${n}${DIGEST_COUNT_REPLY_SUFFIX}`,
    );
  } catch (err) {
    console.error('handleDigestCount failed:', err);
    try {
      await sendWeComText(msg.fromUserName, DIGEST_COUNT_FAILURE_REPLY);
    } catch (fallbackErr) {
      // 吞掉兜底发送失败：仅记日志，不重试（防递归）。
      console.error('digestCount fallback reply failed:', fallbackErr);
    }
  }
}

// ---------------------------------------------------------------------------
// handlePushTime / handlePushInterval（Task 5：推送时间与间隔自定义）
// ---------------------------------------------------------------------------

/** 时间 token 字符集（与 router 分发正则同步；阿拉伯 + 中文数字）。 */
const CLOCK_TOKEN_PATTERN = '[0-9一二三四五六七八九十两]+';

/**
 * 「每天 H 点」/「推送时间 HH:MM」解析正则（与 router 的 PUSH_TIME_PATTERN
 * 同形；handler 再校验一次，非法 → 用法提示，不写库）。
 * 组：1=前缀，2=小时 token，3=分钟 token（可缺省 → 00 分）。
 */
const PUSH_TIME_RE = new RegExp(
  `^(每天|推送时间)(?:\\s*(${CLOCK_TOKEN_PATTERN})(?:\\s*[:：点时]\\s*(${CLOCK_TOKEN_PATTERN})?)?\\s*分?)?\\s*$`,
);

/** 「每 N 天(推送|简报)?」解析正则（与 router 的 PUSH_INTERVAL_PATTERN 同步）。 */
const PUSH_INTERVAL_RE = new RegExp(
  `^每\\s*(${CLOCK_TOKEN_PATTERN})\\s*天(推送|简报)?$`,
);

/**
 * 解析钟点/分钟 token：阿拉伯数字（含 0）按值判定 0..max；
 * 中文数字走 parseCnNumber（一..二十/两，下限 1 —— 中文本就没有「零点」写法）。
 * 无法识别/越界 → null（调用方回用法提示）。
 */
function parseClockToken(token: string, max: number): number | null {
  if (/^\d+$/.test(token)) {
    const value = Number.parseInt(token, 10);
    return value <= max ? value : null;
  }
  return parseCnNumber(token, { max });
}

/**
 * 「每天 H 点」/「推送时间 HH:MM」handler（router 按锚定正则分发）：
 * - 解析失败（裸指令/越界/无法识别）→ 用法提示，不写库
 *   （如「推送时间 25:99」：小时 25 越界）
 * - 写 preferences.pushTime（「HH:MM」24 小时制），保留其余偏好
 * - 回执注明「北京时间」；digest.ts 门控按同一时区解释该值
 */
export async function handlePushTime(msg: InboundMessage): Promise<void> {
  try {
    const content = msg.content.trim();
    const match = PUSH_TIME_RE.exec(content);
    const hourToken = match?.[2];
    if (match === null || hourToken === undefined) {
      await sendWeComText(msg.fromUserName, PUSH_TIME_USAGE_REPLY);
      return;
    }
    const hour = parseClockToken(hourToken, 23);
    if (hour === null) {
      await sendWeComText(msg.fromUserName, PUSH_TIME_USAGE_REPLY);
      return;
    }
    const minuteToken = match[3];
    let minute = 0;
    if (minuteToken !== undefined) {
      const parsedMinute = parseClockToken(minuteToken, 59);
      if (parsedMinute === null) {
        await sendWeComText(msg.fromUserName, PUSH_TIME_USAGE_REPLY);
        return;
      }
      minute = parsedMinute;
    }
    // 定时器每 30 分钟才 tick 一次：只接受整点/半点，避免「10:15」实际 10:30 才发。
    if (minute !== 0 && minute !== 30) {
      await sendWeComText(msg.fromUserName, PUSH_TIME_USAGE_REPLY);
      return;
    }
    const pushTime = `${String(hour).padStart(2, '0')}:${String(minute).padStart(2, '0')}`;
    // 早于 09:00 时当天数据还没抓（08:30 才开始），推出来的是昨天的池子。
    if (pushTime < EARLIEST_PUSH_TIME) {
      await sendWeComText(msg.fromUserName, PUSH_TIME_TOO_EARLY_REPLY);
      return;
    }
    await mergePreferences(msg.fromUserName, { pushTime });
    await sendWeComText(
      msg.fromUserName,
      `${PUSH_TIME_REPLY_PREFIX}${pushTime}${PUSH_TIME_REPLY_SUFFIX}`,
    );
  } catch (err) {
    console.error('handlePushTime failed:', err);
    try {
      await sendWeComText(msg.fromUserName, PUSH_TIME_FAILURE_REPLY);
    } catch (fallbackErr) {
      // 吞掉兜底发送失败：仅记日志，不重试（防递归）。
      console.error('pushTime fallback reply failed:', fallbackErr);
    }
  }
}

/**
 * 「每 N 天(推送|简报)?」handler（router 按锚定正则分发）：
 * - N 阿拉伯或中文数字（每两天=2），必须 1–30；越界/无法识别 → 用法提示，不写库
 * - 写 preferences.intervalDays，保留其余偏好
 * - digest.ts 抢占 SQL 按该间隔限制重复推送（未满间隔 skipped）
 */
export async function handlePushInterval(msg: InboundMessage): Promise<void> {
  try {
    const content = msg.content.trim();
    const match = PUSH_INTERVAL_RE.exec(content);
    const n =
      match?.[1] === undefined
        ? null
        : parseCnNumber(match[1], { max: MAX_INTERVAL_DAYS });
    if (n === null) {
      await sendWeComText(msg.fromUserName, INTERVAL_USAGE_REPLY);
      return;
    }
    await mergePreferences(msg.fromUserName, { intervalDays: n });
    await sendWeComText(
      msg.fromUserName,
      `${INTERVAL_REPLY_PREFIX}${n}${INTERVAL_REPLY_SUFFIX}`,
    );
  } catch (err) {
    console.error('handlePushInterval failed:', err);
    try {
      await sendWeComText(msg.fromUserName, INTERVAL_FAILURE_REPLY);
    } catch (fallbackErr) {
      // 吞掉兜底发送失败：仅记日志，不重试（防递归）。
      console.error('pushInterval fallback reply failed:', fallbackErr);
    }
  }
}
