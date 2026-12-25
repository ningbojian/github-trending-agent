import { eq } from 'drizzle-orm';
import { db } from '../db/client.js';
import { kvCache } from '../db/schema.js';
import { env } from '../config.js';

/**
 * 服务端模型「套餐」：把「用哪家、哪个模型、哪把 Key」从代码分支里抽出来。
 *
 * 三层：
 * 1. 声明层 `LLM_PROFILES`——新增厂商/促销模型只改这张表（`aliases` 管自然
 *    语言叫法、`headers` 管网关要求；协议只认 `api` 两种：OpenAI 兼容的
 *    chat/completions 与 Anthropic，共用一个适配器）；厂商 Key 直接从环境变量
 *    按 `keyEnvs` 读，不用再往 config.ts 加字段；
 * 2. 选择层——`LLM_PROFILE` 环境变量给默认主备链，运营中还可以由管理员发
 *    「套餐 …」把链写进 kv_cache（无需重新部署，最多 60 秒生效）；切换前由
 *    llm.ts 的 probeChainEntry 先试连，失败不落库、保留旧链；
 * 3. 运行层（在 llm.ts）——主套餐失败（429/5xx/超时）自动换下一个，记
 *    `llm:last-error`。
 *
 * 这里只管「有哪些套餐 / 当前选中哪些」，不负责实例化模型（避免与 llm.ts
 * 形成循环依赖）。
 */

export type LlmProfileApi = 'openai' | 'anthropic';

export interface LlmProfile {
  id: string;
  /** 企微/日志里的中文短名。 */
  label: string;
  /** 卡片按钮上的两三个字（企微按钮文案上限 10 字）。 */
  short: string;
  api: LlmProfileApi;
  baseUrl: string;
  model: string;
  /** 按顺序取第一个有值的环境变量；方便沿用旧的 LLM_API_KEY。 */
  keyEnvs: string[];
  /** 上下文窗口（千 token）；状态卡与问价表都读这里。 */
  contextK: number;
  /** 价格口径（一行内说得完）；详细说明放 note。 */
  priceNote: string;
  /** 免费档：没配 LLM_PROFILE 时默认链只挑免费套餐。 */
  free: boolean;
  note?: string;
  /** 管理员「换成 xxx」时的别名（不区分大小写、忽略空格）；按最长命中优先。 */
  aliases?: string[];
  /** 适配器额外请求头（个别网关要求，例如 session 头）；绝大多数套餐不需要。 */
  headers?: Record<string, string>;
}

/** 价格读数日期：厂商调价后改这里，问价表会跟着显示。 */
export const PRICE_AS_OF = '2026-12';

/** 1000 → 1M，200 → 200K。 */
export function formatContextK(contextK: number): string {
  return contextK >= 1000 ? `${contextK / 1000}M` : `${contextK}K`;
}

/**
 * 内置套餐表。
 *
 * 只放「确定能调通」的条目；厂商换活动时，管理员可以直接用
 * 「套餐 zhipu-flash=glm-4.5-flash」临时换模型，不必等发版。
 * 新厂商如果是 OpenAI 兼容协议，加一条即可：写清 `api` / `baseUrl` / `model` /
 * `keyEnvs`（Key 按环境变量名直接读，不用改 config.ts）；非 OpenAI 兼容协议
 * 才需要改 llm.ts 的适配器。`aliases` 让管理员的自然语言叫法自动生效。
 */
