/**
 * 用户自己 Key 的每日互动上限（成本护栏）。
 *
 * 为什么需要：用户配了自己的 Key 后，一句话可能触发解析、工具链、简介好几次
 * 模型调用。消息级限流（rate-limit.ts 的 200 条/天）挡不住单条消息里的多次
 * 调用，也不该由运营方替用户决定花多少。这个上限让用户自己设一个每日预算。
 *
 * 定位（写进面板文案）：**只限损，不防泄露**。它限制的是「一天最多用几次」，
 * 不是 Key 的安全边界——Key 仍然加密存储，泄露风险靠保管，不靠次数。
 *
 * 计数放 kv_cache（与 rate-limit 同一个原子累加器），按北京日期换桶：
 * - `llm-budget:v1:<userid>:<YYYYMMDD>` 互动次数
 * - `llm-budget-notice:v1:<userid>:<YYYYMMDD>` 超限提示是否已发过（每天只发一次）
 *
 * 存储故障时 **fail-open**：这是成本护栏，不是权限；DB 抖一下不该把用户
 * 花钱买的互动全部挡掉。
 */
import { kvQuotaStore, shanghaiDayKey, type QuotaStore } from './rate-limit.js';
import { readSubscription } from './subscription-store.js';

/** 未设置时的默认每日互动次数。 */
export const DEFAULT_LLM_DAILY_LIMIT = 50;
/** 允许用户设置的范围。 */
export const MIN_LLM_DAILY_LIMIT = 1;
export const MAX_LLM_DAILY_LIMIT = 500;
/** preferences JSONB 里的键（不新增数据库列，读写都走 mergePreferences）。 */
export const LLM_DAILY_LIMIT_PREF_KEY = 'llmDailyLimit';
const BUDGET_TTL_MS = 2 * 24 * 60 * 60 * 1000;

/** 把用户设置归一为 1–500 的整数；未设置/脏数据 → 默认 50。 */
export function normalizeLlmDailyLimit(value: unknown): number {
  if (value === null || value === undefined || value === '') {
    return DEFAULT_LLM_DAILY_LIMIT;
  }
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n)) return DEFAULT_LLM_DAILY_LIMIT;
  return Math.min(MAX_LLM_DAILY_LIMIT, Math.max(MIN_LLM_DAILY_LIMIT, Math.floor(n)));
}

/** 读用户设置的每日上限；读不到按默认值（fail-open）。 */
export async function readLlmDailyLimit(userid: string): Promise<number> {
  try {
    const snapshot = await readSubscription(userid);
    return normalizeLlmDailyLimit(snapshot?.preferences[LLM_DAILY_LIMIT_PREF_KEY]);
  } catch (err) {
    console.warn('readLlmDailyLimit failed (use default):', err);
    return DEFAULT_LLM_DAILY_LIMIT;
  }
}

export interface LlmBudgetDecision {
  allowed: boolean;
  /** 今天已用次数（含这次）。 */
  used: number;
  limit: number;
}

const budgetKey = (userid: string, now: Date): string =>
  `llm-budget:v1:${userid}:${shanghaiDayKey(now)}`;
const noticeKey = (userid: string, now: Date): string =>
  `llm-budget-notice:v1:${userid}:${shanghaiDayKey(now)}`;

/**
 * 记一次互动并判断是否还在预算内。
 * `limit` 可显式传入（测试/调用方已读过设置时少一次 DB 往返）。
 */
export async function consumeLlmBudget(
  userid: string,
  now: Date = new Date(),
  store: QuotaStore = kvQuotaStore,
  limit?: number,
): Promise<LlmBudgetDecision> {
  const cap = limit ?? (await readLlmDailyLimit(userid));
  try {
    const used = await store.increment(budgetKey(userid, now), BUDGET_TTL_MS);
    return { allowed: used <= cap, used, limit: cap };
  } catch (err) {
    console.warn('llm budget counter failed (fail-open):', err);
    return { allowed: true, used: 0, limit: cap };
  }
}

/** 超限提示每天只发一次；返回 true 表示这次该发。 */
export async function claimLlmBudgetNotice(
  userid: string,
  now: Date = new Date(),
  store: QuotaStore = kvQuotaStore,
): Promise<boolean> {
  try {
    const count = await store.increment(noticeKey(userid, now), BUDGET_TTL_MS);
    return count === 1;
  } catch (err) {
    console.warn('llm budget notice claim failed:', err);
    return false;
  }
}

/** 超限时发的一条提示（独立消息，不拼进结果）。 */
export function llmBudgetNotice(limit: number): string {
  return `⏳ 今天的 AI 互动额度（${limit} 次）用完了，先按免费规则帮你搜，明天 0 点恢复。想多留一点余量，可在面板「AI 模型」里调高上限。`;
}
