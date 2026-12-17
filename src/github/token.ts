import { and, eq } from 'drizzle-orm';
import { env } from '../config.js';
import { decryptSecret, encryptSecret } from '../crypto/secret.js';
import { db } from '../db/client.js';
import { subscribers } from '../db/schema.js';

/**
 * GitHub OAuth token 存储与自动续期。
 *
 * GitHub OAuth App 开启 Token expiration 后，access token 8 小时过期，
 * 授权码/刷新响应同时下发 refresh token（约 6 个月、每次刷新轮换）。
 * 旧版本只保存 access token，用户每隔几小时就被迫重新「绑定」。
 *
 * 存储格式（仍写 subscribers.github_token_enc 单列，兼容旧密文）：
 * - 新绑定：密文解密后是 JSON 信封
 *   { v: 2, accessToken, refreshToken, expiresAt, refreshTokenExpiresAt }
 *   （expiresAt / refreshTokenExpiresAt 为 epoch 毫秒）
 * - 历史绑定：密文解密后是裸 token 字符串，按 legacy 只读兼容；
 *   没有刷新凭据，到期/401 后引导用户重新绑定即可升级到信封。
 *
 * 并发安全：刷新后写回时用条件 UPDATE（wecom_userid + 旧密文相等）抢占，
 * 抢不到（并发请求先写成功）就重读新密文并使用胜者的 token，
 * 避免两个并发刷新互相覆盖 refresh token 导致绑定失效。
 */

export const GITHUB_TOKEN_ENVELOPE_VERSION = 2;
/** 提前 5 分钟刷新，留出网络与函数执行余量。 */
export const GITHUB_TOKEN_REFRESH_LEEWAY_MS = 5 * 60 * 1000;
const REFRESH_TIMEOUT_MS = 8_000;
const GITHUB_ACCESS_TOKEN_ENDPOINT =
  'https://github.com/login/oauth/access_token';

export interface GithubTokenData {
  accessToken: string;
  refreshToken: string | null;
  expiresAt: number | null;
  refreshTokenExpiresAt: number | null;
}

export interface ParsedGithubToken extends GithubTokenData {
  kind: 'legacy' | 'envelope';
}

export type ResolvedGithubAuth =
  | { kind: 'unbound' }
  | { kind: 'expired' }
  | { kind: 'ok'; token: string; login: string | null };

function warnError(scope: string, err: unknown): void {
  const raw = err instanceof Error ? err.message : String(err);
  // 只保留首行：Drizzle 查询错误可能在后续行带 params（含密文），不写日志。
  const firstLine = raw.split(/\r?\n/, 1)[0] ?? 'unknown';
  console.warn(`[github-token] ${scope}: ${firstLine || 'unknown'}`);
}

function nonEmptyString(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null;
}

function finiteNumber(value: unknown): number | null {
  return typeof value === 'number' && Number.isFinite(value) ? value : null;
}

function expiryFromSeconds(value: unknown, now: number): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) {
    return null;
  }
  return now + value * 1000;
}

/** 把 token 数据编码成 v2 JSON 信封（再由 encryptSecret 加密入库）。 */
export function encodeGithubToken(data: GithubTokenData): string {
  return JSON.stringify({
    v: GITHUB_TOKEN_ENVELOPE_VERSION,
    accessToken: data.accessToken,
    refreshToken: data.refreshToken ?? null,
    expiresAt: data.expiresAt ?? null,
    refreshTokenExpiresAt: data.refreshTokenExpiresAt ?? null,
  });
}

/** 编码 + AES-256-GCM 加密，结果存 subscribers.github_token_enc。 */
export function encryptGithubToken(data: GithubTokenData): string {
  return encryptSecret(encodeGithubToken(data));
}

/**
 * 解析解密后的明文：JSON v2 信封或历史裸 token。
 * 畸形信封抛错（由 resolveGithubToken 归类为 expired）。
 */
