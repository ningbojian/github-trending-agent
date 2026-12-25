import { z } from 'zod';
import { env } from '../config.js';
import {
  LLM_PROFILES,
  PRICE_AS_OF,
  activeChain,
  clearActiveChain,
  entryShort,
  formatContextK,
  profileApiKey,
  profileShort,
  refreshChain,
  setActiveChain,
  type ChainEntry,
} from '../agent/llm-profiles.js';
import { generateObjectSafe, probeChainEntry } from '../agent/llm.js';
import { sendWeComButtonCard, sendWeComText, type WeComButtonCard } from './api.js';
import type { InboundMessage } from './router.js';

/**
 * 管理员的服务端模型：只靠卡片和自然语言，不设命令，也不发编号菜单。
 *
 * 入口有两条：
 * 1. 管理员随口说（「现在用的什么模型」「换成 deepseek」）——落到搜索的消息
 *    先让模型判断意图，命中就处理，没命中照常搜索；
 * 2. 卡片按钮——状态卡上「换主模型 / 换兜底 / 恢复默认」，选择卡按套餐出按钮，
 *    每次点击都是一次 template_card_event，EventKey 自带动作和套餐 id，
 *    服务端不存任何「刚才问过什么」的状态。
 *
 * 选择结果写 kv_cache（见 llm-profiles.ts），各实例 60 秒内生效。
 * 写之前先用 probeChainEntry 给候选套餐发一条 1-token 试连请求：
 * 不通就不落库、保留原来的链，并告诉管理员原因。
 */

export const MODEL_CHAIN_FAILURE_REPLY = '切换失败，稍后再试。';

const EVENT_PREFIX = 'chain';

function adminUserid(): string {
  try {
    return env.WECOM_ADMIN_USERID?.trim() ?? '';
  } catch {
    return '';
  }
}

/** 是否配置了管理员、且这条消息来自管理员本人。 */
export function isChainAdmin(userid: string): boolean {
  const admin = adminUserid();
  return admin !== '' && admin === userid;
}

function hasKey(profileId: string): boolean {
  const profile = LLM_PROFILES[profileId];
  return profile !== undefined && profileApiKey(profile) !== null;
}

/** 给人看的链描述：「智谱 glm-4.7-flash → DeepSeek deepseek-chat」。 */
export function describeHuman(entries: ChainEntry[]): string {
  return entries.length === 0
    ? '未设置（沿用环境变量）'
    : entries.map(entryShort).join(' → ');
}

/** 缺 Key 的套餐短名（运行时会被跳过）。 */
function missingKeys(entries: ChainEntry[]): string[] {
  return entries
    .filter((entry) => LLM_PROFILES[entry.id] !== undefined && !hasKey(entry.id))
    .map((entry) => profileShort(entry.id));
}

/**
 * 企微 main_title.desc 上限 128 字节；按 UTF-8 边界裁剪。
 * 宁可少一句说明，也不能让整张卡片因超长被拒（那就只剩文本回退）。
 */
function clipBytes(text: string, max: number): string {
  const encoder = new TextEncoder();
  if (encoder.encode(text).length <= max) return text;
  const ellipsis = '…';
  const budget = max - encoder.encode(ellipsis).length;
  let out = '';
  let bytes = 0;
  for (const ch of text) {
    const size = encoder.encode(ch).length;
    if (bytes + size > budget) break;
    out += ch;
    bytes += size;
  }
  return `${out}${ellipsis}`;
}

// ---------------------------------------------------------------------------
// 事件键：按钮点一下，企微把 key 原样回调，动作全在 key 里
// ---------------------------------------------------------------------------

export type ChainCardAction =
  | { kind: 'status' }
  | { kind: 'price' }
  | { kind: 'pick'; slot: 'primary' | 'fallback' }
  | { kind: 'set'; slot: 'primary' | 'fallback'; id: string }
  | { kind: 'clear-fallback' }
  | { kind: 'reset' }
  | { kind: 'unknown' };

export function statusKey(): string {
  return `${EVENT_PREFIX}:status`;
}

export function priceKey(): string {
  return `${EVENT_PREFIX}:price`;
}

