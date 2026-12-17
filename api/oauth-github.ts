import { and, eq, gt, sql } from 'drizzle-orm';
import { db } from '../src/db/client.js';
import { kvCache, subscribers } from '../src/db/schema.js';
import { escapeHtml } from '../src/http/html.js';
import { renderMessagePage } from '../src/panel/pixel-page.js';
import {
  exchangeCode,
  OAUTH_STATE_PREFIX,
  safeReturnPath,
} from '../src/github/oauth.js';
import { importGithubStars } from '../src/github/stars.js';
import { encryptGithubToken } from '../src/github/token.js';

/**
 * GitHub OAuth 回调端点（Vercel Node function，GET）。
 *
 * 幂等回调（B 方案）：
 * 1. 校验 code & state → 按 state 查 kv_cache 行（缺失/过期 → 错误页，零写入）。
 * 2. 已完成的 state（30 分钟标记内）直接回成功页：不重新 exchange、不再写库，
 *    解决「用户在微信/浏览器里点两次链接，第二次显示绑定失败」。
 * 3. 正在处理的 state（并发重复回调）轮询等待完成标记，再返回成功页或 409。
 * 4. 首次回调用条件 UPDATE 原子抢占（status 为空 → processing）；抢占失败
 *    说明另一个回调已接手或已完成，转去重读状态，绝不重复 exchange。
 * 5. exchange 失败 / 订阅者不存在 / 写库失败 → 释放抢占（回到无 status），
 *    保留原 state 有效期，用户可重新点授权链接；错误分支均 console.warn 实际
 *    message，但绝不打印 code/token/state。
 * 6. 成功写 subscribers → 先写 30 分钟完成标记（含 login）→ 再尽力导入 star。
 *    star 导入失败不影响绑定成功。
 *
 * 存储：subscribers.github_token_enc 写 AES-256-GCM 加密的 v2 JSON 信封
 * （含 refresh token 与过期时间，供后续自动续期，见 src/github/token.ts）。
 */

/** Vercel req 的最小形态。 */
export interface OAuthRequest {
  method?: string;
  query?: Record<string, string | string[] | undefined>;
}

/** Vercel res 的最小形态。 */
export interface OAuthResponse {
  status(code: number): OAuthResponse;
  setHeader(name: string, value: string): OAuthResponse | void;
  send(body: string): unknown;
}

/** 成功标记保留 30 分钟：够用户刷新/重复点击，不至于长期占用 state。 */
export const OAUTH_COMPLETION_GRACE_MS = 30 * 60 * 1000;
/** 并发重复回调等待首个回调完成的轮询节奏。 */
const COMPLETION_POLL_ATTEMPTS = 10;
const COMPLETION_POLL_INTERVAL_MS = 150;

type StateRow = { key: string; value: unknown; expiresAt: Date };

interface StatePayload {
  wecomUserid: string | null;
  returnPath: string | null;
  status: 'processing' | 'completed' | null;
  login: string | null;
}

function parseStateValue(value: unknown): StatePayload {
  if (typeof value !== 'object' || value === null) {
    return { wecomUserid: null, returnPath: null, status: null, login: null };
  }
  const obj = value as Record<string, unknown>;
  const wecomUserid =
    typeof obj.wecomUserid === 'string' && obj.wecomUserid !== ''
      ? obj.wecomUserid
      : null;
  const status =
    obj.status === 'processing' || obj.status === 'completed'
      ? obj.status
      : null;
  const login =
    typeof obj.login === 'string' && obj.login !== '' ? obj.login : null;
  return {
    wecomUserid,
    returnPath: safeReturnPath(obj.returnPath),
    status,
    login,
  };
}

/** 取 query 首个字符串值（Vercel query 值可能是 string | string[]）。 */
function firstParam(
  query: OAuthRequest['query'],
  name: string,
): string | undefined {
  const value = query?.[name];
  const single = Array.isArray(value) ? value[0] : value;
  return single == null || single === '' ? undefined : single;
}

