import { randomInt } from 'node:crypto';
import { eq } from 'drizzle-orm';
import { db } from '../db/client.js';
import { kvCache } from '../db/schema.js';

/**
 * 面板新设备的「本人确认」。
 *
 * 为什么不用「第一条链接自动绑定」：链接可能在打开前就被转发，谁先打开谁
 * 成为主人。验证码只发到 token 主人的企业微信，转发对象拿不到验证码，
 * 也就拿不到绑定——首开窗口用身份闭环关掉。
 *
 * 流程：
 * 1. 新设备打开私人链接 → 先落到公开加入页，点「验证这台设备」后由本人
 *    主动点「发送验证码」→ 生成 6 位验证码，写 pending，给主人发企微消息；
 * 2. 主人在同一页输入验证码；
 * 3. 校验通过就登记设备、写 token 绑定、渲染面板。
 *
 * 防刷：同一用户 60 秒内最多发一条验证码；pending 3 分钟过期；
 * 一条 pending 最多错 5 次。验证码按 userid 分 key——别人猜到也批不了你的请求。
 */

const PENDING_PREFIX = 'panel-approve:v1:';
const CODE_PREFIX = 'panel-approve-code:v1:';
const LATEST_PREFIX = 'panel-approve-latest:v1:';
const SENT_PREFIX = 'panel-approve-sent:v1:';

export const APPROVAL_TTL_MS = 3 * 60 * 1000;
const SENT_THROTTLE_MS = 60 * 1000;
/** 6 位数字：用户在企业微信里收到，回到打开面板的页面输入。 */
const CODE_LENGTH = 6;
const CODE_SPACE = 10 ** CODE_LENGTH;
/** 一条 pending 最多试 5 次；错满作废，逼用户重新获取，挡暴力猜码。 */
const MAX_ATTEMPTS = 5;

export type ApprovalDecision = 'approve' | 'deny';
export type ApprovalStatus = 'pending' | 'approved' | 'denied';

export interface PendingApproval {
  code: string;
  userid: string;
  tokenHash: string;
  sidHash: string;
  platform: string;
  status: ApprovalStatus;
  createdAt: string;
  /** 已输错的次数；旧记录没这个字段，按 0 算。 */
  attempts?: number;
}

export function pendingKey(tokenHash: string, sidHash: string): string {
  return `${PENDING_PREFIX}${tokenHash}:${sidHash}`;
}

export function codeKey(userid: string, code: string): string {
  return `${CODE_PREFIX}${userid}:${code}`;
}

function latestKey(userid: string): string {
  return `${LATEST_PREFIX}${userid}`;
}

function sentKey(userid: string): string {
  return `${SENT_PREFIX}${userid}`;
}

function isPending(value: unknown): value is PendingApproval {
  if (typeof value !== 'object' || value === null) return false;
  const v = value as Record<string, unknown>;
  return (
    typeof v.code === 'string' &&
    typeof v.userid === 'string' &&
    typeof v.tokenHash === 'string' &&
    typeof v.sidHash === 'string' &&
    typeof v.platform === 'string' &&
    (v.status === 'pending' || v.status === 'approved' || v.status === 'denied') &&
    typeof v.createdAt === 'string' &&
    (v.attempts === undefined || typeof v.attempts === 'number')
  );
}

function expiresAtOf(value: Date | string | null | undefined): number {
  if (value instanceof Date) return value.getTime();
  return new Date(String(value ?? '')).getTime();
}

async function readRow(key: string): Promise<{ value: unknown; expiresAt: number } | null> {
  const [row] = await db()
    .select({ value: kvCache.value, expiresAt: kvCache.expiresAt })
    .from(kvCache)
    .where(eq(kvCache.key, key))
    .limit(1);
  if (!row) return null;
  return { value: row.value, expiresAt: expiresAtOf(row.expiresAt) };
}

/** 读某条 pending；过期当作不存在。读库失败向上抛，由 handler 回 503。 */
async function readPending(
  tokenHash: string,
  sidHash: string,
  now: number,
): Promise<PendingApproval | null> {
  const row = await readRow(pendingKey(tokenHash, sidHash));
  if (!row || row.expiresAt <= now) return null;
  return isPending(row.value) ? row.value : null;
}

async function writePending(pending: PendingApproval, now: number): Promise<void> {
  const key = pendingKey(pending.tokenHash, pending.sidHash);
  const expiresAt = new Date(now + APPROVAL_TTL_MS);
  await db()
    .insert(kvCache)
    .values({ key, value: pending, expiresAt })
    .onConflictDoUpdate({ target: kvCache.key, set: { value: pending, expiresAt } });
}