export function pickKey(slot: 'primary' | 'fallback'): string {
  return `${EVENT_PREFIX}:pick:${slot}`;
}

export function setKey(slot: 'primary' | 'fallback', id: string): string {
  return `${EVENT_PREFIX}:set:${slot}:${id}`;
}

export function clearFallbackKey(): string {
  return `${EVENT_PREFIX}:clear:fallback`;
}

export function resetKey(): string {
  return `${EVENT_PREFIX}:reset`;
}

/** 解析按钮回调的 EventKey；不认识的一律 unknown，绝不猜。 */
export function parseChainEventKey(raw: string): ChainCardAction {
  const parts = raw.split(':');
  if (parts[0] !== EVENT_PREFIX) return { kind: 'unknown' };
  if (parts.length === 2 && parts[1] === 'status') return { kind: 'status' };
  if (parts.length === 2 && parts[1] === 'price') return { kind: 'price' };
  if (parts.length === 2 && parts[1] === 'reset') return { kind: 'reset' };
  if (parts.length === 3 && parts[1] === 'pick') {
    const slot = parts[2];
    if (slot === 'primary' || slot === 'fallback') return { kind: 'pick', slot };
    return { kind: 'unknown' };
  }
  if (parts.length === 4 && parts[1] === 'set') {
    const slot = parts[2];
    const id = parts[3] ?? '';
    if ((slot === 'primary' || slot === 'fallback') && id !== '') {
      return { kind: 'set', slot, id };
    }
    return { kind: 'unknown' };
  }
  if (parts.length === 3 && parts[1] === 'clear' && parts[2] === 'fallback') {
    return { kind: 'clear-fallback' };
  }
  return { kind: 'unknown' };
}

// ---------------------------------------------------------------------------
// 卡片
// ---------------------------------------------------------------------------

async function sendCardOrText(
  userid: string,
  card: WeComButtonCard,
  fallbackText: string,
): Promise<void> {
  try {
    await sendWeComButtonCard(userid, card);
  } catch {
    // 卡片在某些客户端/配置下可能发不出去；回退成一句话，别让管理员以为没反应。
    await sendWeComText(userid, fallbackText).catch(() => {});
  }
}

/** 主模型的价格/上下文一行；未知套餐返回 null。 */
function primaryMetaLine(chain: ChainEntry[]): string | null {
  const entry = chain[0];
  if (entry === undefined) return null;
  const profile = LLM_PROFILES[entry.id];
  if (profile === undefined) return null;
  const price = profile.free ? '免费' : profile.priceNote;
  return `价格：${price} · 上下文 ${formatContextK(profile.contextK)}`;
}

/** 问价表：所有套餐的模型、上下文、价格，一条文本消息装得下。 */
export function priceTable(): string {
  const chain = activeChain();
  const lines = [`服务端套餐（价格截至 ${PRICE_AS_OF}，以官网为准）`];
  for (const profile of Object.values(LLM_PROFILES)) {
    lines.push(profile.label);
    lines.push(
      ` ${profile.model} · ${formatContextK(profile.contextK)} · ${profile.priceNote}`,
    );
  }
  lines.push(`当前：${describeHuman(chain)}`);
  return lines.join('\n');
}

/**
 * 状态卡：当前链 + 价格/上下文一行 + 四个动作按钮。
 * `lead` 用来在操作后说一句结果（如「已切换：…」），没有就是纯状态。
 */
export async function sendChainStatus(userid: string, lead?: string): Promise<void> {
  const chain = activeChain();
  const lines: string[] = [];
  if (lead !== undefined && lead !== '') lines.push(lead);
  lines.push(`当前：${describeHuman(chain)}`);
  const meta = primaryMetaLine(chain);
  if (meta !== null) lines.push(meta);
  const missing = missingKeys(chain);
  if (missing.length > 0) {
    lines.push(`未配 Key：${missing.join('、')}（跳过）`);
  }
  await sendCardOrText(
    userid,
    {
      title: '服务端模型',
      desc: clipBytes(lines.join('\n'), 128),
      quoteText: '点按钮切换，下一轮调用生效',
      buttons: [
        { text: '换主模型', key: pickKey('primary'), style: 1 },
        { text: '换兜底', key: pickKey('fallback'), style: 2 },
        { text: '价格', key: priceKey(), style: 2 },
        { text: '恢复默认', key: resetKey(), style: 2 },
      ],
    },
    `${lead !== undefined && lead !== '' ? `${lead}\n` : ''}服务端模型：${describeHuman(chain)}（卡片没发出去，稍后再问我一次就行）`,
  );
}