export const LLM_PROFILES: Record<string, LlmProfile> = {
  'zhipu-flash': {
    id: 'zhipu-flash',
    label: '智谱 GLM-4.7-Flash（免费）',
    short: '智谱',
    api: 'openai',
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    model: 'glm-4.7-flash',
    keyEnvs: ['ZHIPU_API_KEY'],
    contextK: 200,
    priceNote: '免费（单并发）',
    free: true,
    note: '200K 上下文；免费档单并发，高峰期可能排队',
    aliases: ['glm', 'bigmodel'],
  },
  'zhipu-lite': {
    id: 'zhipu-lite',
    label: '智谱 GLM-4.5-Flash（免费）',
    short: '智谱 Lite',
    api: 'openai',
    baseUrl: 'https://open.bigmodel.cn/api/paas/v4',
    model: 'glm-4.5-flash',
    keyEnvs: ['ZHIPU_API_KEY'],
    contextK: 128,
    priceNote: '免费',
    free: true,
    note: '128K 上下文；免费档单并发',
    aliases: ['glmlite', 'glm-lite'],
  },
  'openrouter-nemotron-super': {
    id: 'openrouter-nemotron-super',
    label: 'OpenRouter Nemotron 3.5 Super VL（免费）',
    short: 'OR Super',
    api: 'openai',
    baseUrl: 'https://openrouter.ai/api/v1',
    model: 'nvidia/nemotron-3.5-super-vl:free',
    keyEnvs: ['OPENROUTER_API_KEY'],
    contextK: 1000,
    priceNote: '免费（50 次/天）',
    free: true,
    note: '1M 上下文；OpenRouter 免费池共享，可能被上游 429；8 条约 20 秒',
    aliases: ['openrouter', 'nemotron'],
  },
  'openrouter-nemotron-nano': {
    id: 'openrouter-nemotron-nano',
    label: 'OpenRouter Nemotron 3 Nano Omni（免费）',
    short: 'OR Nano',
    api: 'openai',
    baseUrl: 'https://openrouter.ai/api/v1',
    model: 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free',
    keyEnvs: ['OPENROUTER_API_KEY'],
    contextK: 256,
    priceNote: '免费（50 次/天）',
    free: true,
    note: '256K 上下文；单条更快，8 条约 25 秒，注意 30 秒超时',
    // 带「nano」的长别名要压过 super 的 `openrouter`（最长命中优先）。
    aliases: ['nano', 'nemotron nano', 'nemotron-nano', 'openrouter nano', 'openrouter-nano'],
  },
  'deepseek-chat': {
    // id 沿用旧名，避免已经写进 LLM_PROFILE / kv 的链失效；
    // 官方 2026-07-24 已下线 deepseek-chat 这个模型名，现役模型是 deepseek-flash。
    id: 'deepseek-chat',
    label: 'DeepSeek Flash（按量）',
    short: 'DeepSeek',
    api: 'openai',
    baseUrl: 'https://api.deepseek.com',
    model: 'deepseek-flash',
    keyEnvs: ['DEEPSEEK_API_KEY'],
    contextK: 1000,
    priceNote: '闲时 $0.15/$0.60 每 1M',
    free: false,
    note: '忙时价格翻倍；缓存命中更便宜',
    aliases: ['深度求索', 'ds'],
  },
  'vercel': {
    id: 'vercel',
    label: 'Vercel AI Gateway（Token Pass）',
    short: 'Vercel',
    api: 'openai',
    baseUrl: 'https://ai-gateway.vercel.sh/v1',
    // Token Pass 的 featured 模型；别名会跟随最新快照（当前指向 -1214）。
    model: 'deepseek/deepseek-v4.1-flash',
    // 兼容上线前的部署：只有 LLM_API_KEY 也能继续用。
    keyEnvs: ['AI_GATEWAY_API_KEY', 'LLM_API_KEY'],
    contextK: 1000,
    priceNote: 'Token Pass $5/月（含 $100 额度）',
    free: false,
    note: 'featured 模型按官网价扣订阅额度；5 小时窗口最多用 20%，超出走团队 AI Gateway 余额',
    aliases: ['tokenpass', 'gateway'],
  },
  'anthropic-sonnet': {
    id: 'anthropic-sonnet',
    label: 'Claude Sonnet（按量）',
    short: 'Claude',
    api: 'anthropic',
    baseUrl: 'https://api.anthropic.com',
    model: 'claude-sonnet-4-6',
    keyEnvs: ['ANTHROPIC_API_KEY'],
    contextK: 1000,
    priceNote: '按量（官网价）',
    free: false,
    note: '价格随官网调整',
    aliases: ['sonnet'],
  },
};

/** 一条链上的一个选择：套餐 id，可临时覆盖模型。 */
export interface ChainEntry {
  id: string;
  model?: string;
}

