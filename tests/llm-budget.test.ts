import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { QuotaStore } from '../src/agent/rate-limit';
/**
 * 每日互动上限：纯计数 + 归一化，不连库、不触网。
 * 订阅偏好读取打桩；QuotaStore 用内存实现（与 rate-limit 的单测同一思路）。
 */
const mocks = vi.hoisted(() => ({
  readSubscription: vi.fn(),
}));

vi.mock('../src/agent/subscription-store', () => ({
  readSubscription: mocks.readSubscription,
}));

import {
  DEFAULT_LLM_DAILY_LIMIT,
  LLM_DAILY_LIMIT_PREF_KEY,
  MAX_LLM_DAILY_LIMIT,
  MIN_LLM_DAILY_LIMIT,
  claimLlmBudgetNotice,
  consumeLlmBudget,
  llmBudgetNotice,
  normalizeLlmDailyLimit,
  readLlmDailyLimit,
} from '../src/agent/llm-budget';

function memoryStore(): { store: QuotaStore; counts: Map<string, number> } {
  const counts = new Map<string, number>();
  const store: QuotaStore = {
    async increment(key: string): Promise<number> {
      const next = (counts.get(key) ?? 0) + 1;
      counts.set(key, next);
      return next;
    },
  };
  return { store, counts };
}

const DAY1 = new Date('2026-12-09T02:00:00Z'); // 北京 12-09 10:00
const DAY2 = new Date('2026-12-10T02:00:00Z');

beforeEach(() => {
  mocks.readSubscription.mockReset();
  mocks.readSubscription.mockResolvedValue(null);
});

describe('normalizeLlmDailyLimit', () => {
  it('未设置 / 脏数据 → 默认 50', () => {
    expect(DEFAULT_LLM_DAILY_LIMIT).toBe(50);
    expect(normalizeLlmDailyLimit(undefined)).toBe(50);
    expect(normalizeLlmDailyLimit(null)).toBe(50);
    expect(normalizeLlmDailyLimit('')).toBe(50);
    expect(normalizeLlmDailyLimit('abc')).toBe(50);
    expect(normalizeLlmDailyLimit(Number.NaN)).toBe(50);
  });

  it('夹在 1–500 并取整', () => {
    expect(MIN_LLM_DAILY_LIMIT).toBe(1);
    expect(MAX_LLM_DAILY_LIMIT).toBe(500);
    expect(normalizeLlmDailyLimit(0)).toBe(1);
    expect(normalizeLlmDailyLimit(-3)).toBe(1);
    expect(normalizeLlmDailyLimit(501)).toBe(500);
    expect(normalizeLlmDailyLimit(30.9)).toBe(30);
    expect(normalizeLlmDailyLimit('25')).toBe(25);
  });
});

describe('readLlmDailyLimit', () => {
  it('从 preferences 的 llmDailyLimit 读取', async () => {
    mocks.readSubscription.mockResolvedValue({
      active: true,
      preferences: { [LLM_DAILY_LIMIT_PREF_KEY]: 30 },
    });

    await expect(readLlmDailyLimit('alice')).resolves.toBe(30);
  });

  it('没有设置 → 默认 50', async () => {
    mocks.readSubscription.mockResolvedValue({ active: true, preferences: {} });

    await expect(readLlmDailyLimit('alice')).resolves.toBe(DEFAULT_LLM_DAILY_LIMIT);
  });

  it('读库失败 → fail-open 用默认值', async () => {
    mocks.readSubscription.mockRejectedValue(new Error('db down'));

    await expect(readLlmDailyLimit('alice')).resolves.toBe(DEFAULT_LLM_DAILY_LIMIT);
  });
});

describe('consumeLlmBudget', () => {
  it('预算内放行，次数逐次累加', async () => {
    const { store } = memoryStore();

    await expect(consumeLlmBudget('alice', DAY1, store, 2)).resolves.toEqual({
      allowed: true,
      used: 1,
      limit: 2,
    });
    await expect(consumeLlmBudget('alice', DAY1, store, 2)).resolves.toEqual({
      allowed: true,
      used: 2,
      limit: 2,
    });
    await expect(consumeLlmBudget('alice', DAY1, store, 2)).resolves.toEqual({
      allowed: false,
      used: 3,
      limit: 2,
    });
  });

  it('按北京日期换桶：第二天重新计数；不同用户互不影响', async () => {
    const { store } = memoryStore();
    await consumeLlmBudget('alice', DAY1, store, 1);
    await expect(consumeLlmBudget('alice', DAY1, store, 1)).resolves.toMatchObject({
      allowed: false,
    });
    await expect(consumeLlmBudget('alice', DAY2, store, 1)).resolves.toMatchObject({
      allowed: true,
      used: 1,
    });
    await expect(consumeLlmBudget('bob', DAY1, store, 1)).resolves.toMatchObject({
      allowed: true,
      used: 1,
    });
  });

  it('计数存储故障 → fail-open（成本护栏不挡服务）', async () => {
    const store: QuotaStore = {
      async increment() {
        throw new Error('kv down');
      },
    };

    await expect(consumeLlmBudget('alice', DAY1, store, 1)).resolves.toMatchObject({
      allowed: true,
      limit: 1,
    });
  });

  it('不传 limit 时读用户设置', async () => {
    mocks.readSubscription.mockResolvedValue({
      active: true,
      preferences: { [LLM_DAILY_LIMIT_PREF_KEY]: 10 },
    });
    const { store } = memoryStore();

    await expect(consumeLlmBudget('alice', DAY1, store)).resolves.toMatchObject({
      limit: 10,
    });
  });
});

describe('claimLlmBudgetNotice', () => {
  it('同一天只有第一次返回 true', async () => {
    const { store } = memoryStore();
    await expect(claimLlmBudgetNotice('alice', DAY1, store)).resolves.toBe(true);
    await expect(claimLlmBudgetNotice('alice', DAY1, store)).resolves.toBe(false);
    await expect(claimLlmBudgetNotice('alice', DAY2, store)).resolves.toBe(true);
  });

  it('存储故障 → 不发（避免重复提示）', async () => {
    const store: QuotaStore = {
      async increment() {
        throw new Error('kv down');
      },
    };

    await expect(claimLlmBudgetNotice('alice', DAY1, store)).resolves.toBe(false);
  });
});

describe('llmBudgetNotice', () => {
  it('提示里带上限与恢复时间，不说「配 Key」', () => {
    const text = llmBudgetNotice(50);

    expect(text).toContain('50 次');
    expect(text).toContain('明天 0 点恢复');
    expect(text).not.toContain('用自己的 AI Key');
  });
});