/** 选择卡：每个套餐一个按钮，点一下就是一次 set。 */
export async function sendPickCard(
  userid: string,
  slot: 'primary' | 'fallback',
  lead?: string,
): Promise<void> {
  const chain = activeChain();
  const primaryId = chain[0]?.id;
  // 兜底不能选当前主模型；也留一个「不用兜底」的出口。
  const candidates =
    slot === 'fallback'
      ? Object.values(LLM_PROFILES).filter((profile) => profile.id !== primaryId)
      : Object.values(LLM_PROFILES);
  if (candidates.length === 0) {
    await sendChainStatus(userid, lead);
    return;
  }
  const buttons: WeComButtonCard['buttons'] = candidates.slice(0, 5).map((profile) => ({
    text: profile.short,
    key: setKey(slot, profile.id),
    style: 1 as const,
  }));
  if (slot === 'fallback' && primaryId !== undefined) {
    buttons.push({ text: '不用兜底', key: clearFallbackKey(), style: 2 });
  }
  if (buttons.length < 6) {
    buttons.push({ text: '返回', key: statusKey(), style: 2 });
  }

  const hint =
    slot === 'primary'
      ? '选一个作为主模型；调用失败会自动换兜底。'
      : '主模型不可用时，按顺序换它。';
  const lines: string[] = [];
  if (lead !== undefined && lead !== '') lines.push(lead);
  lines.push(hint);
  lines.push(`当前：${describeHuman(chain)}`);

  await sendCardOrText(
    userid,
    {
      title: slot === 'primary' ? '换主模型' : '换兜底模型',
      desc: clipBytes(lines.join('\n'), 128),
      buttons,
    },
    `${hint}可选：${Object.values(LLM_PROFILES).map((profile) => profile.short).join('、')}（卡片没发出去，稍后再试）`,
  );
}

// ---------------------------------------------------------------------------
// 动作
// ---------------------------------------------------------------------------

async function resetChain(userid: string): Promise<void> {
  await clearActiveChain();
  await sendChainStatus(userid, '已恢复默认（跟随环境变量）。');
}

async function setSlot(
  userid: string,
  slot: 'primary' | 'fallback',
  id: string,
): Promise<void> {
  const profile = LLM_PROFILES[id];
  if (profile === undefined) {
    await sendChainStatus(userid, '这个套餐已经不在列表里了，下面是当前状态：');
    return;
  }
  const chain = activeChain();
  let next: ChainEntry[];
  if (slot === 'primary') {
    next = [{ id }, ...chain.slice(1).filter((entry) => entry.id !== id)];
  } else {
    const primary = chain[0];
    if (primary === undefined) {
      // 还没有主模型时，选兜底就当作选主模型。
      next = [{ id }];
    } else if (primary.id === id) {
      await sendChainStatus(userid, '它已经是主模型了。');
      return;
    } else {
      const kept: ChainEntry = primary.model
        ? { id: primary.id, model: primary.model }
        : { id: primary.id };
      next = [kept, { id }];
    }
  }

  // 切换前先「试连」候选套餐（1-token 请求）：通了才落库；失败保留原来的链。
  const candidate: ChainEntry = { id };
  const probe = await probeChainEntry(candidate);
  if (!probe.ok) {
    const reason = (probe.error ?? '试连失败').slice(0, 80);
    await sendChainStatus(
      userid,
      `切换失败：${entryShort(candidate)} ${reason}；保留原来的链。`,
    );
    return;
  }

  await setActiveChain(next, Date.now(), userid);
  const missing = missingKeys(next);
  const lines = [`已切换：${describeHuman(next)}`];
  if (missing.length > 0) {
    lines.push(`未配 Key：${missing.join('、')}（跳过）`);
  }
  await sendChainStatus(userid, lines.join('\n'));
}