const CHAIN_KEY = 'llm:chain:v1';
/** 进程内缓存：管理员切换后，别的实例最多 60 秒跟上。 */
const CACHE_TTL_MS = 60_000;
/** 一条链最多几个备选，防止误输入把每轮调用放大。 */
const MAX_CHAIN = 5;

interface CacheState {
  entries: ChainEntry[];
  fetchedAt: number;
}

let cache: CacheState | null = null;
let refreshing: Promise<void> | null = null;

/** 解析 `id` / `id=model` 串（逗号、中文逗号、空格均可）。 */
export function parseChain(text: string | undefined): ChainEntry[] {
  return (text ?? '')
    .split(/[,，\s]+/)
    .map((token) => token.trim())
    .filter((token) => token !== '')
    .slice(0, MAX_CHAIN)
    .map((token) => {
      const at = token.indexOf('=');
      const id = (at < 0 ? token : token.slice(0, at)).trim().toLowerCase();
      const model = at < 0 ? '' : token.slice(at + 1).trim();
      return model === '' ? { id } : { id, model };
    })
    .filter((entry) => entry.id !== '');
}

/** 环境变量里的默认链；没配就是空数组（表示走旧的 LLM_PROVIDER 路径）。 */
export function envChain(): ChainEntry[] {
  try {
    return parseChain(env.LLM_PROFILE);
  } catch {
    return [];
  }
}

/**
 * 一个 LLM_PROFILE 都没配时的默认免费链：智谱两个免费档 + OpenRouter 两个免费档。
 *
 * 只保留配置了对应免费 Key 的套餐——否则返回空链，继续走 LLM_PROVIDER 旧路径，
 * 不会让只配了 LLM_API_KEY 的老部署突然一个模型都建不起来。
 * 想换付费模型仍可设 LLM_PROFILE 或在企微里切，默认不烧按量套餐。
 */
export const DEFAULT_CHAIN: ChainEntry[] = [
  { id: 'zhipu-flash' },
  { id: 'zhipu-lite' },
  { id: 'openrouter-nemotron-super' },
  { id: 'openrouter-nemotron-nano' },
];

/**
 * 按 keyEnvs 顺序取第一个非空的 Key；都没配返回 null。
 *
 * 直接读 `env`（config.ts 的 schema 用 looseObject，未逐个声明的环境变量
 * 也会保留），所以新增厂商的 Key 只要在环境变量里配上就能读到，不用改 config.ts。
 */
export function profileApiKey(profile: Pick<LlmProfile, 'keyEnvs'>): string | null {
  const bag = env as unknown as Record<string, unknown>;
  for (const name of profile.keyEnvs) {
    let value: unknown;
    try {
      value = bag[name];
    } catch {
      // env 是懒加载 Proxy：某个变量非法时读取会抛；换下一个候选。
      continue;
    }
    if (typeof value === 'string' && value.trim() !== '') return value.trim();
  }
  return null;
}

/** 套餐是否至少配了一把 Key（运行时据此跳过缺 Key 的套餐）。 */
export function hasProfileKey(profile: Pick<LlmProfile, 'keyEnvs'>): boolean {
  return profileApiKey(profile) !== null;
}

/** 实际使用的默认链：显式 LLM_PROFILE 优先，其次「有 Key 的免费套餐」。 */
export function defaultChain(): ChainEntry[] {
  const configured = envChain();
  if (configured.length > 0) return configured;
  return DEFAULT_CHAIN.filter((entry) => {
    const profile = LLM_PROFILES[entry.id];
    return profile !== undefined && profile.free && hasProfileKey(profile);
  });
}

function isEntry(value: unknown): value is ChainEntry {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.id === 'string' &&
    v.id !== '' &&
    (v.model === undefined || typeof v.model === 'string')
  );
}

/** 读库里的链；格式不对当没配。 */
function readStored(value: unknown): ChainEntry[] | null {
  if (typeof value !== 'object' || value === null) return null;
  const entries = (value as { entries?: unknown }).entries;
  if (!Array.isArray(entries)) return null;
  const cleaned = entries.filter(isEntry).slice(0, MAX_CHAIN);
  return cleaned.length > 0 ? cleaned : null;
}