export function parseGithubTokenPlain(plain: string): ParsedGithubToken {
  if (plain.trim() === '') {
    throw new Error('empty github token payload');
  }
  if (plain.trimStart().startsWith('{')) {
    let raw: unknown;
    try {
      raw = JSON.parse(plain);
    } catch {
      throw new Error('invalid github token envelope');
    }
    if (typeof raw !== 'object' || raw === null) {
      throw new Error('invalid github token envelope');
    }
    const obj = raw as Record<string, unknown>;
    if (obj.v !== GITHUB_TOKEN_ENVELOPE_VERSION) {
      throw new Error('unsupported github token envelope');
    }
    const accessToken = nonEmptyString(obj.accessToken);
    if (accessToken === null) {
      throw new Error('invalid github token envelope: missing accessToken');
    }
    return {
      kind: 'envelope',
      accessToken,
      refreshToken: nonEmptyString(obj.refreshToken),
      expiresAt: finiteNumber(obj.expiresAt),
      refreshTokenExpiresAt: finiteNumber(obj.refreshTokenExpiresAt),
    };
  }
  return {
    kind: 'legacy',
    accessToken: plain,
    refreshToken: null,
    expiresAt: null,
    refreshTokenExpiresAt: null,
  };
}

interface RefreshTokenResponse {
  access_token?: unknown;
  refresh_token?: unknown;
  expires_in?: unknown;
  refresh_token_expires_in?: unknown;
  error?: unknown;
  error_description?: unknown;
}

/**
 * 调 GitHub refresh_token 换新 access token。失败返回 null（不抛）：
 * 日志只写 HTTP 状态 / error code，绝不打印 refresh/access token。
 */
export async function refreshGithubAccessToken(
  current: ParsedGithubToken,
  now: number = Date.now(),
): Promise<GithubTokenData | null> {
  if (!current.refreshToken) return null;
  try {
    const res = await fetch(GITHUB_ACCESS_TOKEN_ENDPOINT, {
      method: 'POST',
      headers: {
        accept: 'application/json',
        'content-type': 'application/json',
      },
      body: JSON.stringify({
        client_id: env.GITHUB_CLIENT_ID,
        client_secret: env.GITHUB_CLIENT_SECRET,
        grant_type: 'refresh_token',
        refresh_token: current.refreshToken,
      }),
      signal: AbortSignal.timeout(REFRESH_TIMEOUT_MS),
    });
    if (!res.ok) {
      console.warn(`[github-token] refresh HTTP ${res.status}`);
      return null;
    }
    const body = (await res.json()) as RefreshTokenResponse;
    const accessToken = nonEmptyString(body.access_token);
    if (accessToken === null) {
      const reason =
        nonEmptyString(body.error) ??
        nonEmptyString(body.error_description) ??
        'missing access_token';
      console.warn(`[github-token] refresh failed: ${reason}`);
      return null;
    }
    const rotated = nonEmptyString(body.refresh_token);
    return {
      accessToken,
      refreshToken: rotated ?? current.refreshToken,
      expiresAt: expiryFromSeconds(body.expires_in, now),
      refreshTokenExpiresAt: rotated
        ? expiryFromSeconds(body.refresh_token_expires_in, now)
        : current.refreshTokenExpiresAt,
    };
  } catch (err) {
    warnError('refresh error', err);
    return null;
  }
}

function usableOrExpired(
  parsed: ParsedGithubToken,
  login: string | null,
  now: number,
): ResolvedGithubAuth {
  if (parsed.expiresAt === null || parsed.expiresAt > now) {
    return { kind: 'ok', token: parsed.accessToken, login };
  }
  return { kind: 'expired' };
}

