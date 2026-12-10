import { eq } from 'drizzle-orm';
import { db } from '../db/client.js';
import { kvCache } from '../db/schema.js';
import { shanghaiToday } from '../agent/time.js';
import {
  fillSlots,
  TAROT_BY_ID,
  TAROT_LENS_CARDS,
  type TarotLens,
  type TarotReading,
} from './deck.js';

/**
 * 每日塔罗：每人每天三张，一人一副。
 *
 * 规则：
 * - 抽牌是**确定性**的：用户 × 北京日期 进去，同一副牌出来。
 *   所以刷新、换设备、KV 掉了，看到的都是同一组——「每天只发一次」是自然结果。
 * - 三个隐藏视角（自己 / 别人 / 今天的世界）各抽一张，视角标签不落到页面上。
 * - 一旦抽过就**不再改**：问题里的词槽值抽牌时定死并写进 KV，
 *   以后改文案库也不会把用户昨天的牌面换掉。
 * - 翻开只是把槽位记进 flipped；不重新抽、不重新发。
 */

const DAY_PREFIX = 'tarot:day:v1:';
const COL_PREFIX = 'tarot:col:v1:';
const DAY_TTL_MS = 3 * 24 * 60 * 60 * 1000;
const COL_TTL_MS = 365 * 24 * 60 * 60 * 1000;
const LENS_ORDER: TarotLens[] = ['self', 'others', 'world'];

/** 每天的牌数，也是卡片槽位下标范围。 */
export const TAROT_SLOTS = LENS_ORDER.length;

export interface DrawnCard {
  id: number;
  reversed: boolean;
  /** 已填好词槽的完整问题。 */
  question: string;
  good: string;
  bad: string;
}
export interface TarotDay {
  date: string;
  cards: DrawnCard[];
  /** 已翻开的槽位下标（0–2），只增不减。 */
  flipped: number[];
}
export interface TarotCollection {
  /** 已解锁的大阿卡纳编号。 */
  ids: number[];
}

/** FNV-1a 32 位：把「用户 + 日期」压成一个稳定的种子。 */
function hashSeed(text: string): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193);
  }
  return hash >>> 0;
}

/** mulberry32：小、快、确定性，足够抽牌，不用于任何安全场景。 */
function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function pick<T>(rng: () => number, values: readonly T[]): T {
  return values[Math.floor(rng() * values.length)];
}

function resolveReading(reading: TarotReading, rng: () => number): {
  question: string;
  good: string;
  bad: string;
} {
  return {
    question: fillSlots(reading, (values) => pick(rng, values)),
    good: reading.good,
    bad: reading.bad,
  };
}

/**
 * 纯函数：给定用户与北京日期，生成三张牌（不读不写存储）。
 * 词槽值的抽取顺序固定，所以同一输入永远同一结果。
 */
export function drawForUser(userid: string, date: string): TarotDay {
  const rng = mulberry32(hashSeed(`tarot:v1:${userid}:${date}`));
  const cards = LENS_ORDER.map((lens) => {
    const id = pick(rng, TAROT_LENS_CARDS[lens]);
    const card = TAROT_BY_ID.get(id);
    if (card === undefined) throw new Error(`tarot deck missing card ${id}`);
    const reversed = rng() < 0.5;
    const { question, good, bad } = resolveReading(reversed ? card.reversed : card.upright, rng);
    return { id, reversed, question, good, bad };
  });
  return { date, cards, flipped: [] };
}

function dayKey(userid: string, date: string): string {
  return `${DAY_PREFIX}${userid}:${date}`;
}
function colKey(userid: string): string {
  return `${COL_PREFIX}${userid}`;
}

function isString(value: unknown): value is string {
  return typeof value === 'string' && value !== '';
}