async function clearFallback(userid: string): Promise<void> {
  const chain = activeChain();
  if (chain.length <= 1) {
    await sendChainStatus(userid, '现在只有主模型，没有兜底。');
    return;
  }
  const next = chain.slice(0, 1);
  await setActiveChain(next, Date.now(), userid);
  await sendChainStatus(userid, `已去掉兜底：${describeHuman(next)}`);
}

/** 模板卡片按钮回调：非管理员静默忽略。 */
export async function handleChainCardEvent(msg: InboundMessage): Promise<void> {
  if (!isChainAdmin(msg.fromUserName)) return;
  await refreshChain().catch(() => {});
  const action = parseChainEventKey(msg.eventKey ?? '');

  try {
    switch (action.kind) {
      case 'status':
        await sendChainStatus(msg.fromUserName);
        return;
      case 'price':
        await sendWeComText(msg.fromUserName, priceTable());
        return;
      case 'pick':
        await sendPickCard(msg.fromUserName, action.slot);
        return;
      case 'set':
        await setSlot(msg.fromUserName, action.slot, action.id);
        return;
      case 'clear-fallback':
        await clearFallback(msg.fromUserName);
        return;
      case 'reset':
        await resetChain(msg.fromUserName);
        return;
      default:
        return;
    }
  } catch {
    await sendWeComText(msg.fromUserName, MODEL_CHAIN_FAILURE_REPLY).catch(() => {});
  }
}

// ---------------------------------------------------------------------------
// 自然语言入口
// ---------------------------------------------------------------------------

const IntentSchema = z.object({
  intent: z.enum(['status', 'price', 'set_primary', 'set_fallback', 'reset', 'other']),
  /** 管理员提到的厂商/模型/套餐原词；没提就是空串。 */
  target: z.string(),
});

export type ChainIntent = z.infer<typeof IntentSchema>;

/** 匹配用的归一化：小写、去掉全部空白。 */
function normalizeProfileText(text: string): string {
  return text.trim().toLowerCase().replace(/\s+/g, '');
}

/** 把「deepseek」「智谱的 flash」「claude」这类说法落到套餐 id。 */
export function resolveProfileId(target: string): string | null {
  const raw = normalizeProfileText(target);
  if (raw === '') return null;
  const profiles = Object.values(LLM_PROFILES);
  // 1) id 精确命中
  const byId = profiles.find((profile) => profile.id === raw);
  if (byId !== undefined) return byId.id;
  // 2) 模型名命中（glm-4.7-flash、deepseek-chat…）
  const byModel = profiles.find((profile) => raw.includes(normalizeProfileText(profile.model)));
  if (byModel !== undefined) return byModel.id;
  // 3) 短名/别名命中：全部来自套餐表数据（含 aliases），按最长命中优先，
  //    避免「智谱 lite」被「智谱」抢走、「openrouter nano」被「openrouter」抢走。
  const candidates: Array<{ id: string; key: string }> = [];
  for (const profile of profiles) {
    const short = normalizeProfileText(profile.short);
    if (short !== '') candidates.push({ id: profile.id, key: short });
    for (const alias of profile.aliases ?? []) {
      const key = normalizeProfileText(alias);
      if (key !== '') candidates.push({ id: profile.id, key });
    }
  }
  const hit = candidates
    .filter((candidate) => raw.includes(candidate.key))
    .sort((a, b) => b.key.length - a.key.length)[0];
  return hit?.id ?? null;
}

function buildIntentPrompt(text: string): string {
  const lines = [
    '你是 GitHub Trending Agent 的运维助手。判断管理员这句话是不是在说「服务端用的模型」',
    '（不是用户自己的 API Key/个人模型设置，那些算 other）。',
    '',
    `当前服务端模型链：${describeHuman(activeChain())}`,
    '可选套餐：',
    ...Object.values(LLM_PROFILES).map(
      (profile) => `- ${profile.id}（${profile.short}，模型 ${profile.model}，${profile.label}）`,
    ),
    '',
    'intent 只能是：',
    '- status：想知道现在用的什么模型',
    '- price：想了解各套餐的价格、免费额度或上下文大小',
    '- set_primary：想把主模型换成某个套餐',
    '- set_fallback：想设置或更换兜底模型',
    '- reset：想恢复默认',
    '- other：其它任何事情（搜索、收藏、订阅、个人模型设置等）',
    'target：如果提到具体厂商/模型/套餐，原样摘出关键词（如「deepseek」「智谱」）；没提就空串。',
    '',
    '管理员的消息：',
    `"""${text}"""`,
  ];
  return lines.join('\n');
}

