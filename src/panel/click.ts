import { createHash, createHmac, timingSafeEqual } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { env } from '../config.js';
import { db } from '../db/client.js';
import { repoClicks } from '../db/schema.js';

/**
 * 推送短链：把「用户从企微卡片点进仓库」这一下变成可采集的 attention 信号。
 *
 * token 设计：和 panel token 用同一把密钥，但 payload 里**绑定 repo**——
 * URL 里的 `to` 参数被篡改也过不了验签，防止有人拿一个合法 token 改目标乱记。
 * 有效期 7 天（和面板链接一致），过期后短链跳回裸 GitHub（不记点击，但不让用户吃闭门羹）。
 *
 * 隐私：userid 只存 HMAC hash（64 hex，不可逆、低碰撞）；不存 IP；
 * UA 只用于过滤假点击，不进画像；90 天由 db:cleanup 清理。
 */

const HMAC_PREFIX = 'click-token:v1:';
export const CLICK_TOKEN_TTL_MS = 7 * 24 * 60 * 60 * 1000;

interface ClickPayload {
  /** userid */
  u: string;
  /** owner/repo（小写归一化） */
  r: string;
  /** expires at (epoch ms) */
  e: number;
}

function secret(): string {
  return `${HMAC_PREFIX}${env.TOKEN_ENCRYPT_KEY}`;
}

