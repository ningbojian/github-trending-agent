import { createHash, randomBytes } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { db } from '../db/client.js';
import { kvCache } from '../db/schema.js';

/**
 * 面板的「设备身份」。
 *
 * 面板 token 是 bearer 凭证——URL 在谁手里，谁就能请求打开。所以打开面板
 * 不能只看 token，还要看设备：设备第一次打开时，服务端给一枚随机
 * HttpOnly Cookie（sid），并把这次请求交给本人确认（见 approval.ts）。
 * 本人确认后，sid 才写进这台设备的登记表、也才被写进具体 token 的绑定。
 *
 * 三层数据：
 * - panel-device:v1:<userid>:<sidHash>：这台设备已被本人确认（90 天），
 *   之后拿任何新 token 都直接绑定，不用重复确认；
 * - panel-bind:v1:<tokenHash>：这个 token 允许哪些设备（一个 token 可有多台，
 *   上限 8 台），TTL 跟随 token；
 * - Cookie 里只放 sid 原文，库里只存 SHA-256——库/备份泄漏拿不到可用的凭证。
 *
 * 谁绑谁（这是最容易说反的一层）：
 * - **token 强绑 userid**：userid 写在 HMAC 签名里，改一个字节签名就失效；
 * - **sid 不绑 userid**：Cookie 只是一个随机设备标识，代表「这台浏览器」，
 *   不代表「谁」。userid 与设备的信任是验证通过后另记的一笔
 *   <userid, sidHash>，所以一台设备可以被多个 userid 信任（同一台电脑先后
 *   打开过两个人的链接，各记各的，互不串数据）；
 * - **token 与设备是多对多**：一个 token 最多绑 8 台设备，一台设备也能持有
 *   多个 token 的绑定。两层缺一不可：只有 Cookie 没有 token，看不到任何
 *   数据；只有 token、设备没被信任，就必须过验证码。
 *
 * 首开的边界由 approval.ts 的「本人微信确认」接管：即使链接在打开前就被
 * 转发，对方也拿不到绑定，因为确认消息只发给 token 的主人。
 */

const BIND_PREFIX = 'panel-bind:v1:';
const DEVICE_PREFIX = 'panel-device:v1:';

export const PANEL_SESSION_COOKIE = 'pulse_panel';

/**
 * 验证码阶段的「临时设备身份」。
 *
 * 单独一个 Cookie 名和路径：验证页在 /api/join，设备凭证只发给 /api/panel。
 * 同名不同路径会在浏览器里变成两枚 Cookie（长路径优先），反而让面板读到旧的
 * sid——分名分路径是唯一没有歧义的做法。确认通过后换成 90 天的设备凭证。
 */
export const PANEL_PENDING_COOKIE = 'pulse_pending';
export const PANEL_PENDING_COOKIE_PATH = '/api/join';
export const PANEL_PENDING_COOKIE_MAX_AGE = 3 * 60;
export const PANEL_DEVICE_TTL_MS = 90 * 24 * 60 * 60 * 1000;

/** 一个 token 最多允许多少台设备；正常用户 2–3 台，给足余量但不无限。 */
const MAX_DEVICES_PER_TOKEN = 8;

/** Cookie 只发给面板端点，别把设备凭证带到别的接口上。 */
const COOKIE_PATH = '/api/panel';

export function panelTokenHash(token: string): string {
  return createHash('sha256').update(token, 'utf8').digest('hex');
}

export function hashPanelSecret(value: string): string {
  return createHash('sha256').update(value, 'utf8').digest('hex');
}

/** 绑定记录的 key：对 token 取哈希，库里不出现 token 原文。 */
export function panelBindingKey(token: string): string {
  return `${BIND_PREFIX}${panelTokenHash(token)}`;
}

export function panelDeviceKey(userid: string, sidHash: string): string {
  return `${DEVICE_PREFIX}${userid}:${sidHash}`;
}

/** 从 Cookie 头里读一个值；同名取第一个，空值当没有。 */
export function readCookie(header: string | undefined, name: string): string | null {
  if (!header) return null;
  for (const part of header.split(';')) {
    const at = part.indexOf('=');
    if (at <= 0) continue;
    if (part.slice(0, at).trim() !== name) continue;
    const value = part.slice(at + 1).trim();
    return value === '' ? null : value;
  }
  return null;
}

/**
 * session cookie 的属性：
 * - HttpOnly：页面脚本读不到，XSS 也偷不走；
 * - Secure：只走 HTTPS；
 * - SameSite=Lax：企微/微信里从聊天点链接是顶层导航，Lax 会带上 Cookie，
 *   而跨站 POST 不会带——面板写操作只接受 POST，正好多一层 CSRF 防护。
 */
export function panelSessionCookie(sid: string, maxAgeSec: number): string {
  return [
    `${PANEL_SESSION_COOKIE}=${sid}`,
    `Path=${COOKIE_PATH}`,
    'HttpOnly',
    'Secure',
    'SameSite=Lax',
    `Max-Age=${Math.max(0, Math.floor(maxAgeSec))}`,
  ].join('; ');
}

/** 验证页的临时 sid：只发给 /api/join，3 分钟后自然失效。 */
export function panelPendingCookie(sid: string, maxAgeSec: number): string {
  return [
    `${PANEL_PENDING_COOKIE}=${sid}`,
    `Path=${PANEL_PENDING_COOKIE_PATH}`,
    'HttpOnly',
    'Secure',
    'SameSite=Lax',
    `Max-Age=${Math.max(0, Math.floor(maxAgeSec))}`,
  ].join('; ');
}

