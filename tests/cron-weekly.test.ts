import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { OpportunityPool } from '../src/opportunities/pool';

/**
 * cron 端点是「编排」：鉴权、顺序、响应形状。
 * 每一步的成败判断在各自模块里测；这里只证明每周复盘真的被接上了，
 * 且它的失败不会把每日推送的响应变成 500。
 */

const weeklyMock = vi.hoisted(() => ({
  pushWeeklyReviews: vi.fn(async () => ({ sent: 2, skipped: 1, failed: 0 })),
}));

const prewarmMock = vi.hoisted(() => ({
  prewarmDigests: vi.fn(async () => ({
    users: 0,
    opportunities: 0,
    skipped: 0,
  })),
}));

const digestMock = vi.hoisted(() => ({
  pushDigests: vi.fn(async () => ({ sent: 3, skipped: 4, failed: 0 })),
}));

const emailMock = vi.hoisted(() => ({
  pushEmailDigests: vi.fn(async () => ({ sent: 1, skipped: 0, failed: 0 })),
}));

const snapshotMock = vi.hoisted(() => ({
  getDailySnapshot: vi.fn(async () => ({ date: '2026-10-26', items: [] })),
}));

const dueMock = vi.hoisted(() => ({
  probeDue: vi.fn(
    async (): Promise<{
      due: boolean;
      checked: boolean;
      cache: 'hit' | 'miss' | 'off';
      window: boolean;
    }> => ({
      due: true,
      checked: true,
      cache: 'miss',
      window: true,
    }),
  ),
  refreshDueState: vi.fn(async () => {}),
}));

const gateMock = vi.hoisted(() => ({
  cronGates: vi.fn(() => ({ tracking: true, weekly: true, heartbeat: true })),
}));

const opportunityMock = vi.hoisted(() => ({
  buildOpportunityPool: vi.fn(
    async (): Promise<{ pool: OpportunityPool | null; reason?: string }> => ({
      pool: null,
      reason: 'no-data',
    }),
  ),
}));

vi.mock('../src/opportunities/pool', () => ({
  buildOpportunityPool: opportunityMock.buildOpportunityPool,
}));

vi.mock('../src/agent/digest', () => ({
  PUSH_BUDGET_MS: 240_000,
  pushDigests: digestMock.pushDigests,
}));
vi.mock('../src/agent/observation', () => ({
  getDailyObservations: async () => null,
}));
const trackingMock = vi.hoisted(() => ({
  pushTrackedChanges: vi.fn(async () => ({
    sent: 0,
    skipped: 0,
    failed: 0,
    checked: 0,
  })),
}));

vi.mock('../src/agent/tracking-check', () => ({
  pushTrackedChanges: trackingMock.pushTrackedChanges,
}));
vi.mock('../src/agent/digest-snapshot', () => ({
  getDailySnapshot: snapshotMock.getDailySnapshot,
}));
// due 缓存的内部逻辑单独测；cron 编排测试里固定当作有人到点。
vi.mock('../src/agent/due-state-cache', () => ({
  probeDue: dueMock.probeDue,
  refreshDueState: dueMock.refreshDueState,
}));
vi.mock('../src/email/push', () => ({
  pushEmailDigests: emailMock.pushEmailDigests,
}));
vi.mock('../src/email/tokens', () => ({
  resolveBaseUrl: () => 'https://example.test',
}));
vi.mock('../src/wecom/capacity', () => ({
  getWeComMemberCount: async () => undefined,
}));
// 围栏的时间逻辑在 tests/cron-gates.test.ts 单独测；编排测试按用例覆写。
vi.mock('../src/agent/cron-gates', () => ({
  cronGates: gateMock.cronGates,
}));
vi.mock('../src/agent/weekly-review', () => ({
  pushWeeklyReviews: weeklyMock.pushWeeklyReviews,
}));
vi.mock('../src/agent/prewarm', () => ({
  prewarmDigests: prewarmMock.prewarmDigests,
}));
vi.mock('../src/config', () => ({
  env: { CRON_SECRET: 'cron-secret' },
}));

import handler from '../api/cron-push-digest';

beforeEach(() => {
  dueMock.probeDue.mockReset();
  dueMock.probeDue.mockResolvedValue({
    due: true,
    checked: true,
    cache: 'miss',
    window: true,
  });
  dueMock.refreshDueState.mockClear();
  gateMock.cronGates.mockReset();
  gateMock.cronGates.mockReturnValue({
    tracking: true,
    weekly: true,
    heartbeat: true,
  });
  digestMock.pushDigests.mockClear();
  emailMock.pushEmailDigests.mockClear();
  snapshotMock.getDailySnapshot.mockClear();
  weeklyMock.pushWeeklyReviews.mockClear();
  prewarmMock.prewarmDigests.mockClear();
  trackingMock.pushTrackedChanges.mockClear();
  opportunityMock.buildOpportunityPool.mockClear();
});

function response() {
  const state: { status: number; body: string } = { status: 0, body: '' };
  return {
    state,
    res: {
      status(code: number) {
        state.status = code;
        return this;
      },
      setHeader() {
        return this;
      },
      send(body: string) {
        state.body = body;
      },
    },
  };
}