/** 让模型理解管理员的话；失败/超时返回 null（调用方照常搜索）。 */
export async function interpretChainIntent(text: string): Promise<ChainIntent | null> {
  const result = await generateObjectSafe(IntentSchema, buildIntentPrompt(text), undefined, {
    // 互动路径等不起：8 秒没结论就当普通消息。
    timeoutMs: 8_000,
  });
  if (result === null) return null;
  return result;
}

/** 零模型兜底只认短消息：长句更可能是搜索，不能劫持。 */
const FAIL_SAFE_MAX_CHARS = 20;
const FAIL_SAFE_PRICE_WORDS = ['价格', '费用', '收费', '多少钱', '上下文', '免费'];
const FAIL_SAFE_STATUS_WORDS = ['模型', '套餐'];

/**
 * 所有模型都不可用时的兜底分类：意图模型失败后，管理员仍需要入口打开设置卡。
 *
 * 不是命令语法：只在「模型已经理解不了」时才生效，命中短消息里的固定词；
 * 普通消息（尤其超过 20 字的）不受影响，照常走搜索。
 */
export function classifyAdminModelFailSafe(
  text: string,
): 'status' | 'price' | null {
  const trimmed = text.trim().replace(/\s+/g, '');
  if (trimmed === '' || Array.from(trimmed).length > FAIL_SAFE_MAX_CHARS) return null;
  if (FAIL_SAFE_PRICE_WORDS.some((word) => trimmed.includes(word))) return 'price';
  if (FAIL_SAFE_STATUS_WORDS.some((word) => trimmed.includes(word))) return 'status';
  return null;
}

/** 意图模型失败后的零模型入口；返回 true 表示这句话已被兜底消费。 */
async function handleChainBootstrap(text: string, userid: string): Promise<boolean> {
  const action = classifyAdminModelFailSafe(text);
  if (action === null) return false;
  try {
    if (action === 'price') {
      await sendWeComText(
        userid,
        `模型理解暂时不可用，直接给你价格表。\n\n${priceTable()}`,
      );
    } else {
      await sendChainStatus(userid, '模型理解暂时不可用，直接给你设置卡。');
    }
    return true;
  } catch {
    await sendWeComText(userid, MODEL_CHAIN_FAILURE_REPLY).catch(() => {});
    return true;
  }
}

/**
 * 管理员的自然语言入口。返回 true 表示这句话已经被模型设置消费（已回复）；
 * 返回 false 表示不是模型意图或理解失败，调用方继续走搜索。
 */
export async function handleAdminChainIntent(text: string, userid: string): Promise<boolean> {
  if (!isChainAdmin(userid)) return false;
  let intent: ChainIntent | null;
  try {
    intent = await interpretChainIntent(text);
  } catch {
    return false;
  }
  if (intent === null) {
    // 模型全挂时意图解析必失败；给管理员留一个不依赖任何模型的设置入口。
    return handleChainBootstrap(text, userid);
  }
  if (intent.intent === 'other') return false;

  try {
    await refreshChain().catch(() => {});
    switch (intent.intent) {
      case 'status':
        await sendChainStatus(userid);
        return true;
      case 'price':
        await sendWeComText(userid, priceTable());
        return true;
      case 'reset':
        await resetChain(userid);
        return true;
      case 'set_primary':
      case 'set_fallback': {
        const slot = intent.intent === 'set_primary' ? 'primary' : 'fallback';
        const id = resolveProfileId(intent.target);
        if (id === null) {
          await sendPickCard(userid, slot, '你想换成哪一个？');
          return true;
        }
        await setSlot(userid, slot, id);
        return true;
      }
      default:
        return false;
    }
  } catch {
    await sendWeComText(userid, MODEL_CHAIN_FAILURE_REPLY).catch(() => {});
    return true;
  }
}