/** 只接受自己生成的随机串形状，挡掉手工塞进来的奇怪字符。 */
export function validSid(value: string | null): value is string {
  return value !== null && /^[A-Za-z0-9_-]{16,64}$/.test(value);
}

export function generateSid(): string {
  return randomBytes(24).toString('base64url');
}

function headerOf(
  headers: Record<string, string | string[] | undefined> | undefined,
  name: string,
): string {
  if (!headers) return '';
  const target = name.toLowerCase();
  for (const key of Object.keys(headers)) {
    if (key.toLowerCase() !== target) continue;
    const raw = headers[key];
    return (Array.isArray(raw) ? raw[0] : raw) ?? '';
  }
  return '';
}

/**
 * 是不是「人点的顶层导航」——只有这种请求会触发确认消息。
 *
 * 微信把链接做成聊天卡片时会先来抓一次预览，邮箱安全网关也会预取链接
 * （Gmail/Defender 都这么干）。如果抓取器也能发起确认，本人会收到莫名其妙的
 * 请求；它们通常不带 Sec-Fetch-*、UA 也不是浏览器，Accept 更不是 text/html。
 * 真浏览器（含企微/微信内置浏览器）至少满足 UA + Accept 这两条。
 */
export function isNavigationRequest(
  headers: Record<string, string | string[] | undefined> | undefined,
): boolean {
  const mode = headerOf(headers, 'sec-fetch-mode').toLowerCase();
  if (mode !== '') return mode === 'navigate';
  const ua = headerOf(headers, 'user-agent').toLowerCase();
  const accept = headerOf(headers, 'accept').toLowerCase();
  return ua.includes('mozilla') && accept.includes('text/html');
}

/** 从 UA 里给本人一个能认得出的设备描述（只用于确认消息，不参与鉴权）。 */
export function describeDevice(
  headers: Record<string, string | string[] | undefined> | undefined,
): string {
  const ua = headerOf(headers, 'user-agent');
  const lower = ua.toLowerCase();
  const system = /iphone|ipad|ipod/.test(lower)
    ? 'iPhone/iPad'
    : lower.includes('android')
      ? 'Android 手机'
      : lower.includes('windows')
        ? 'Windows 电脑'
        : lower.includes('macintosh') || lower.includes('mac os')
          ? 'Mac 电脑'
          : '未知设备';
  const app = lower.includes('wxwork')
    ? '企业微信'
    : lower.includes('micromessenger')
      ? '微信'
      : '';
  return app === '' ? system : `${system} · ${app}`;
}

export interface PanelBinding {
  sidHashes: string[];
  expiresAt: number;
}

function expiryOf(value: Date | string | null | undefined): number {
  if (value instanceof Date) return value.getTime();
  return new Date(String(value ?? '')).getTime();
}

/**
 * 读这个 token 的设备绑定；没有/已过期返回 null。
 * 读库失败直接抛——鉴权不能 fail-open，由 handler 统一回 503。
 */
export async function readPanelBinding(
  token: string,
  now: number = Date.now(),
): Promise<PanelBinding | null> {
  const [row] = await db()
    .select({ value: kvCache.value, expiresAt: kvCache.expiresAt })
    .from(kvCache)
    .where(eq(kvCache.key, panelBindingKey(token)))
    .limit(1);
  if (!row) return null;
  const expiresAt = expiryOf(row.expiresAt);
  if (!Number.isFinite(expiresAt) || expiresAt <= now) return null;
  const value = row.value as { sidHashes?: unknown } | null;
  const sidHashes = Array.isArray(value?.sidHashes)
    ? value.sidHashes.filter((v): v is string => typeof v === 'string')
    : [];
  return { sidHashes, expiresAt };
}

/** 把一台设备加进 token 的绑定；已存在就什么都不做。满了返回 false。 */
export async function addPanelBinding(
  token: string,
  sidHash: string,
  expiresAt: number,
): Promise<boolean> {
  const existing = await readPanelBinding(token, Date.now());
  const current = existing?.sidHashes ?? [];
  if (!current.includes(sidHash) && current.length >= MAX_DEVICES_PER_TOKEN) return false;
  const sidHashes = current.includes(sidHash) ? current : [...current, sidHash];
  await db()
    .insert(kvCache)
    .values({ key: panelBindingKey(token), value: { sidHashes }, expiresAt: new Date(expiresAt) })
    .onConflictDoUpdate({
      target: kvCache.key,
      set: { value: { sidHashes }, expiresAt: new Date(expiresAt) },
    });
  return true;
}

/** 这台设备是否已被本人确认过（对任意 token 都有效）。 */
export async function isPanelDevice(
  userid: string,
  sidHash: string,
  now: number = Date.now(),
): Promise<boolean> {
  const [row] = await db()
    .select({ expiresAt: kvCache.expiresAt })
    .from(kvCache)
    .where(eq(kvCache.key, panelDeviceKey(userid, sidHash)))
    .limit(1);
  if (!row) return false;
  const expiresAt = expiryOf(row.expiresAt);
  return Number.isFinite(expiresAt) && expiresAt > now;
}

/** 确认通过后登记设备（90 天）。 */
export async function rememberPanelDevice(
  userid: string,
  sidHash: string,
  now: number = Date.now(),
): Promise<void> {
  const expiresAt = new Date(now + PANEL_DEVICE_TTL_MS);
  await db()
    .insert(kvCache)
    .values({ key: panelDeviceKey(userid, sidHash), value: { at: new Date(now).toISOString() }, expiresAt })
    .onConflictDoUpdate({
      target: kvCache.key,
      set: { value: { at: new Date(now).toISOString() }, expiresAt },
    });
}
