import { eq } from 'drizzle-orm';
import { db } from '../db/client.js';
import { kvCache } from '../db/schema.js';

/**
 * 塔罗模块共用的 KV 读写。
 * 过期行当作没有；写入统一 upsert，调用方只管 key / value / TTL。
 */
export async function readKv(key: string, now: Date): Promise<unknown | null> {
  const rows = await db()
    .select({ value: kvCache.value, expiresAt: kvCache.expiresAt })
    .from(kvCache)
    .where(eq(kvCache.key, key))
    .limit(1);
  const row = rows[0];
  if (row === undefined) return null;
  const expiresAt =
    row.expiresAt instanceof Date ? row.expiresAt : new Date(String(row.expiresAt));
  if (!Number.isFinite(expiresAt.getTime()) || expiresAt.getTime() <= now.getTime()) return null;
  return row.value;
}

export async function writeKv(
  key: string,
  value: unknown,
  ttlMs: number,
  now: Date,
): Promise<void> {
  const expiresAt = new Date(now.getTime() + ttlMs);
  await db()
    .insert(kvCache)
    .values({ key, value, expiresAt })
    .onConflictDoUpdate({ target: kvCache.key, set: { value, expiresAt } });
}