/**
 * 统一解析绑定凭据：解密 → 判断是否需要刷新 → 条件写回 → 返回可用 access token。
 *
 * 规则：
 * - legacy 裸 token / 无 expiresAt：按可用返回（历史绑定未升级前继续可用）。
 * - 距过期 ≤ 5 分钟：主动用 refresh token 换新；
 *   刷新成功但版本竞争输了 → 重读新密文用胜者的 token；
 *   刷新失败但 access token 仍未过期 → 继续用旧 token（不把用户踢下线）；
 *   刷新失败且已过期（或 refresh token 过期/缺失）→ expired。
 * - 解密失败（密文损坏/密钥轮换）→ expired。
 */
export async function resolveGithubToken(
  wecomUserid: string,
  tokenEnc: string,
  login: string | null,
  nowMs: number = Date.now(),
  attempt = 0,
): Promise<ResolvedGithubAuth> {
  let parsed: ParsedGithubToken;
  try {
    parsed = parseGithubTokenPlain(decryptSecret(tokenEnc));
  } catch (err) {
    warnError('decrypt failed', err);
    return { kind: 'expired' };
  }

  const needsRefresh =
    parsed.kind === 'envelope' &&
    parsed.expiresAt !== null &&
    parsed.expiresAt - nowMs <= GITHUB_TOKEN_REFRESH_LEEWAY_MS;
  if (!needsRefresh) {
    return usableOrExpired(parsed, login, nowMs);
  }

  const accessUsable = parsed.expiresAt !== null && parsed.expiresAt > nowMs;
  if (!parsed.refreshToken) {
    return accessUsable
      ? { kind: 'ok', token: parsed.accessToken, login }
      : { kind: 'expired' };
  }
  if (parsed.refreshTokenExpiresAt !== null && parsed.refreshTokenExpiresAt <= nowMs) {
    return accessUsable
      ? { kind: 'ok', token: parsed.accessToken, login }
      : { kind: 'expired' };
  }

  const refreshed = await refreshGithubAccessToken(parsed, nowMs);
  if (refreshed === null) {
    return accessUsable
      ? { kind: 'ok', token: parsed.accessToken, login }
      : { kind: 'expired' };
  }

  const newEnc = encryptGithubToken(refreshed);
  let updatedRows: Array<{ id: number }>;
  try {
    updatedRows = await db()
      .update(subscribers)
      .set({ githubTokenEnc: newEnc })
      .where(
        and(
          eq(subscribers.wecomUserid, wecomUserid),
          eq(subscribers.githubTokenEnc, tokenEnc),
        ),
      )
      .returning({ id: subscribers.id });
  } catch (err) {
    warnError('refresh persist failed', err);
    return { kind: 'ok', token: refreshed.accessToken, login };
  }
  if (updatedRows.length > 0) {
    return { kind: 'ok', token: refreshed.accessToken, login };
  }

  // 条件 UPDATE 未命中：并发请求已轮换（或用户刚解绑/重绑），重读最新密文。
  let fresh: { githubTokenEnc: string | null; githubLogin: string | null } | undefined;
  try {
    const rows = await db()
      .select({
        githubTokenEnc: subscribers.githubTokenEnc,
        githubLogin: subscribers.githubLogin,
      })
      .from(subscribers)
      .where(eq(subscribers.wecomUserid, wecomUserid));
    fresh = rows[0];
  } catch (err) {
    warnError('re-read after refresh race failed', err);
    return { kind: 'ok', token: refreshed.accessToken, login };
  }
  if (!fresh) return { kind: 'unbound' };
  const freshEnc = fresh.githubTokenEnc;
  if (freshEnc === null || freshEnc === '') return { kind: 'unbound' };
  if (freshEnc === tokenEnc) {
    return accessUsable
      ? { kind: 'ok', token: parsed.accessToken, login }
      : { kind: 'expired' };
  }
  if (attempt >= 1) {
    return accessUsable
      ? { kind: 'ok', token: parsed.accessToken, login }
      : { kind: 'expired' };
  }
  return resolveGithubToken(
    wecomUserid,
    String(freshEnc),
    fresh.githubLogin ?? login,
    nowMs,
    attempt + 1,
  );
}
