import { z } from 'zod';

/**
 * 可选环境变量：未设置或空字符串都视为缺省（.env 中复制模板常出现 `KEY=`）。
 */
const optionalString = z.preprocess(
  (value) => (value === '' ? undefined : value),
  z.string().min(1).optional(),
);

/**
 * 只声明必填项和需要显式校验的可选项；用 looseObject 保留其它环境变量——
 * 套餐表的 keyEnvs（ZHIPU_API_KEY / OPENROUTER_API_KEY / DEEPSEEK_API_KEY /
 * AI_GATEWAY_API_KEY / ANTHROPIC_API_KEY 等）直接按名字读 env，
 * 新增厂商的 Key 只配环境变量即可，不必回来改这里。
 */
const envSchema = z.looseObject({
  // Neon Postgres（HTTP driver）
  NEON_DATABASE_URL: z.string().min(1),
  // LLM 提供商（anthropic | openai | deepseek | ali | mimo | zhipu | moonshot |
  // doubao | siliconflow | openrouter | gemini | ollama | opencode | vercel | custom）
  // 默认全免费：没配 LLM_PROFILE 时，按已配置的免费 Key 自动拼链
  // （ZHIPU_API_KEY → zhipu-flash → zhipu-lite；OPENROUTER_API_KEY → 两个 OpenRouter 免费档）；
  // 付费套餐只在显式配置或管理员切换后使用。
  // 注意：设置了 LLM_PROFILE 时，下面四项只作为「没配套餐」时的兼容回退。
  LLM_PROVIDER: z.string().min(1),
  LLM_API_KEY: z.string().min(1),
  LLM_MODEL: z.string().min(1),
  // 可选：覆盖/自定义 LLM endpoint（OpenAI 兼容协议）。custom 提供商必填。
  LLM_BASE_URL: optionalString,
  // 可选：服务端模型套餐链（见 src/agent/llm-profiles.ts）。
  // 形如 `zhipu-flash,zhipu-lite`（逗号/空格分隔，主在前）；
  // 单个套餐可用 `zhipu-flash=glm-4.5-flash` 临时覆盖模型。运行时还可由管理员
  // 发「套餐 …」写入 kv_cache 覆盖本变量（无需重新部署）。
  // 不设置时：按已配置的免费 Key 自动走默认免费链，否则回退旧路径。
  LLM_PROFILE: optionalString,
  // 各厂商 Key（ZHIPU_API_KEY / OPENROUTER_API_KEY / DEEPSEEK_API_KEY /
  // AI_GATEWAY_API_KEY / ANTHROPIC_API_KEY …）不在这里逐个声明：
  // LLM_PROFILES.keyEnvs 直接按名字读 env；缺哪个就跳过哪个套餐。
  // 企业微信自建应用
  WECOM_CORP_ID: z.string().min(1),
  WECOM_AGENT_ID: z.string().min(1),
  WECOM_SECRET: z.string().min(1),
  WECOM_CALLBACK_TOKEN: z.string().min(1),
  WECOM_CALLBACK_AES_KEY: z.string().min(1),
  // 可选：管理员 userid，用于失败告警推送
  WECOM_ADMIN_USERID: optionalString,
  // 可选：出站中转（message/send 经固定 IP 中转，规避企微白名单）。仅 message/send 走中转，gettoken 仍直连。
  WECOM_RELAY_URL: optionalString,
  WECOM_RELAY_SECRET: optionalString,
  // GitHub OAuth App
  GITHUB_CLIENT_ID: z.string().min(1),
  GITHUB_CLIENT_SECRET: z.string().min(1),
  GITHUB_OAUTH_REDIRECT_URI: z.string().min(1),
  // 可选：服务端 GitHub token，用于提高 API 限额
  GITHUB_TOKEN: optionalString,
  // 可选：仓库中文简介模式（默认 llm；off = 完全不调 LLM，全部走 description 截断，零 token）
  REPO_SUMMARY_MODE: optionalString,
  // 可选：邮箱备用通道（Resend）。未配置时邮箱入口显示「即将开放」，企微链路不受影响。
  RESEND_API_KEY: optionalString,
  EMAIL_FROM: optionalString,
  PUBLIC_BASE_URL: optionalString,
  // 可选：企微成员名额门控。显式 true/false 优先于成员数探测；
  // WECOM_MEMBER_LIMIT 默认 100（企业认证后按后台上限调整）。
  WECOM_ACCEPTING: optionalString,
  WECOM_MEMBER_LIMIT: optionalString,
  // 可选：落地页的两个引导二维码与显示名（未配置时回退文字指引）。
  WECOM_JOIN_QR_URL: optionalString,
  WECOM_PLUGIN_QR_URL: optionalString,
  WECOM_APP_NAME: optionalString,
  // 安全
  CRON_SECRET: z.string().min(1),
  TOKEN_ENCRYPT_KEY: z.string().min(1),
});

/**
 * Trending 抓取器覆盖的 per-language 榜单（URL slug，小写）。
 * 总榜（无语言过滤）单独抓取，语言哨兵值为 'all'。
 * URL 经 encodeURIComponent 编码（c++ → c%2B%2B、c# → c%23）；
 * 某语言榜 404 时沿用「告警并跳过」，不重试。
 */
export const SCRAPER_LANGUAGES = [
  'python',
  'typescript',
  'javascript',
  'go',
  'rust',
  'java',
  'c',
  'c++',
  'c#',
  'php',
  'ruby',
  'swift',
  'kotlin',
  'dart',
  'shell',
  'html',
  'css',
  'vue',
  'lua',
] as const;

export type Env = z.infer<typeof envSchema>;

/**
 * 校验并解析环境变量；缺少必填变量（或值为空字符串）时抛出含字段名的错误。
 */
export function loadEnv(raw: NodeJS.ProcessEnv): Env {
  const parsed = envSchema.safeParse(raw);
  if (!parsed.success) {
    const fields = parsed.error.issues
      .map((issue) => issue.path.join('.'))
      .join(', ');
    throw new Error(`Invalid environment variables: ${fields}`);
  }
  return parsed.data;
}

let cached: Env | undefined;

/**
 * 惰性单例：首次访问属性时才对 process.env 做校验并缓存，
 * 避免仅导入模块（如单元测试）即因缺 env 而抛错。
 */
export const env: Env = new Proxy({} as Env, {
  get(_target, prop) {
    cached ??= loadEnv(process.env);
    return cached[prop as keyof Env];
  },
});
