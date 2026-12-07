import { eq } from 'drizzle-orm';
import { db } from '../db/client.js';
import { kvCache } from '../db/schema.js';
import { shanghaiToday } from '../agent/time.js';

/**
 * 「换一批」的闸门。
 *
 * 换一批是真花钱的动作（重跑一次联想，可能带一次 LLM 调用），
 * 而按钮就摆在首屏——不设闸，一个人连点十下就是十次调用。
 *
 * 两道：2 秒冷却 + 每天 3 次。
 * 冷却只防「手抖连点」——用户点两下发现没反应再点，10 分钟太像惩罚；
 * 真正的成本闸是每日 3 次，2 秒足够挡住重复提交，也足够让人再点一次。
 */

const PREFIX = 'opp-shuffle:v1:';
const COOLDOWN_MS = 2 * 1000;
const DAILY_MAX = 3;
const TTL_MS = 24 * 60 * 60 * 1000;

export interface ShuffleGate {
  ok: boolean;
  /** 不通过时：还要等几秒（冷却）。 */
  waitSec: number;
  /** 今天还剩几次。 */
  left: number;
  reason: 'ok' | 'cooldown' | 'limit';
}

interface ShuffleState {
  /** 上次换的成功时刻（epoch ms）。 */
  at: number;
  count: number;
}

function key(userid: string, date: string): string {
  return `${PREFIX}${userid}:${date}`;
}

function parse(value: unknown): ShuffleState {
  if (typeof value !== 'object' || value === null) return { at: 0, count: 0 };
  const raw = value as { at?: unknown; count?: unknown };
  return {
    at: typeof raw.at === 'number' && Number.isFinite(raw.at) ? raw.at : 0,
    count: typeof raw.count === 'number' && Number.isFinite(raw.count) ? raw.count : 0,
  };
}

/** 只读不写：页面要提前显示「今天还剩 2 次」。 */
export async function readShuffleGate(
  userid: string,
  now: Date = new Date(),
): Promise<ShuffleGate> {
  try {
    const rows = await db()
      .select({ value: kvCache.value, expiresAt: kvCache.expiresAt })
      .from(kvCache)
      .where(eq(kvCache.key, key(userid, shanghaiToday(now))))
      .limit(1);
    const row = rows[0];
    const expiresAt =
      row?.expiresAt instanceof Date ? row.expiresAt : new Date(String(row?.expiresAt ?? ''));
    const state =
      row && (!Number.isFinite(expiresAt.getTime()) || expiresAt.getTime() > now.getTime())
        ? parse(row.value)
        : { at: 0, count: 0 };
    const left = Math.max(0, DAILY_MAX - state.count);
    if (left === 0) return { ok: false, waitSec: 0, left, reason: 'limit' };
    const since = now.getTime() - state.at;
    if (state.at > 0 && since < COOLDOWN_MS) {
      return { ok: false, waitSec: Math.ceil((COOLDOWN_MS - since) / 1000), left, reason: 'cooldown' };
    }
    return { ok: true, waitSec: 0, left, reason: 'ok' };
  } catch (err) {
    // 读不到就放行：宁可能被多按一次，也别让功能直接不可用
    console.warn('[opp-shuffle] read failed:', err instanceof Error ? err.message : err);
    return { ok: true, waitSec: 0, left: DAILY_MAX, reason: 'ok' };
  }
}

/** 检查并占坑。只有真正放行才写，被拦下不计次数。 */
export async function takeShuffle(
  userid: string,
  now: Date = new Date(),
): Promise<ShuffleGate> {
  const gate = await readShuffleGate(userid, now);
  if (!gate.ok) return gate;
  try {
    const rows = await db()
      .select({ value: kvCache.value })
      .from(kvCache)
      .where(eq(kvCache.key, key(userid, shanghaiToday(now))))
      .limit(1);
    const state = parse(rows[0]?.value);
    const next: ShuffleState = { at: now.getTime(), count: state.count + 1 };
    const expiresAt = new Date(now.getTime() + TTL_MS);
    await db()
      .insert(kvCache)
      .values({ key: key(userid, shanghaiToday(now)), value: next, expiresAt })
      .onConflictDoUpdate({ target: kvCache.key, set: { value: next, expiresAt } });
    return { ok: true, waitSec: 0, left: Math.max(0, DAILY_MAX - next.count), reason: 'ok' };
  } catch (err) {
    console.warn('[opp-shuffle] write failed:', err instanceof Error ? err.message : err);
    return { ok: true, waitSec: 0, left: gate.left, reason: 'ok' };
  }
}