/**
 * 当前生效的链（同步，供 llm() 使用）。
 *
 * 冷启动先用环境变量；同时后台刷新一次库。缓存过期时先用旧值、
 * 顺带刷新（stale-while-revalidate），保证调用方永远不用等 DB。
 */
export function activeChain(now: number = Date.now()): ChainEntry[] {
  if (cache !== null) {
    if (now - cache.fetchedAt >= CACHE_TTL_MS) {
      void refreshChain(now).catch(() => {});
    }
    return cache.entries;
  }
  void refreshChain(now).catch(() => {});
  return defaultChain();
}

/** 从 kv_cache 刷新当前链；失败保留旧缓存（没有就用环境变量）。 */
export async function refreshChain(now: number = Date.now()): Promise<void> {
  if (refreshing !== null) return refreshing;
  refreshing = (async () => {
    try {
      const [row] = await db()
        .select({ value: kvCache.value, expiresAt: kvCache.expiresAt })
        .from(kvCache)
        .where(eq(kvCache.key, CHAIN_KEY))
        .limit(1);
      const stored = row ? readStored(row.value) : null;
      cache = { entries: stored ?? defaultChain(), fetchedAt: now };
    } finally {
      refreshing = null;
    }
  })();
  return refreshing;
}

/**
 * 冷启动/首次调用前把链读进来。
 *
 * 管理员切换后，新实例的第一次模型调用必须用库里的链，而不是环境变量
 * 里的旧值——否则「切了却还烧旧套餐」会很难解释。只读一次 DB，之后走缓存。
 */
export async function ensureChainLoaded(now: number = Date.now()): Promise<void> {
  if (cache !== null) return;
  await refreshChain(now);
}

/** 管理员切换套餐：先落库，再立刻更新本实例缓存。 */
export async function setActiveChain(
  entries: ChainEntry[],
  now: number = Date.now(),
  by?: string,
): Promise<void> {
  const cleaned = entries.filter(isEntry).slice(0, MAX_CHAIN);
  await db()
    .insert(kvCache)
    .values({
      key: CHAIN_KEY,
      value: { entries: cleaned, by: by ?? 'admin', at: new Date(now).toISOString() },
      // 套餐是长期配置：给 10 年，避免被清理任务当临时缓存删掉。
      expiresAt: new Date(now + 10 * 365 * 24 * 60 * 60 * 1000),
    })
    .onConflictDoUpdate({
      target: kvCache.key,
      set: {
        value: { entries: cleaned, by: by ?? 'admin', at: new Date(now).toISOString() },
        expiresAt: new Date(now + 10 * 365 * 24 * 60 * 60 * 1000),
      },
    });
  cache = { entries: cleaned, fetchedAt: now };
}

/** 清掉库里的覆盖，回到环境变量链。 */
export async function clearActiveChain(now: number = Date.now()): Promise<void> {
  await db().delete(kvCache).where(eq(kvCache.key, CHAIN_KEY));
  cache = { entries: defaultChain(), fetchedAt: now };
}

/** 测试隔离/排查用：丢掉进程内缓存，下次调用重新读库。 */
export function resetChainCache(): void {
  cache = null;
}

/** 「zhipu-flash(glm-4.7-flash) → deepseek-chat」这种可读描述。 */
export function describeChain(entries: ChainEntry[]): string {
  return entries.length === 0
    ? '未设置（沿用 LLM_PROVIDER）'
    : entries.map((entry) => `${entry.id}${entry.model ? `(${entry.model})` : ''}`).join(' → ');
}

/** 套餐短名；不在表里的临时 id 原样返回。 */
export function profileShort(id: string): string {
  return LLM_PROFILES[id]?.short ?? id;
}

/** 链里一环的自然说法，例如「智谱」「DeepSeek（临时用别的模型时带模型名）」。 */
export function entryShort(entry: ChainEntry): string {
  const profile = LLM_PROFILES[entry.id];
  const name = profile?.short ?? entry.id;
  const model = entry.model ?? profile?.model;
  return model ? `${name} ${model}` : name;
}