/**
 * 成功页（纯函数，供测试）。login 来自 GitHub，仍按不可信输入转义。
 * returnPath 存在时（面板发起的绑定）给一个「返回面板」按钮，用户不必回微信。
 */
export function renderOauthSuccess(
  login: string,
  returnPath?: string | null,
): string {
  const back =
    returnPath == null
      ? ''
      : `<div class="p-actions"><a class="p-btn" href="${escapeHtml(returnPath)}">返回面板</a></div>`;
  return renderMessagePage({
    title: 'GitHub 绑定成功',
    tone: 'ok',
    message: '已绑定 GitHub 账号。',
    extraHtml: `<div class="p-kv"><div><dt>账号</dt><dd>${escapeHtml(login)}</dd></div></div>
      ${back}
      <p class="p-hint">${
        returnPath == null
          ? '现在回到企业微信，发送「我的收藏」即可测试。'
          : '现在可以在面板里直接收藏，也会同步到你的 GitHub star。'
      }</p>`,
  });
}

/** 失败页（纯函数，供测试）。detail 也统一转义，避免以后有人拼动态文案。 */
export function renderOauthError(detail: string): string {
  return renderMessagePage({
    title: 'GitHub 绑定失败',
    tone: 'err',
    message: detail,
    extraHtml: '<p class="p-hint">请回到企业微信，向应用重新发送「绑定」后再试。</p>',
  });
}

function sendRendered(res: OAuthResponse, status: number, html: string): void {
  res.setHeader('content-type', 'text/html; charset=utf-8');
  res.status(status).send(html);
}

function errorPage(res: OAuthResponse, status: number, detail: string): void {
  sendRendered(res, status, renderOauthError(detail));
}