export type BeginApproval =
  | { kind: 'waiting'; code: string }
  | { kind: 'new'; code: string }
  | { kind: 'approved' }
  | { kind: 'denied' }
  | { kind: 'throttled' };

/**
 * 开始或继续一次确认：
 * - 同一设备已有 pending → waiting（不重复发消息）；
 * - 已通过/已拒绝 → 直接返回状态；
 * - 没有 pending 且不在节流窗口 → 新请求（调用方负责发确认消息）；
 * - 节流中 → throttled。
 *
 * 注意：新请求只写 pending/编号，不写节流标记——必须等消息真的发出去，
 * 调用方再 markApprovalSent，否则发送失败会把本人锁在 60 秒外面。
 */
export async function beginApproval(params: {
  userid: string;
  tokenHash: string;
  sidHash: string;
  platform: string;
  now?: number;
}): Promise<BeginApproval> {
  const now = params.now ?? Date.now();
  const existing = await readPending(params.tokenHash, params.sidHash, now);
  if (existing) {
    if (existing.status === 'approved') return { kind: 'approved' };
    if (existing.status === 'denied') return { kind: 'denied' };
    return { kind: 'waiting', code: existing.code };
  }

  const sent = await readRow(sentKey(params.userid));
  if (sent && sent.expiresAt > now) return { kind: 'throttled' };

  const code = await createCode(params.userid, params.tokenHash, params.sidHash, now);
  const pending: PendingApproval = {
    code,
    userid: params.userid,
    tokenHash: params.tokenHash,
    sidHash: params.sidHash,
    platform: params.platform,
    status: 'pending',
    createdAt: new Date(now).toISOString(),
  };
  await writePending(pending, now);
  const latest = { code, tokenHash: params.tokenHash, sidHash: params.sidHash };
  const latestExpiresAt = new Date(now + APPROVAL_TTL_MS);
  await db()
    .insert(kvCache)
    .values({
      key: latestKey(params.userid),
      value: latest,
      expiresAt: latestExpiresAt,
    })
    .onConflictDoUpdate({
      target: kvCache.key,
      // 续期：最新指针必须跟着最近一次请求走，否则第二条请求会在
      // 第一条的 3 分钟节点提前失效。
      set: { value: latest, expiresAt: latestExpiresAt },
    });
  return { kind: 'new', code };
}

/** 生成一个当前用户名下不冲突的 6 位验证码。 */
async function createCode(
  userid: string,
  tokenHash: string,
  sidHash: string,
  now: number,
): Promise<string> {
  for (let attempt = 0; attempt < 6; attempt += 1) {
    const code = randomInt(0, CODE_SPACE).toString().padStart(CODE_LENGTH, '0');
    const row = await readRow(codeKey(userid, code));
    if (row && row.expiresAt > now) continue;
    await db()
      .insert(kvCache)
      .values({
        key: codeKey(userid, code),
        value: { tokenHash, sidHash },
        expiresAt: new Date(now + APPROVAL_TTL_MS),
      })
      .onConflictDoUpdate({
        target: kvCache.key,
        set: { value: { tokenHash, sidHash }, expiresAt: new Date(now + APPROVAL_TTL_MS) },
      });
    return code;
  }
  throw new Error('approval code collision');
}

/** 确认消息发送成功后调用：60 秒内不再给同一用户发新的确认消息。 */
export async function markApprovalSent(
  userid: string,
  now: number = Date.now(),
): Promise<void> {
  await db()
    .insert(kvCache)
    .values({
      key: sentKey(userid),
      value: { at: new Date(now).toISOString() },
      expiresAt: new Date(now + SENT_THROTTLE_MS),
    })
    .onConflictDoUpdate({
      target: kvCache.key,
      set: { value: { at: new Date(now).toISOString() }, expiresAt: new Date(now + SENT_THROTTLE_MS) },
    });
}

/** 确认消息没发出去：撤掉这条 pending，让用户刷新后能重试。 */
export async function cancelApproval(tokenHash: string, sidHash: string): Promise<void> {
  const pending = await readPending(tokenHash, sidHash, Date.now());
  await db().delete(kvCache).where(eq(kvCache.key, pendingKey(tokenHash, sidHash)));
  if (pending) {
    await db().delete(kvCache).where(eq(kvCache.key, codeKey(pending.userid, pending.code)));
  }
}

export type ApprovalState = 'pending' | 'approved' | 'denied' | 'expired';

/** 给等待页轮询用：只按 token + 本机 sid 查，不暴露别的设备。 */
export async function readApprovalState(
  tokenHash: string,
  sidHash: string,
  now: number = Date.now(),
): Promise<ApprovalState> {
  const pending = await readPending(tokenHash, sidHash, now);
  return pending ? pending.status : 'expired';
}

