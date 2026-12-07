import { createHmac, timingSafeEqual } from 'node:crypto';
import { eq, like } from 'drizzle-orm';
import { db } from '../db/client.js';
import { escapeLike } from '../db/like.js';
import { kvCache } from '../db/schema.js';
import { env } from '../config.js';
import { shanghaiToday } from '../agent/time.js';

/**
 * H5「顶金币领机会」的领取记录——防重入的核心。
 *
 * 设计原则：游戏是「揭晓动画」，不是「项目生成器」。
 * 机会项目由服务端渲染时从当天归档里锁定，前端吃金币只是把它翻出来；
 * 吃完后 POST 领取落这条记录，退出重进服务端读到记录就不再发同一个项目。
 *
 * key 按「用户 × 北京日」分片，TTL 和归档一致（14 天）；
 * value 是已领的 fullName 列表，写入幂等（重复领同一个不重复记）。
 * 读写异常一律降级：领取记录是展示增强，绝不能让面板挂掉。
 */

const CLAIM_PREFIX = 'opp-claim:v1:';
const CLAIM_TTL_MS = 14 * 24 * 60 * 60 * 1000;

export function claimKey(userid: string, date: string): string {
  return `${CLAIM_PREFIX}${userid}:${date}`;
}

/**
 * 服务端签发「锁定项目」凭证：签名绑 userid + fullName + 日期，
 * 前端拿不到密钥，改项目名就验不过——用户没法领取服务端没锁定的项目。
 */
const SIGN_PREFIX = 'opp-claim-sign:v1:';

function signPayload(payload: string): string {
  return createHmac('sha256', `${SIGN_PREFIX}${env.TOKEN_ENCRYPT_KEY}`)
    .update(payload, 'utf8')
    .digest('base64url');
}

export function lockOpportunity(userid: string, fullName: string, now: Date = new Date()): string {
  return signPayload(`${userid}:${shanghaiToday(now)}:${fullName}`);
}

export function verifyLock(
  userid: string,
  fullName: string,
  lock: string,
  now: Date = new Date(),
): boolean {
  const expected = signPayload(`${userid}:${shanghaiToday(now)}:${fullName}`);
  const a = Buffer.from(expected);
  const b = Buffer.from(lock);
  return a.length === b.length && timingSafeEqual(a, b);
}

/** 读某用户某天已领的项目 fullName 集合。 */
export async function readClaims(
  userid: string,
  now: Date = new Date(),
): Promise<Set<string>> {
  try {
    const key = claimKey(userid, shanghaiToday(now));
    const rows = await db()
      .select({ value: kvCache.value, expiresAt: kvCache.expiresAt })
      .from(kvCache)
      .where(eq(kvCache.key, key))
      .limit(1);
    const row = rows[0];
    if (!row) return new Set();
    const expiresAt =
      row.expiresAt instanceof Date ? row.expiresAt : new Date(String(row.expiresAt ?? ''));
    if (Number.isFinite(expiresAt.getTime()) && expiresAt.getTime() <= now.getTime()) return new Set();
    const value = row.value;
    if (!Array.isArray(value)) return new Set();
    return new Set(value.filter((v): v is string => typeof v === 'string'));
  } catch (err) {
    console.warn('[opp-claim] read failed:', err instanceof Error ? err.message : err);
    return new Set();
  }
}

/**
 * 读所有未过期的已领项目（跨天兜底用）。
 * 触发条件放宽到「归档窗口内挑未领的」后，必须跨天查已领，
 * 否则同一项目会在不同日期被反复挑出来顶金币。
 *
 * 窗口由记录的 TTL 决定（14 天），不再收 limitDays 参数——
 * 那个参数从来没被函数体用过，留着只会让人以为它生效。
 */
export async function readRecentClaims(
  userid: string,
  now: Date = new Date(),
): Promise<Set<string>> {
  try {
    const rows = await db()
      .select({ value: kvCache.value, expiresAt: kvCache.expiresAt })
      .from(kvCache)
      .where(like(kvCache.key, `${CLAIM_PREFIX}${escapeLike(userid)}:%`));
    const result = new Set<string>();
    for (const row of rows) {
      const expiresAt =
        row.expiresAt instanceof Date ? row.expiresAt : new Date(String(row.expiresAt ?? ''));
      if (Number.isFinite(expiresAt.getTime()) && expiresAt.getTime() <= now.getTime()) continue;
      if (Array.isArray(row.value)) {
        for (const v of row.value) if (typeof v === 'string') result.add(v);
      }
    }
    return result;
  } catch (err) {
    console.warn('[opp-claim] read recent failed:', err instanceof Error ? err.message : err);
    return new Set();
  }
}

/**
 * 读最近有领取记录的**日期**（用来算连续天数）。
 *
 * 和 readRecentClaims 扫同一批 key，但那个函数只回 fullName 集合、丢掉了日期。
 * 连续天数是「签到」语义，不新增表：kv key 里本来就带北京日。
 * TTL 14 天，所以最多能数出 14 天连续——成长条最高档是 12 天起，够用。
 */
export async function readClaimDays(userid: string, now: Date = new Date()): Promise<Set<string>> {
  try {
    const prefix = `${CLAIM_PREFIX}${userid}:`;
    const rows = await db()
      .select({ key: kvCache.key, expiresAt: kvCache.expiresAt })
      .from(kvCache)
      .where(like(kvCache.key, `${escapeLike(prefix)}%`));
    const days = new Set<string>();
    for (const row of rows) {
      const expiresAt =
        row.expiresAt instanceof Date ? row.expiresAt : new Date(String(row.expiresAt ?? ''));
      if (Number.isFinite(expiresAt.getTime()) && expiresAt.getTime() <= now.getTime()) continue;
      const date = row.key.slice(prefix.length);
      if (/^\d{4}-\d{2}-\d{2}$/.test(date)) days.add(date);
    }
    return days;
  } catch (err) {
    console.warn('[opp-claim] read days failed:', err instanceof Error ? err.message : err);
    return new Set();
  }
}

/**
 * 领取结果：
 * - fresh：这次真的写入了（新领到）；
 * - already：之前已经领过（重放/重复请求）；
 * - failed：写库失败——**必须让前端知道**，否则面板会把奖品重新藏起来。
 */
export type ClaimResult = 'fresh' | 'already' | 'failed';

/**
 * 记录领取一个项目（幂等）：已领过则不动。
 * 写失败和「已领过」必须分开返回：前者前端要重试，后者不要重复提示。
 */
export async function claimOpportunity(
  userid: string,
  fullName: string,
  now: Date = new Date(),
): Promise<ClaimResult> {
  try {
    const key = claimKey(userid, shanghaiToday(now));
    const existing = await readClaims(userid, now);
    if (existing.has(fullName)) return 'already';
    const next = [...existing, fullName];
    const expiresAt = new Date(now.getTime() + CLAIM_TTL_MS);
    await db()
      .insert(kvCache)
      .values({ key, value: next, expiresAt })
      .onConflictDoUpdate({
        target: kvCache.key,
        set: { value: next, expiresAt },
      });
    return 'fresh';
  } catch (err) {
    console.warn('[opp-claim] write failed:', err instanceof Error ? err.message : err);
    return 'failed';
  }
}
