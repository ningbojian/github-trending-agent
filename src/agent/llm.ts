import { createAlibaba } from '@ai-sdk/alibaba';
import { createAnthropic } from '@ai-sdk/anthropic';
import { createDeepSeek } from '@ai-sdk/deepseek';
import { createOpenAI } from '@ai-sdk/openai';
import { createOpenAICompatible } from '@ai-sdk/openai-compatible';
import { generateObject, type LanguageModel } from 'ai';
import type { ZodSchema } from 'zod';
import { env } from '../config.js';
import { noteUsage } from '../obs/trace.js';
import { recordLlmFailure } from './llm-failure.js';
import {
  LLM_PROFILES,
  activeChain,
  ensureChainLoaded,
  type ChainEntry,
  type LlmProfile,
} from './llm-profiles.js';

/** env.LLM_PROVIDER 的合法取值。 */
const LLM_PROVIDERS = [
  'anthropic',
  'openai',
  'deepseek',
  'ali',
  'mimo',
  'zhipu',
  'moonshot',
  'doubao',
  'siliconflow',
  'openrouter',
  'gemini',
  'ollama',
  'opencode',
  'custom',
] as const;

/** 小米 MiMo 开放平台：Anthropic 兼容协议 endpoint。 */
const MIMO_BASE_URL = 'https://api.xiaomimimo.com/anthropic';

/**
 * OpenCode Go 订阅的推理网关（OpenAI 兼容 chat/completions）。
 * 按量付费（Console 余额）用同一客户端，只把 LLM_BASE_URL 指到
 * https://opencode.ai/inference/openai/v1 即可。
 */
const OPENCODE_GO_BASE_URL = 'https://opencode.ai/inference/go/openai/v1';

/**
 * OpenAI 兼容协议的常见厂商 endpoint（`LLM_BASE_URL` 可覆盖任意一家）。
 * 未列入的值一律视为未知提供商；`custom` 必须显式给 `LLM_BASE_URL`。
 */
const OPENAI_COMPATIBLE_BASE_URLS: Record<string, string | undefined> = {
  openai: undefined, // SDK 内置 https://api.openai.com/v1
  zhipu: 'https://open.bigmodel.cn/api/paas/v4', // 智谱 GLM
  moonshot: 'https://api.moonshot.cn/v1', // Kimi
  doubao: 'https://ark.cn-beijing.volces.com/api/v3', // 火山方舟
  siliconflow: 'https://api.siliconflow.cn/v1', // 硅基流动
  openrouter: 'https://openrouter.ai/api/v1',
  gemini: 'https://generativelanguage.googleapis.com/v1beta/openai',
  ollama: 'http://localhost:11434/v1', // 本地部署
  custom: undefined, // 由 LLM_BASE_URL 提供
};

/** baseURL 为空时不传该字段，保持各 SDK 的默认 endpoint。 */
function withBaseUrl(
  options: { apiKey: string },
  baseURL: string | undefined,
): { apiKey: string; baseURL?: string } {
  const trimmed = baseURL?.trim();
  return trimmed ? { ...options, baseURL: trimmed } : options;
}

/**
 * 按 env.LLM_PROVIDER 实例化对应提供商，返回 env.LLM_MODEL 的模型实例。
 * 未知提供商抛出含合法取值的错误；`custom` 缺 `LLM_BASE_URL` 时同样报错。
 */