describe('cron-push-digest', () => {
  it('鉴权通过 → 推送后返回每日与每周两组计数', async () => {
    const { state, res } = response();
    await handler({ method: 'GET', headers: { authorization: 'Bearer cron-secret' } }, res);
    expect(state.status).toBe(200);
    const body = JSON.parse(state.body) as {
      sent: number;
      weekly: { sent: number; skipped: number; failed: number };
    };
    expect(body.sent).toBe(3);
    expect(body.weekly).toEqual({ sent: 2, skipped: 1, failed: 0 });
    expect(weeklyMock.pushWeeklyReviews).toHaveBeenCalledTimes(1);
    // 每个 tick 都要把「下一个半点」预热掉：发送只做发送。
    expect(prewarmMock.prewarmDigests).toHaveBeenCalledWith({
      scope: 'upcoming',
      budgetMs: expect.any(Number),
    });
    expect(dueMock.refreshDueState).toHaveBeenCalledTimes(1);
  });

  it('task=prewarm → 只预热，不触发任何发送', async () => {
    prewarmMock.prewarmDigests.mockResolvedValueOnce({
      users: 2,
      opportunities: 3,
      skipped: 0,
    });
    const { state, res } = response();
    await handler(
      {
        method: 'POST',
        headers: { authorization: 'Bearer cron-secret' },
        query: { task: 'prewarm', scope: 'all' },
      },
      res,
    );

    expect(state.status).toBe(200);
    expect(prewarmMock.prewarmDigests).toHaveBeenCalledWith({
      scope: 'all',
      budgetMs: 240_000,
    });
    expect(JSON.parse(state.body)).toMatchObject({
      ok: true,
      scope: 'all',
      users: 2,
      opportunities: 3,
    });
    expect(digestMock.pushDigests).not.toHaveBeenCalled();
    expect(emailMock.pushEmailDigests).not.toHaveBeenCalled();
  });

  it('鉴权失败 → 401，且不触发任何推送', async () => {
    weeklyMock.pushWeeklyReviews.mockClear();
    const { state, res } = response();
    await handler({ method: 'GET', headers: {} }, res);
    expect(state.status).toBe(401);
    expect(weeklyMock.pushWeeklyReviews).not.toHaveBeenCalled();
  });

  it('缓存命中且不在窗口、又没有其它围栏 → 直接返回，不查库/不推送', async () => {
    dueMock.probeDue.mockResolvedValue({
      due: false,
      checked: false,
      cache: 'hit',
      window: false,
    });
    gateMock.cronGates.mockReturnValue({
      tracking: false,
      weekly: false,
      heartbeat: false,
    });

    const { state, res } = response();
    await handler(
      { method: 'GET', headers: { authorization: 'Bearer cron-secret' } },
      res,
    );

    expect(state.status).toBe(200);
    expect(JSON.parse(state.body)).toMatchObject({
      sent: 0,
      email: { sent: 0 },
      weekly: { sent: 0 },
      tracking: { sent: 0 },
    });
    expect(digestMock.pushDigests).not.toHaveBeenCalled();
    expect(emailMock.pushEmailDigests).not.toHaveBeenCalled();
    expect(snapshotMock.getDailySnapshot).not.toHaveBeenCalled();
    expect(dueMock.refreshDueState).not.toHaveBeenCalled();
    expect(trackingMock.pushTrackedChanges).not.toHaveBeenCalled();
    // 安静的 tick 也要预热下一个半点——兜底新订阅 / 改推送时间 / 上一轮超预算，
    // 让到点只做发送（口味改动次日生效，不触发当天重算）。
    expect(prewarmMock.prewarmDigests).toHaveBeenCalledWith({
      scope: 'upcoming',
      budgetMs: expect.any(Number),
    });
  });

  it('无 due 但 tracking 围栏打开 → 仍然跑跟踪检查，不推送简报', async () => {
    dueMock.probeDue.mockResolvedValue({
      due: false,
      checked: false,
      cache: 'hit',
      window: false,
    });
    gateMock.cronGates.mockReturnValue({
      tracking: true,
      weekly: false,
      heartbeat: true,
    });

    const { state, res } = response();
    await handler(
      { method: 'GET', headers: { authorization: 'Bearer cron-secret' } },
      res,
    );

    expect(state.status).toBe(200);
    expect(trackingMock.pushTrackedChanges).toHaveBeenCalledTimes(1);
    expect(digestMock.pushDigests).not.toHaveBeenCalled();
    expect(emailMock.pushEmailDigests).not.toHaveBeenCalled();
  });

  it('无 due 但 weekly 围栏打开 → 仍然跑周报，不推送简报', async () => {
    dueMock.probeDue.mockResolvedValue({
      due: false,
      checked: false,
      cache: 'hit',
      window: false,
    });
    gateMock.cronGates.mockReturnValue({
      tracking: false,
      weekly: true,
      heartbeat: true,
    });

    const { state, res } = response();
    await handler(
      { method: 'GET', headers: { authorization: 'Bearer cron-secret' } },
      res,
    );

    expect(state.status).toBe(200);
    expect(weeklyMock.pushWeeklyReviews).toHaveBeenCalledTimes(1);
    expect(digestMock.pushDigests).not.toHaveBeenCalled();
    expect(emailMock.pushEmailDigests).not.toHaveBeenCalled();
  });

  it('task=opportunity → 只构建机会池，不跑简报', async () => {
    opportunityMock.buildOpportunityPool.mockResolvedValueOnce({
      pool: {
        version: 1,
        date: '2026-11-18',
        dataDate: '2026-11-18',
        generatedAt: '2026-11-18T02:00:00.000Z',
        items: [],
      },
    });

    const { state, res } = response();
    await handler(
      {
        method: 'GET',
        headers: { authorization: 'Bearer cron-secret' },
        query: { task: 'opportunity' },
      },
      res,
    );

    expect(state.status).toBe(200);
    expect(JSON.parse(state.body)).toMatchObject({
      ok: true,
      date: '2026-11-18',
      items: 0,
    });
    expect(dueMock.probeDue).not.toHaveBeenCalled();
    expect(digestMock.pushDigests).not.toHaveBeenCalled();
    expect(emailMock.pushEmailDigests).not.toHaveBeenCalled();
  });
});