function warnError(scope: string, err: unknown): void {
  const raw = err instanceof Error ? err.message : String(err);
  // 只保留首行：Drizzle 查询错误可能在后续行带 params（含密文），不写日志。
  const firstLine = raw.split(/\r?\n/, 1)[0] ?? 'unknown';
  console.warn(`[oauth] ${scope}: ${firstLine || 'unknown'}`);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function readStateRow(stateKey: string): Promise<StateRow | undefined> {
  const rows = await db()
    .select()
    .from(kvCache)
    .where(eq(kvCache.key, stateKey));
  return rows[0];
}

function baseStateValue(
  wecomUserid: string,
  returnPath: string | null,
): Record<string, unknown> {
  return returnPath === null
    ? { wecomUserid }
    : { wecomUserid, returnPath };
}

/**
 * 等待正在处理中的首个回调写出完成标记。
 * 返回 completed + login，或超时/状态消失返回 null。
 */
async function waitForCompletion(stateKey: string): Promise<string | null> {
  for (let i = 0; i < COMPLETION_POLL_ATTEMPTS; i += 1) {
    await sleep(COMPLETION_POLL_INTERVAL_MS);
    let row: StateRow | undefined;
    try {
      row = await readStateRow(stateKey);
    } catch (err) {
      warnError('poll state failed', err);
      return null;
    }
    if (!row) return null;
    const parsed = parseStateValue(row.value);
    if (parsed.status === 'completed') return parsed.login;
    if (parsed.status !== 'processing') return null;
  }
  return null;
}

/**
 * 首个回调失败时释放抢占：只在仍是 processing 时把状态清回无 status，
 * 保留原 state 过期时间（不覆盖并发写出的完成标记）。
 */
async function releaseClaim(
  stateKey: string,
  wecomUserid: string,
  returnPath: string | null,
  originalExpiresAt: Date,
): Promise<void> {
  try {
    await db()
      .update(kvCache)
      .set({
        value: baseStateValue(wecomUserid, returnPath),
        expiresAt: originalExpiresAt,
      })
      .where(
        and(
          eq(kvCache.key, stateKey),
          sql`${kvCache.value}->>'status' = 'processing'`,
        ),
      )
      .returning({ key: kvCache.key });
  } catch (err) {
    warnError('release claim failed', err);
  }
}

async function markCompleted(
  stateKey: string,
  wecomUserid: string,
  returnPath: string | null,
  login: string,
): Promise<void> {
  try {
    const rows = await db()
      .update(kvCache)
      .set({
        value: {
          ...baseStateValue(wecomUserid, returnPath),
          status: 'completed',
          login,
        },
        expiresAt: new Date(Date.now() + OAUTH_COMPLETION_GRACE_MS),
      })
      .where(eq(kvCache.key, stateKey))
      .returning({ key: kvCache.key });
    if (rows.length === 0) {
      console.warn('[oauth] completion marker not written: claim changed');
    }
  } catch (err) {
    warnError('completion marker write failed', err);
  }
}

async function handleCallback(
  req: OAuthRequest,
  res: OAuthResponse,
): Promise<void> {
  const method = req.method ?? 'GET';
  if (method !== 'GET') {
    errorPage(res, 405, '本端点仅支持 GET 请求。');
    return;
  }

  const code = firstParam(req.query, 'code');
  const state = firstParam(req.query, 'state');
  if (!code || !state) {
    errorPage(res, 400, '缺少 code 或 state 参数，授权未完成。');
    return;
  }

  // state 是发起绑定时生成的一次性 random nonce：查 kv_cache 映射行。
  const stateKey = `${OAUTH_STATE_PREFIX}${state}`;
  const stateRow = await readStateRow(stateKey);
  const stateExpiresAt =
    stateRow === undefined ? 0 : new Date(stateRow.expiresAt).getTime();
  if (!stateRow || stateExpiresAt <= Date.now()) {
    // 缺失或已过期：零写入（不消费、不 exchange、不 update）。
    errorPage(res, 400, '授权链接已失效或不存在，请回到企业微信重新发送「绑定」。');
    return;
  }

  const payload = parseStateValue(stateRow.value);
  if (payload.wecomUserid === null) {
    console.warn('[oauth] state payload missing wecomUserid');
    errorPage(res, 400, '授权状态数据异常，请回到企业微信重新发送「绑定」。');
    return;
  }
  const mappedUserid = payload.wecomUserid;
  const mappedReturn = payload.returnPath;

  // 重复回调：成功标记仍在有效期 → 直接回成功页（不再 exchange/写库）。
  if (payload.status === 'completed') {
    if (payload.login === null) {
      console.warn('[oauth] completed state missing login');
      errorPage(res, 409, '绑定处理中，请稍后刷新页面查看结果。');
      return;
    }
    sendRendered(res, 200, renderOauthSuccess(payload.login, mappedReturn));
    return;
  }

  // 并发重复回调：首个回调可能正在 exchange，等待它完成。
  if (payload.status === 'processing') {
    const login = await waitForCompletion(stateKey);
    if (login !== null) {
      sendRendered(res, 200, renderOauthSuccess(login, mappedReturn));
      return;
    }
    errorPage(res, 409, '绑定处理中，请稍后刷新页面查看结果。');
    return;
  }

  // 原子抢占：仅当 status 为空时置 processing；两个回调只有一个能抢到。
  let claimedRows: Array<{ key: string }>;
  try {
    claimedRows = await db()
      .update(kvCache)
      .set({
        value: { ...baseStateValue(mappedUserid, mappedReturn), status: 'processing' },
      })
      .where(
        and(
          eq(kvCache.key, stateKey),
          gt(kvCache.expiresAt, new Date()),
          sql`${kvCache.value}->>'status' is null`,
        ),
      )
      .returning({ key: kvCache.key });
  } catch (err) {
    warnError('claim state failed', err);
    errorPage(res, 500, '绑定过程中出现异常，请稍后重试。');
    return;
  }
  if (claimedRows.length === 0) {
    // 抢占失败：另一个回调抢先改写了状态，重读后按已完成/处理中/失效分流。
    let fresh: StateRow | undefined;
    try {
      fresh = await readStateRow(stateKey);
    } catch (err) {
      warnError('re-read state after claim race failed', err);
      errorPage(res, 500, '绑定过程中出现异常，请稍后重试。');
      return;
    }
    if (!fresh) {
      errorPage(res, 400, '授权链接已失效或不存在，请回到企业微信重新发送「绑定」。');
      return;
    }
    const freshPayload = parseStateValue(fresh.value);
    if (freshPayload.status === 'completed' && freshPayload.login !== null) {
      sendRendered(
        res,
        200,
        renderOauthSuccess(freshPayload.login, freshPayload.returnPath ?? mappedReturn),
      );
      return;
    }
    if (freshPayload.status === 'processing') {
      const login = await waitForCompletion(stateKey);
      if (login !== null) {
        sendRendered(res, 200, renderOauthSuccess(login, mappedReturn));
        return;
      }
      errorPage(res, 409, '绑定处理中，请稍后刷新页面查看结果。');
      return;
    }
    errorPage(res, 400, '授权链接已失效或不存在，请回到企业微信重新发送「绑定」。');
    return;
  }

  let exchanged: Awaited<ReturnType<typeof exchangeCode>>;
  try {
    exchanged = await exchangeCode(code);
  } catch (err) {
    // 401 / 网络错误 / 响应缺 token：释放抢占，不写 subscribers。
    warnError('exchange failed', err);
    await releaseClaim(stateKey, mappedUserid, mappedReturn, stateRow.expiresAt);
    errorPage(res, 502, 'GitHub 授权码兑换失败。');
    return;
  }

  let updated: Array<{ id: number }>;
  try {
    updated = await db()
      .update(subscribers)
      .set({
        githubTokenEnc: encryptGithubToken({
          accessToken: exchanged.accessToken,
          refreshToken: exchanged.refreshToken,
          expiresAt: exchanged.expiresAt,
          refreshTokenExpiresAt: exchanged.refreshTokenExpiresAt,
        }),
        githubLogin: exchanged.login,
      })
      .where(eq(subscribers.wecomUserid, mappedUserid))
      .returning({ id: subscribers.id });
  } catch (err) {
    warnError('subscriber update failed', err);
    await releaseClaim(stateKey, mappedUserid, mappedReturn, stateRow.expiresAt);
    errorPage(res, 500, '绑定写入失败，请稍后重试。');
    return;
  }

  if (updated.length === 0) {
    // 映射的 userid 匹配不到任何订阅者：什么也没写。
    console.warn('[oauth] subscriber not found for state');
    await releaseClaim(stateKey, mappedUserid, mappedReturn, stateRow.expiresAt);
    errorPage(res, 404, '未找到对应的企业微信用户。');
    return;
  }

  // 先写完成标记：之后重复回调直接成功，不再 exchange。
  await markCompleted(stateKey, mappedUserid, mappedReturn, exchanged.login);

  // 绑定成功顺手把 GitHub 上已有的 star 导入本地收藏（最多 100 个）。
  // 失败不影响绑定结果，面板里还有手动「同步收藏」按钮。
  try {
    await importGithubStars(mappedUserid, exchanged.accessToken, exchanged.login);
  } catch (err) {
    warnError('importGithubStars after bind failed', err);
  }

  sendRendered(res, 200, renderOauthSuccess(exchanged.login, mappedReturn));
}

export default async function handler(
  req: OAuthRequest,
  res: OAuthResponse,
): Promise<void> {
  try {
    await handleCallback(req, res);
  } catch (err) {
    warnError('callback failed', err);
    try {
      errorPage(res, 500, '绑定过程中出现异常，请稍后重试。');
    } catch {
      // 响应已发送/不可写：仅保留上面的日志。
    }
  }
}
