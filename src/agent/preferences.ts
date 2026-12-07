/**
 * 订阅偏好（subscribers.preferences）的唯一规范化入口。
 *
 * 为什么单独一个文件：读取侧（推送门控、简报构建）与展示侧（「我的订阅」）
 * 必须用同一套默认值和同一套清洗规则，否则「我的订阅」显示 09:00、
 * 实际按 10:00 推送——两处各写一遍迟早会漂。
 *
 * 全部是纯函数/常量：不碰 DB、不读 env。
 */

import { directionByAlias } from './directions.js';

/** 简报默认条数（用户未设置 digestCount 时）。8 = 企微 news 一条的上限。 */
export const DEFAULT_DIGEST_COUNT = 8;
/** 简报条数下限（「条数 N」指令在 handler 层拦截 0/负数；此处 clamp 兜底脏数据）。 */
export const MIN_DIGEST_COUNT = 1;
/** 简报条数上限：企微 news 一条最多 8 篇，多一条整条消息会被 45008 拒绝。 */
export const MAX_DIGEST_COUNT = 8;
/** 每日简报里机会条数的默认值 / 上下限（0 = 不推机会，只推热榜）。 */
export const DEFAULT_OPPORTUNITY_COUNT = 3;
export const MIN_OPPORTUNITY_COUNT = 0;
export const MAX_OPPORTUNITY_COUNT = 3;
/** 简报默认推送时间（北京时间 HH:MM）。 */
export const DEFAULT_PUSH_TIME = '09:00';
/**
 * 推送时间只开放整点 / 半点：定时器每 30 分钟一 tick，更细的分钟数
 * 既无法兑现，也会让「10:15」实际 10:30 才发——假精度比粗粒度更伤人。
 */
export const MIN_PUSH_TIME = '09:00';
export const MAX_PUSH_TIME = '23:30';
/** 推送间隔下限（天）。 */
export const MIN_INTERVAL_DAYS = 1;
/** 推送间隔上限（天，成本护栏）。 */
export const MAX_INTERVAL_DAYS = 30;

/** pushTime 合法形态：24 小时制「HH:MM」（00:00–23:59）。 */
export const PUSH_TIME_RE = /^([01]\d|2[0-3]):[0-5]\d$/;

/** 偏好分隔/清洗用标点（与 parse-query 同一字符集）。 */
const KEYWORD_PUNCT_RE = /[。！？!?；;，,、()（）]/g;

/** 读取侧接受的原始形状（jsonb，字段可缺失或为脏值）。 */
export interface PreferencesInput {
  languages?: unknown;
  keywords?: unknown;
  topics?: unknown;
  digestCount?: unknown;
  /** 每日简报里最多放几条机会（0–3；缺省 3）。 */
  opportunityCount?: unknown;
  pushTime?: unknown;
  intervalDays?: unknown;
}

/** 规范化后的偏好：所有字段都有确定值。 */
export interface NormalizedPreferences {
  languages: string[];
  keywords: string[];
  /** 订阅方向（directions.ts 的 key，如 agent / frontend）。 */
  topics: string[];
  digestCount: number;
  opportunityCount: number;
  pushTime: string;
  intervalDays: number;
}

/**
 * 推送时间归一：只保留 09:00–23:30 的整点 / 半点。
 * 非半点分钟向上取整（10:15 → 10:30）——定时器每 30 分钟才 tick 一次，
 * 保留分钟精度只会让用户看到一个兑现不了的时间。
 */
export function normalizePushTime(value: unknown): string {
  if (typeof value !== 'string' || !PUSH_TIME_RE.test(value)) return DEFAULT_PUSH_TIME;
  const [hourText = '0', minuteText = '0'] = value.split(':');
  const hour = Number(hourText);
  const minute = Number(minuteText);
  let total = hour * 60 + minute;
  if (minute !== 0 && minute !== 30) total = Math.ceil(total / 30) * 30;
  const min = 9 * 60;
  const max = 23 * 60 + 30;
  total = Math.min(max, Math.max(min, total));
  return `${String(Math.floor(total / 60)).padStart(2, '0')}:${String(total % 60).padStart(2, '0')}`;
}

/**
 * preferences 运行时防御：字段缺失/非数组一律按空处理（languages 空 → 全量）；
 * keywords 去中英文标点后 trim/lowercase（读取侧清洗存量脏数据，逻辑与 parse-query 一致）；
 * languages 只 trim/lowercase（语言过滤逻辑不变）；
 * digestCount 非有限数字（含字符串/NaN/缺失）→ 默认 8，有限数字 → clamp 1–8；
 * opportunityCount 缺省 3，有限数字 → clamp 0–3；
 * pushTime 归一到 09:00–23:30 的整点/半点（见 normalizePushTime）；
 * intervalDays 非 1–30 整数 → 默认 1（Handler写入侧已拦截越界，此处兜底脏数据）。
 */
export function normalizePreferences(preferences: PreferencesInput): NormalizedPreferences {
  const list = (value: unknown): string[] =>
    Array.isArray(value)
      ? value.map((item) => String(item).trim().toLowerCase()).filter(Boolean)
      : [];
  const keywordList = (value: unknown): string[] =>
    Array.isArray(value)
      ? value
          .map((item) => String(item).replace(KEYWORD_PUNCT_RE, '').trim().toLowerCase())
          .filter(Boolean)
      : [];
  const rawCount = preferences.digestCount;
  const digestCount =
    typeof rawCount === 'number' && Number.isFinite(rawCount)
      ? Math.min(MAX_DIGEST_COUNT, Math.max(MIN_DIGEST_COUNT, Math.floor(rawCount)))
      : DEFAULT_DIGEST_COUNT;
  const rawOpportunityCount = preferences.opportunityCount;
  const opportunityCount =
    typeof rawOpportunityCount === 'number' && Number.isFinite(rawOpportunityCount)
      ? Math.min(
          MAX_OPPORTUNITY_COUNT,
          Math.max(MIN_OPPORTUNITY_COUNT, Math.floor(rawOpportunityCount)),
        )
      : DEFAULT_OPPORTUNITY_COUNT;
  const pushTime = normalizePushTime(preferences.pushTime);
  const rawInterval = preferences.intervalDays;
  const intervalDays =
    typeof rawInterval === 'number' &&
    Number.isInteger(rawInterval) &&
    rawInterval >= MIN_INTERVAL_DAYS &&
    rawInterval <= MAX_INTERVAL_DAYS
      ? rawInterval
      : 1;
  // 方向：只保留能映射到已知方向的 key（脏数据/旧关键词一律丢弃）。
  const topics: string[] = [];
  if (Array.isArray(preferences.topics)) {
    for (const raw of preferences.topics) {
      const direction = directionByAlias(String(raw));
      if (direction && !topics.includes(direction.key)) topics.push(direction.key);
    }
  }
  return {
    languages: list(preferences.languages),
    keywords: keywordList(preferences.keywords),
    topics,
    digestCount,
    opportunityCount,
    pushTime,
    intervalDays,
  };
}