/** 企微验证码消息的文案：只发码，不让用户回「允许」。 */
export function approvalMessage(code: string, platform: string): string {
  return [
    `你的 Pulse 面板验证码：${code}`,
    `在打开面板的页面输入即可，3 分钟内有效。`,
    `设备：${platform}。不是你本人操作就忽略这条消息，别把验证码发给任何人。`,
  ].join('\n');
}

/** 距下次可重发还有多少毫秒；0 = 现在就能发。 */
export async function approvalThrottleRemaining(
  userid: string,
  now: number = Date.now(),
): Promise<number> {
  const row = await readRow(sentKey(userid));
  return row && row.expiresAt > now ? Math.max(0, row.expiresAt - now) : 0;
}

export type VerifyApprovalResult =
  | { kind: 'approved' }
  | { kind: 'denied' }
  | { kind: 'expired' }
  | { kind: 'wrong'; remaining: number }
  | { kind: 'too_many' };

/**
 * 校验用户在页面上输入的验证码。
 *
 * 只按 token + 本机 sid 找 pending——验证码和 pending 绑定，别人拿你的码
 * 在另一台设备上也用不了。输错计数写回 pending；满 5 次直接作废，
 * 用户必须重新获取一条新的。
 */
export async function verifyApprovalCode(
  tokenHash: string,
  sidHash: string,
  code: string,
  now: number = Date.now(),
): Promise<VerifyApprovalResult> {
  const pending = await readPending(tokenHash, sidHash, now);
  if (!pending) return { kind: 'expired' };
  if (pending.status === 'approved') return { kind: 'approved' };
  if (pending.status === 'denied') return { kind: 'denied' };

  const submitted = code.trim();
  if (submitted !== pending.code) {
    const attempts = (pending.attempts ?? 0) + 1;
    if (attempts >= MAX_ATTEMPTS) {
      await db().delete(kvCache).where(eq(kvCache.key, pendingKey(tokenHash, sidHash)));
      await db().delete(kvCache).where(eq(kvCache.key, codeKey(pending.userid, pending.code)));
      return { kind: 'too_many' };
    }
    await writePending({ ...pending, attempts }, now);
    return { kind: 'wrong', remaining: MAX_ATTEMPTS - attempts };
  }

  await writePending({ ...pending, status: 'approved', attempts: pending.attempts ?? 0 }, now);
  return { kind: 'approved' };
}

export interface ResolveResult {
  ok: boolean;
  text: string;
}

/**
 * 处理主人在微信里的回复。
 * 有编号按编号找；没编号就用最近一次请求（只有一个待确认时最顺手）。
 */
export async function resolveApproval(
  userid: string,
  decision: ApprovalDecision,
  code?: string,
  now: number = Date.now(),
): Promise<ResolveResult> {
  let target: { tokenHash: string; sidHash: string } | null = null;

  if (code !== undefined) {
    const row = await readRow(codeKey(userid, code));
    if (row && row.expiresAt > now) {
      const value = row.value as { tokenHash?: unknown; sidHash?: unknown } | null;
      if (typeof value?.tokenHash === 'string' && typeof value.sidHash === 'string') {
        target = { tokenHash: value.tokenHash, sidHash: value.sidHash };
      }
    }
    if (target === null) {
      return { ok: false, text: `没有找到编号 ${code} 的待确认请求，可能已经过期。` };
    }
  } else {
    const row = await readRow(latestKey(userid));
    const value = row?.value as { tokenHash?: unknown; sidHash?: unknown } | null;
    if (row && row.expiresAt > now && typeof value?.tokenHash === 'string' && typeof value.sidHash === 'string') {
      target = { tokenHash: value.tokenHash, sidHash: value.sidHash };
    }
    if (target === null) {
      return { ok: false, text: '现在没有待确认的面板请求。' };
    }
  }

  const pending = await readPending(target.tokenHash, target.sidHash, now);
  if (!pending) {
    return { ok: false, text: '这条请求已经过期了，回到设备上刷新页面会重新发起。' };
  }
  if (pending.status !== 'pending') {
    return {
      ok: false,
      text: pending.status === 'approved' ? '这条请求已经允许过了。' : '这条请求已经拒绝过了。',
    };
  }

  const next: PendingApproval = {
    ...pending,
    status: decision === 'approve' ? 'approved' : 'denied',
  };
  await writePending(next, now);

  return decision === 'approve'
    ? { ok: true, text: '已允许。回到那台设备刷新页面即可打开面板。' }
    : { ok: true, text: '已拒绝这次面板打开请求。' };
}