export function llm(): LanguageModel {
  const raw = env.LLM_PROVIDER;
  const provider = raw.trim().toLowerCase();
  const apiKey = env.LLM_API_KEY;
  const modelId = env.LLM_MODEL;
  const baseURL = env.LLM_BASE_URL;

  switch (provider) {
    case 'anthropic':
      return createAnthropic(withBaseUrl({ apiKey }, baseURL))(modelId);
    case 'deepseek':
      // SDK 默认直连 api.deepseek.com；LLM_BASE_URL 用于区域端点/代理。
      return createDeepSeek(withBaseUrl({ apiKey }, baseURL))(modelId);
    case 'ali':
      // @ai-sdk/ali 在 npm 不存在；官方阿里云提供商包为 @ai-sdk/alibaba（导出 alibaba）。
      // SDK 默认走 dashscope-intl；大陆账号需用 LLM_BASE_URL 指到同区域端点。
      return createAlibaba(withBaseUrl({ apiKey }, baseURL))(modelId);
    case 'mimo':
      // 小米 MiMo 提供 Anthropic 兼容协议，复用 Anthropic 客户端并覆盖 baseURL。
      return createAnthropic({ apiKey, baseURL: baseURL ?? MIMO_BASE_URL })(modelId);
    case 'opencode':
      // 必须用 @ai-sdk/openai-compatible（也是官方为该网关标注的包），不能
      // 用 @ai-sdk/openai：后者的 chat 模型会把 generateObject 变成
      // response_format={type:'json_schema',strict:true}（OpenAI 专有的
      // Structured Outputs），而网关背后的 DeepSeek 等模型只认
      // {type:'json_object'}，收到 json_schema 直接 400 —— 表现为简介全部
      // 退化成英文截断。这里发出的才是最朴素的 chat/completions 请求。
      return createOpenAICompatible({
        name: 'opencode',
        apiKey,
        baseURL: baseURL?.trim() || OPENCODE_GO_BASE_URL,
        // OpenCode Go 要求带会话标识，否则 400 MissingSessionID。
        headers: { 'x-opencode-session': 'ghtrending-digest' },
      }).chatModel(modelId);
    default:
      break;
  }

  if (Object.prototype.hasOwnProperty.call(OPENAI_COMPATIBLE_BASE_URLS, provider)) {
    const endpoint = baseURL ?? OPENAI_COMPATIBLE_BASE_URLS[provider];
    if (provider === 'custom' && !endpoint?.trim()) {
      throw new Error(
        'LLM_PROVIDER="custom" requires LLM_BASE_URL (OpenAI-compatible endpoint, e.g. https://your-host/v1).',
      );
    }
    return createOpenAI(withBaseUrl({ apiKey }, endpoint))(modelId);
  }

  throw new Error(
    `Unknown LLM_PROVIDER "${raw}". Allowed providers: ${LLM_PROVIDERS.join(', ')}`,
  );
}

/**
 * 个别网关要求的额外请求头。
 *
 * OpenCode Go 没有 `x-opencode-session` 会直接 400 MissingSessionID——
 * 运营方分支早就加了，但用户自备 Key 的路径（试连 + 互动）漏了。
 * 只对 opencode.ai 加，避免把未知头塞给别的厂商。
 */
export function extraLlmHeaders(baseUrl: string): Record<string, string> {
  try {
    const host = new URL(baseUrl).hostname.toLowerCase();
    if (host === 'opencode.ai' || host.endsWith('.opencode.ai')) {
      return { 'x-opencode-session': 'ghtrending-user' };
    }
  } catch {
    // 非法 URL 交给校验层报错，这里不抛。
  }
  return {};
}

/** 一次调用尝试：日志里用 provider/model，构造失败则整条跳过。 */
interface LlmAttempt {
  provider: string;
  model: string;
  languageModel: LanguageModel;
}

