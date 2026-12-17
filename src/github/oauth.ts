import { randomBytes } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { env } from '../config.js';
import { db } from '../db/client.js';
import { kvCache } from '../db/schema.js';
import { sendWeComText } from '../shared/wecom-api.js';
import type { InboundMessage } from '../shared/wecom-types.js';

/**
 * GitHub OAuth 绑定：
 * - buildAuthorizeUrl：拼授权链接（scope 固定 public_repo，最小权限）；
 *   state 用一次性随机 nonce（防绑定 CSRF），nonce → wecomUserid 映射存 kv_cache
 * - exchangeCode：code → access/refresh_token + expires_in → 拉取用户 login
 * - token 存储/续期见 src/github/token.ts（AES-256-GCM 加密 v2 JSON 信封，
 *   含 refresh token 与过期时间，到期前自动续期）
 *   （独立实现，不复用 WeCom 的 WXBizMsgCrypt——其格式与企业微信协议绑定）
 * - bindHandler：「绑定」消息 → 回复授权链接
 */

/** 授权范围：仅 public_repo（Global Constraint：最小权限，够 star 仓库即可）。 */
export const OAUTH_SCOPE = 'public_repo';

/** kv_cache 中 OAuth state 行的 key 前缀。 */
export const OAUTH_STATE_PREFIX = 'oauth_state_';

/** OAuth state nonce 的有效期（10 分钟）。 */
export const OAUTH_STATE_TTL_MS = 10 * 60 * 1000;

// ---------------------------------------------------------------------------
// 授权链接
// ---------------------------------------------------------------------------

export interface AuthorizeOptions {
  /** 授权完成后要回到的站内路径（如面板收藏页）。只接受同站绝对路径。 */
  returnPath?: string;
}

/**
 * 只允许站内绝对路径：挡掉 `//evil.com`、协议头与换行。
 * state 存在服务端，但不能假设写入方永远可信——回调时仍按不可信输入校验。
 */
export function safeReturnPath(value: unknown): string | null {
  if (typeof value !== 'string' || value === '') return null;
  if (!value.startsWith('/') || value.startsWith('//')) return null;
  if (/[\r\n\\]/.test(value)) return null;
  return value;
}

/**
 * 拼 GitHub OAuth 授权链接。
 * state 不再直接携带企业微信 userid（可被伪造/重放）：改为 16 字节随机
 * nonce（32 位 hex），nonce → { wecomUserid, returnPath? } 映射写入 kv_cache
 * （10 分钟过期、回调一次性消费），回调时凭 nonce 定位订阅者。
 */
export async function buildAuthorizeUrl(
  wecomUserid: string,
  options: AuthorizeOptions = {},
): Promise<string> {
  const nonce = randomBytes(16).toString('hex');
  const returnPath = safeReturnPath(options.returnPath);
  await db()
    .insert(kvCache)
    .values({
      key: `${OAUTH_STATE_PREFIX}${nonce}`,
      value: returnPath === null ? { wecomUserid } : { wecomUserid, returnPath },
      expiresAt: new Date(Date.now() + OAUTH_STATE_TTL_MS),
    });
  const params = new URLSearchParams({
    client_id: env.GITHUB_CLIENT_ID,
    redirect_uri: env.GITHUB_OAUTH_REDIRECT_URI,
    scope: OAUTH_SCOPE,
    state: nonce,
  });
  return `https://github.com/login/oauth/authorize?${params.toString()}`;
}

// ---------------------------------------------------------------------------
// code 换 token
// ---------------------------------------------------------------------------

interface TokenResponse {
  access_token?: string;
  refresh_token?: string;
  expires_in?: number;
  refresh_token_expires_in?: number;
  error?: string;
  error_description?: string;
}

interface GithubUser {
  login?: string;
}

export interface GithubTokens {
  login: string;
  /** 兼容旧调用方的 access token 别名（与 accessToken 同值）。 */
  token: string;
  accessToken: string;
  refreshToken: string | null;
  /** epoch 毫秒；响应未给 expires_in 时为 null。 */
  expiresAt: number | null;
  refreshTokenExpiresAt: number | null;
}

function epochFromSeconds(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    return null;
  }
  const expiresAt = Date.now() + value * 1000;
  return Number.isFinite(expiresAt) ? expiresAt : null;
}

/**
 * 用授权 code 换取 access_token（及开启 Token expiration 后的 refresh token），
 * 并拉取用户 login。
 * HTTP 非 2xx、响应缺 access_token、拉 user 失败均抛错（由调用方兜住转错误页）。
 */
export async function exchangeCode(code: string): Promise<GithubTokens> {
  const res = await fetch('https://github.com/login/oauth/access_token', {
    method: 'POST',
    headers: {
      accept: 'application/json',
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      client_id: env.GITHUB_CLIENT_ID,
      client_secret: env.GITHUB_CLIENT_SECRET,
      code,
      redirect_uri: env.GITHUB_OAUTH_REDIRECT_URI,
    }),
  });
  if (!res.ok) {
    throw new Error(`github token exchange HTTP ${res.status}`);
  }
  const body = (await res.json()) as TokenResponse;
  if (!body.access_token) {
    throw new Error(
      `github token exchange failed: ${body.error ?? body.error_description ?? 'missing access_token'}`,
    );
  }
  const token = body.access_token;

  const userRes = await fetch('https://api.github.com/user', {
    headers: {
      accept: 'application/vnd.github+json',
      authorization: `Bearer ${token}`,
    },
  });
  if (!userRes.ok) {
    throw new Error(`github user fetch HTTP ${userRes.status}`);
  }
  const user = (await userRes.json()) as GithubUser;
  if (!user.login) {
    throw new Error('github user fetch: missing login');
  }
  const refreshToken =
    typeof body.refresh_token === 'string' && body.refresh_token !== ''
      ? body.refresh_token
      : null;
  return {
    login: user.login,
    token,
    accessToken: token,
    refreshToken,
    expiresAt: epochFromSeconds(body.expires_in),
    refreshTokenExpiresAt: epochFromSeconds(body.refresh_token_expires_in),
  };
}

// ---------------------------------------------------------------------------
// token 加解密：实现已抽到 src/crypto/secret.ts（LLM Key 也用它），
// 这里原样转出，保持既有导入路径不变。
// ---------------------------------------------------------------------------

export { decryptSecret, encryptSecret } from '../crypto/secret.js';

// ---------------------------------------------------------------------------
// bindHandler
// ---------------------------------------------------------------------------

/** 「绑定」回复的固定前缀（全中文交互文案）。 */
export const BIND_REPLY_PREFIX =
  '请点击以下链接完成 GitHub 授权（授权范围仅 public_repo，用于帮你 star 仓库）：';

/** 「绑定」回复的固定尾句。 */
export const BIND_REPLY_SUFFIX = '授权完成后，回到企业微信发送「我的收藏」即可测试。';

/**
 * 绑定 handler：回复带一次性 nonce state 的 GitHub 授权链接
 * （nonce → 发送者 userid 映射落 kv_cache，回调时校验并消费）。
 * 由 router 在模块作用域注册（content 精确等于「绑定」才命中）。
 */
export async function bindHandler(msg: InboundMessage): Promise<void> {
  const url = await buildAuthorizeUrl(msg.fromUserName);
  await sendWeComText(
    msg.fromUserName,
    `${BIND_REPLY_PREFIX}\n${url}\n${BIND_REPLY_SUFFIX}`,
  );
}