/** 读回来的数据可能来自旧版本；形状不对就当没抽过，重新生成。 */
function parseDay(value: unknown, date: string): TarotDay | null {
  if (typeof value !== 'object' || value === null) return null;
  const raw = value as { date?: unknown; cards?: unknown; flipped?: unknown };
  if (raw.date !== date || !Array.isArray(raw.cards) || raw.cards.length !== TAROT_SLOTS) {
    return null;
  }
  const cards: DrawnCard[] = [];
  for (const item of raw.cards) {
    if (typeof item !== 'object' || item === null) return null;
    const card = item as Record<string, unknown>;
    if (
      typeof card.id !== 'number' ||
      !TAROT_BY_ID.has(card.id) ||
      typeof card.reversed !== 'boolean' ||
      !isString(card.question) ||
      !isString(card.good) ||
      !isString(card.bad)
    ) {
      return null;
    }
    cards.push({
      id: card.id,
      reversed: card.reversed,
      question: card.question,
      good: card.good,
      bad: card.bad,
    });
  }
  const flipped = Array.isArray(raw.flipped)
    ? [...new Set(raw.flipped.filter((n): n is number => Number.isInteger(n) && n >= 0 && n < TAROT_SLOTS))]
    : [];
  return { date, cards, flipped };
}

function parseCollection(value: unknown): TarotCollection {
  if (typeof value !== 'object' || value === null) return { ids: [] };
  const raw = value as { ids?: unknown };
  const ids = Array.isArray(raw.ids)
    ? [...new Set(raw.ids.filter((n): n is number => Number.isInteger(n) && TAROT_BY_ID.has(n)))].sort(
        (a, b) => a - b,
      )
    : [];
  return { ids };
}

async function readKv(key: string, now: Date): Promise<unknown | null> {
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

async function writeKv(key: string, value: unknown, ttlMs: number, now: Date): Promise<void> {
  const expiresAt = new Date(now.getTime() + ttlMs);
  await db()
    .insert(kvCache)
    .values({ key, value, expiresAt })
    .onConflictDoUpdate({ target: kvCache.key, set: { value, expiresAt } });
}

/**
 * 取今天的牌：有存档就用存档（哪怕文案库后来变了），没有就生成并落库。
 * 读写失败不挡人玩：退化成内存里现抽的一副，只是刷新后可能重来。
 */
export async function ensureDailyDraw(
  userid: string,
  now: Date = new Date(),
): Promise<TarotDay> {
  const date = shanghaiToday(now);
  try {
    const stored = parseDay(await readKv(dayKey(userid, date), now), date);
    if (stored !== null) return stored;
  } catch (err) {
    console.warn('[tarot] read day failed:', err instanceof Error ? err.message : err);
  }
  const fresh = drawForUser(userid, date);
  try {
    await writeKv(dayKey(userid, date), fresh, DAY_TTL_MS, now);
  } catch (err) {
    console.warn('[tarot] write day failed:', err instanceof Error ? err.message : err);
  }
  return fresh;
}

/** 已解锁的牌（「我的」页集卡格用）。读不到就是空集。 */
export async function readTarotCollection(
  userid: string,
  now: Date = new Date(),
): Promise<TarotCollection> {
  try {
    return parseCollection(await readKv(colKey(userid), now));
  } catch (err) {
    console.warn('[tarot] read collection failed:', err instanceof Error ? err.message : err);
    return { ids: [] };
  }
}

export interface FlipResult {
  day: TarotDay;
  collection: TarotCollection;
  /** 这一次是不是首次翻开（重复点是幂等的，不再写库）。 */
  fresh: boolean;
}

/**
 * 翻开第 slot 张牌。重复点同一位是幂等的；顺带把这张牌收进收藏。
 * slot 越界返回 null（调用方回 400）。
 */
export async function flipTarotCard(
  userid: string,
  slot: number,
  now: Date = new Date(),
): Promise<FlipResult | null> {
  if (!Number.isInteger(slot) || slot < 0 || slot >= TAROT_SLOTS) return null;
  const day = await ensureDailyDraw(userid, now);
  const collection = await readTarotCollection(userid, now);
  if (day.flipped.includes(slot)) return { day, collection, fresh: false };

  const nextDay: TarotDay = { ...day, flipped: [...day.flipped, slot].sort((a, b) => a - b) };
  const cardId = day.cards[slot].id;
  const nextCollection: TarotCollection = {
    ids: [...new Set([...collection.ids, cardId])].sort((a, b) => a - b),
  };
  try {
    await writeKv(dayKey(userid, day.date), nextDay, DAY_TTL_MS, now);
    await writeKv(colKey(userid), nextCollection, COL_TTL_MS, now);
  } catch (err) {
    console.warn('[tarot] write flip failed:', err instanceof Error ? err.message : err);
  }
  return { day: nextDay, collection: nextCollection, fresh: true };
}