/** 按 keyEnvs 顺序取第一个非空的 Key；都没配返回 null。 */
function profileApiKey(profile: LlmProfile): string | null {
  const bag = env as unknown as Record<string, string | undefined>;
  for (const name of profile.keyEnvs) {
    let value: string | undefined;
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

/**
 * 按套餐表实例化模型。
 *
 * 统一走 OpenAI 兼容的 chatModel（与 opencode 分支同一个理由：不能变成
 * OpenAI 专有的 json_schema Structured Outputs，否则 GLM/DeepSeek 直接 400）。
 */
function buildProfileModel(
  profile: LlmProfile,
  apiKey: string,
  modelId: string,
): LanguageModel {
  if (profile.api === 'anthropic') {
    return createAnthropic({ apiKey, baseURL: profile.baseUrl })(modelId);
  }
  const headers = extraLlmHeaders(profile.baseUrl);
  if (headers['x-opencode-session'] !== undefined) {
    headers['x-opencode-session'] = 'ghtrending-digest';
  }
  return createOpenAICompatible({
    name: profile.id,
    baseURL: profile.baseUrl,
    apiKey,
    headers,
  }).chatModel(modelId);
}

/**
 * 当前应尝试的模型序列：套餐链在前，旧的 env 配置作为最后的兼容退路。
 *
 * 空数组表示「一个都建不起来」（未知提供商、缺 Key 等），调用方直接返回
 * null——与旧实现「llm() 抛错 → 安全函数返回 null」的行为一致。
 */
function operatorAttempts(): LlmAttempt[] {
  const chain: ChainEntry[] = activeChain();
  if (chain.length === 0) {
    try {
      const { provider, model } = llmLabel();
      return [{ provider, model, languageModel: llm() }];
    } catch (err) {
      const { provider, model } = llmLabel();
      const message = redactKey(err instanceof Error ? err.message : String(err));
      console.error(`[llm] provider=${provider} model=${model} failed:`, message);
      return [];
    }
  }

  const attempts: LlmAttempt[] = [];
  for (const entry of chain) {
    const profile = LLM_PROFILES[entry.id];
    if (profile === undefined) {
      console.warn(`[llm] unknown profile "${entry.id}" skipped`);
      continue;
    }
    const apiKey = profileApiKey(profile);
    if (apiKey === null) {
      console.warn(
        `[llm] profile "${entry.id}" skipped: missing ${profile.keyEnvs.join(' / ')}`,
      );
      continue;
    }
    const modelId = entry.model?.trim() || profile.model;
    try {
      attempts.push({
        provider: entry.id,
        model: modelId,
        languageModel: buildProfileModel(profile, apiKey, modelId),
      });
    } catch (err) {
      console.error(
        `[llm] profile=${entry.id} model=${modelId} build failed:`,
        redactKey(err instanceof Error ? err.message : String(err), apiKey),
      );
    }
  }
  return attempts;
}

/** 用户自备 Key 的配置（与 agent/user-llm 的 UserLlmConfig 结构一致）。 */
export interface LlmOverride {
  baseUrl: string;
  model: string;
  apiKey: string;
}

/**
 * 谁付这笔账：
 * - operator：运营方 env.LLM_*（每日推送这类基础功能）
 * - user：用户自己的 Key（互动）
 * - none：不调模型（用户没配 Key → 规则解析 + 只读共享缓存）
 */
export type LlmChoice =
  | { kind: 'operator' }
  | { kind: 'user'; config: LlmOverride }
  | { kind: 'none' };

/**
 * 用给定配置建模型（用户自备 Key）。
 *
 * 统一走 OpenAI 兼容的 chatModel：用户填的是「OpenAI 兼容 endpoint」，
 * 用 .chatModel() 发出的才是最朴素的 /chat/completions —— 与 opencode
 * 分支同一个理由（不能变成 OpenAI 专有的 json_schema Structured Outputs，
 * 否则 DeepSeek / 智谱这类后端直接 400）。
 */
export function llmFor(config: LlmOverride): LanguageModel {
  return createOpenAICompatible({
    name: 'user',
    baseURL: config.baseUrl.trim(),
    apiKey: config.apiKey,
    headers: extraLlmHeaders(config.baseUrl),
  }).chatModel(config.model);
}

/**
 * 从模型或网络错误里抹掉疑似 Key。
 *
 * 两道：
 * 1. 已知的当前 Key 原值（用户 Key 不一定是 sk- 前缀，智谱是 id.secret 形态）；
 * 2. 通用的 `sk-` 长串，兜住「Key 不在手里但错误里带了别人的」。
 * 用户自己的 Key 绝不能出现在 Vercel 日志或 kv_cache 的 llm:last-error 里。
 */
export function redactKey(text: string, secret?: string): string {
  let out = text;
  const known = secret?.trim() ?? '';
  // 太短的串替换会误伤普通词（例如 "test"），只处理 8 位以上。
  if (known.length >= 8) out = out.split(known).join('***');
  return out.replace(/sk-[\w-]{8,}/g, 'sk-***');
}

/**
 * 读取当前的 provider/model 标签用于日志与诊断记录。
 *
 * env 是懒加载 Proxy：变量缺失/非法时**读取即抛**。这个读取既不能在
 * try 之外（会直接崩），也不能写在 catch 里（错误会二次抛出，把
 * 「失败返回 null」变成「失败冒泡」）—— 所以单独兜一层。
 */
function llmLabel(): { provider: string; model: string } {
  try {
    return { provider: env.LLM_PROVIDER, model: env.LLM_MODEL };
  } catch {
    return { provider: '<env-invalid>', model: '<env-invalid>' };
  }
}

/**
 * 单次生成的默认超时：摘要批量是 10 个仓库合并成一次调用，要留足余量。
 * 互动路径（解析搜索意图）另有更短的上限——见 parse-query.ts。
 */
export const DEFAULT_TIMEOUT_MS = 30_000;

/**
 * 同一次构建/批处理共享的熔断器：一次调用整条套餐链都失败后打开，
 * 后续调用直接返回 null，不再把「全链超时」按批次重复放大。
 */
export interface LlmCircuit {
  open: boolean;
}

export interface GenerateOptions {
  /** 覆盖默认超时（毫秒）。超时即中止请求，安全函数返回 null。 */
  timeoutMs?: number;
  /**
   * 整次调用（包含换下一个套餐）的绝对截止时间（epoch ms）。
   * 快照重建用它把「4 个套餐 × 30 秒」封顶为有限等待；截止后不再尝试备选。
   */
  deadlineMs?: number;
  /** 共享熔断器；打开时直接返回 null，不再发起请求。 */
  circuit?: LlmCircuit;
}

/**
 * 对 prompt 做结构化对象生成；SDK 抛错、返回对象未过 zod 校验、
 * 网络失败等任何失败均返回 null，绝不 reject。
 * 成功后打印用量（provider/model/输入输出 token，不含内容），便于在
 * Vercel 日志核对成本；失败时除日志外还写一条 6 小时的诊断记录到
 * kv_cache（`llm:last-error`），因为线上往往拿不到 Vercel 日志。
 *
 * 刻意关掉 SDK 的重试（默认 2 次）并加硬超时：这条链路上本就有一条
 * 「失败立刻走规则解析」的免费退路，重试只会把一次 3 秒的失败拖成十几秒，
 * 而用户那头看到的是「正在处理」迟迟不结束。
 *
 * 套餐链（见 llm-profiles.ts）里的备选就是「换一家再试一次」：每次尝试
 * 各自受 timeoutMs 约束，失败继续下一个；全部失败才记录并返回 null。
 * 用户自备 Key（override）仍然是单次调用，不进链。
 */
export async function generateObjectSafe<T>(
  schema: ZodSchema<T>,
  prompt: string,
  override?: LlmOverride,
  options: GenerateOptions = {},
): Promise<T | null> {
  if (options.circuit?.open) return null;
  const deadlineMs = options.deadlineMs;
  if (deadlineMs !== undefined && Date.now() >= deadlineMs) {
    // 已经过了构建截止时间：直接熔断，别再启动整条套餐链。
    if (options.circuit) options.circuit.open = true;
    return null;
  }

  // override 模式下不读运营方 env：用户的 Key 与 env 配置好坏无关。
  let attempts: LlmAttempt[];
  if (override !== undefined) {
    attempts = [
      { provider: 'user', model: override.model, languageModel: llmFor(override) },
    ];
  } else {
    // 冷启动先读一次库：管理员刚切的套餐要立刻生效，不能先用 env 旧值跑一轮。
    await ensureChainLoaded().catch(() => {});
    attempts = operatorAttempts();
  }

  if (attempts.length === 0) {
    const { provider, model } = llmLabel();
    await recordLlmFailure({
      provider,
      model,
      message: '没有可用的模型套餐：检查 LLM_PROFILE / LLM_PROVIDER 与对应的 API Key',
    });
    return null;
  }

  let lastMessage = '';
  let lastProvider = attempts[attempts.length - 1].provider;
  let lastModel = attempts[attempts.length - 1].model;
  for (let index = 0; index < attempts.length; index += 1) {
    const remainingMs =
      deadlineMs === undefined ? undefined : deadlineMs - Date.now();
    if (remainingMs !== undefined && remainingMs <= 0) {
      lastMessage = lastMessage || 'LLM deadline exceeded';
      break;
    }
    const attempt = attempts[index];
    lastProvider = attempt.provider;
    lastModel = attempt.model;
    const attemptTimeoutMs =
      remainingMs === undefined
        ? options.timeoutMs ?? DEFAULT_TIMEOUT_MS
        : Math.max(1, Math.min(options.timeoutMs ?? DEFAULT_TIMEOUT_MS, remainingMs));
    try {
      const result = await generateObject({
        model: attempt.languageModel,
        schema,
        prompt,
        maxRetries: 0,
        abortSignal: AbortSignal.timeout(attemptTimeoutMs),
      });
      const usage = result.usage as
        | {
            inputTokens?: number;
            outputTokens?: number;
            promptTokens?: number;
            completionTokens?: number;
          }
        | undefined;
      const inputTokens = usage?.inputTokens ?? usage?.promptTokens;
      const outputTokens = usage?.outputTokens ?? usage?.completionTokens;
      noteUsage(inputTokens, outputTokens);
      console.log(
        `[llm] provider=${attempt.provider} model=${attempt.model} ` +
          `input_tokens=${inputTokens ?? '?'} output_tokens=${outputTokens ?? '?'}`,
      );
      // SDK 已按 schema 校验；此处再 parse 一次以兜底（并保证返回类型为 T）。
      return schema.parse(result.object);
    } catch (err) {
      // 不打印内容，只打印原因：配置错（未知提供商、缺 baseURL）与鉴权/网络失败
      // 都不能静默——否则线上只会「一直没有中文简介」，无从排查。
      // 原因里可能带出用户自己的 Key（如 401 回显 Authorization），一律脱敏。
      lastMessage = redactKey(
        err instanceof Error ? err.message : String(err),
        override?.apiKey,
      );
      const hasNext = index < attempts.length - 1;
      console.error(
        `[llm] provider=${attempt.provider} model=${attempt.model} failed` +
          `${hasNext ? '（换下一个套餐）' : ''}:`,
        lastMessage,
      );
    }
  }

  if (options.circuit) options.circuit.open = true;
  await recordLlmFailure({
    provider: lastProvider,
    model: lastModel,
    message: lastMessage,
  });
  return null;
}