function b64url(input: Buffer): string {
  return input
    .toString('base64')
    .replace(/\+/g, '-')
    .replace(/\//g, '_')
    .replace(/=+$/, '');
}

function fromB64url(input: string): Buffer | null {
  try {
    return Buffer.from(input.replace(/-/g, '+').replace(/_/g, '/'), 'base64');
  } catch {
    return null;
  }
}

function sign(payload: string): string {
  return b64url(createHmac('sha256', secret()).update(payload).digest());
}

/** owner/repo 归一化：去首尾空白、转小写、校验形状。 */
export function normalizeRepo(repo: string): string | null {
  const value = repo.trim().toLowerCase();
  if (!/^[a-z0-9_.-]+\/[a-z0-9_.-]+$/.test(value)) return null;
  return value;
}

/** 生成点击 token（绑定 userid + repo）。 */
export function signClickToken(
  userid: string,
  repo: string,
  now: Date = new Date(),
): string {
  const payload: ClickPayload = {
    u: userid,
    r: normalizeRepo(repo) ?? repo.toLowerCase(),
    e: now.getTime() + CLICK_TOKEN_TTL_MS,
  };
  const encoded = b64url(Buffer.from(JSON.stringify(payload), 'utf8'));
  return `${encoded}.${sign(encoded)}`;
}

/** 校验签名/过期，返回 { userid, repo }；非法一律 null。 */
export function verifyClickToken(
  token: string,
  now: Date = new Date(),
): { userid: string; repo: string } | null {
  const [encoded, signature] = token.split('.');
  if (!encoded || !signature) return null;

  const left = fromB64url(signature);
  const right = fromB64url(sign(encoded));
  if (left === null || right === null || left.length !== right.length) return null;
  if (!timingSafeEqual(left, right)) return null;

  const bytes = fromB64url(encoded);
  if (bytes === null) return null;
  let payload: unknown;
  try {
    payload = JSON.parse(bytes.toString('utf8'));
  } catch {
    return null;
  }
  if (!payload || typeof payload !== 'object') return null;
  const record = payload as Partial<ClickPayload>;
  if (
    typeof record.u !== 'string' || record.u === '' ||
    typeof record.r !== 'string' || normalizeRepo(record.r) === null ||
    typeof record.e !== 'number' || !Number.isFinite(record.e)
  ) {
    return null;
  }
  if (record.e <= now.getTime()) return null;
  return { userid: record.u, repo: record.r };
}

/** userid → 不可逆哈希（64 hex）。与 metrics 的 8 位短哈希口径不同，刻意更长。 */
export function hashUseridStrong(userid: string): string {
  return createHmac('sha256', secret()).update(userid).digest('hex');
}

/**
 * A/B 测试用：mode=js 的跳转页。
 * 200 + meta refresh + JS location.replace + 手动链接兜底——
 * 微信内置浏览器对「备案中间页之后的 302」有时会吞掉，页面内跳转可能更宽容。
 * target 已由调用方写死为 github.com/<归一化repo>，这里只做 HTML 转义。
 */
export function renderJsRedirect(target: string, repo: string): string {
  const safe = target.replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
  const safeRepo = repo.replace(/&/g, '&amp;').replace(/</g, '&lt;');
  return (
    `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8">` +
    `<meta name="viewport" content="width=device-width, initial-scale=1">` +
    `<meta http-equiv="refresh" content="0;url=${safe}">` +
    `<title>正在打开 ${safeRepo}</title></head>` +
    `<body style="font-family:system-ui,sans-serif;padding:24px;text-align:center">` +
    `<p>正在打开 GitHub…</p>` +
    `<p><a href="${safe}" style="color:#2563eb">如果没有自动跳转，点这里</a></p>` +
    `<script>location.replace(${JSON.stringify(target)});</script>` +
    `</body></html>`
  );
}

/**
 * 生成短链：/api/panel?view=go&t=<token>&to=<repo>
 * `to` 明文放在 URL 里便于排查，但真正的信任锚点是 token 里的 repo（验签时比对）。
 */
export function buildClickLink(
  baseUrl: string,
  userid: string,
  repo: string,
  now: Date = new Date(),
  options: { mode?: 'js' } = {},
): string {
  const normalized = normalizeRepo(repo) ?? repo.toLowerCase();
  const token = signClickToken(userid, normalized, now);
  const mode = options.mode === 'js' ? '&mode=js' : '';
  return `${baseUrl.replace(/\/+$/, '')}/api/panel?view=go&t=${encodeURIComponent(token)}&to=${encodeURIComponent(normalized)}${mode}`;
}

/**
 * 记录一次点击。UA 原样入库（仅用于过滤假点击），去重交给分析层。
 * 写失败只记日志——采集永远不能影响跳转。
 */
export async function recordClick(input: {
  userid: string;
  repo: string;
  ua: string;
  now?: Date;
}): Promise<void> {
  try {
    await db().insert(repoClicks).values({
      userHash: hashUseridStrong(input.userid),
      repo: normalizeRepo(input.repo) ?? input.repo.toLowerCase(),
      source: 'wechat',
      ua: input.ua.slice(0, 500),
      createdAt: input.now ?? new Date(),
    });
  } catch (err) {
    console.error('[click] write failed:', err instanceof Error ? err.message : err);
  }
}

/** 微信/企微客户端 UA 标识：只有这些算真人点击，其余（预览/安全扫描）过滤掉。 */
const WECHAT_UA = /MicroMessenger|wxwork/i;

export function isRealUserClick(ua: string): boolean {
  return WECHAT_UA.test(ua);
}

/** 供 attention 层查询：某用户的真实点击（已按 UA 过滤）。 */
export async function loadUserClicks(userid: string): Promise<
  Array<{ repo: string; createdAt: Date }>
> {
  try {
    const rows = await db()
      .select({ repo: repoClicks.repo, ua: repoClicks.ua, createdAt: repoClicks.createdAt })
      .from(repoClicks)
      .where(eq(repoClicks.userHash, hashUseridStrong(userid)))
      .orderBy(repoClicks.createdAt);
    return rows
      .filter((r) => isRealUserClick(r.ua))
      .map((r) => ({ repo: r.repo, createdAt: r.createdAt }));
  } catch (err) {
    // 迁移未应用 / 表暂时不可用时：降级为「没有点击信号」，让收藏撑住联想。
    // 采集是辅助信号，绝不能因为读不到它就把整个联想功能打挂。
    console.warn('[click] load failed:', err instanceof Error ? err.message : err);
    return [];
  }
}
