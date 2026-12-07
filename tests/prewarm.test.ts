import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * 预热只做两件事：建当天快照 + 给当天要发的人生成机会。
 * 这里证明「谁能被预热」「机会条数 0 不烧模型」「09:00 前不碰当天快照」。
 */

const dbState = vi.hoisted(() => ({
  rows: [] as Array<Record<string, unknown>>,
  selectCalls: 0,
}));

vi.mock('../src/db/client', () => ({
  db: () => ({
    select: () => {
      dbState.selectCalls += 1;
      return {
        from: () => ({
          where: async () => dbState.rows,
        }),
      };
    },
  }),
}));

const snapshotMock = vi.hoisted(() => ({
  getDailySnapshot: vi.fn(async () => null),
}));
vi.mock('../src/agent/digest-snapshot', () => ({
  getDailySnapshot: snapshotMock.getDailySnapshot,
}));

const associationMock = vi.hoisted(() => ({
  buildAssociations: vi.fn(
    async (_userid: string, _options?: { limit?: number; now?: Date }) =>
      [] as Array<{ fullName: string }>,
  ),
}));
vi.mock('../src/agent/association', () => ({
  buildAssociations: associationMock.buildAssociations,
}));

import { prewarmDigests } from '../src/agent/prewarm';

function row(
  wecomUserid: string,
  preferences: Record<string, unknown>,
  lastDigestAt: Date | null = null,
) {
  return { wecomUserid, preferences, lastDigestAt };
}

beforeEach(() => {
  dbState.rows = [];
  dbState.selectCalls = 0;
  snapshotMock.getDailySnapshot.mockClear();
  associationMock.buildAssociations.mockReset();
  associationMock.buildAssociations.mockResolvedValue([
    { fullName: 'a/one' },
    { fullName: 'b/two' },
  ]);
});

describe('prewarmDigests', () => {
  it('scope=all：只预热今天可发且机会条数 > 0 的人', async () => {
    dbState.rows = [
      row('alice', { pushTime: '09:00', opportunityCount: 2 }),
      row('bob', { pushTime: '10:00', opportunityCount: 0 }),
      row('carol', { pushTime: '09:00' }, new Date('2026-12-07T00:10:00.000Z')),
    ];

    const result = await prewarmDigests({
      scope: 'all',
      now: new Date('2026-12-07T00:45:00.000Z'), // 北京 08:45，管线落库后
    });

    expect(snapshotMock.getDailySnapshot).toHaveBeenCalledTimes(1);
    expect(associationMock.buildAssociations).toHaveBeenCalledTimes(1);
    expect(associationMock.buildAssociations).toHaveBeenCalledWith('alice', {
      limit: 3,
      now: new Date('2026-12-07T00:45:00.000Z'),
    });
    expect(result).toEqual({ users: 1, opportunities: 2, skipped: 2 });
  });

  it('scope=upcoming：只预热下一个半点要发的人', async () => {
    dbState.rows = [
      row('alice', { pushTime: '10:30' }),
      row('bob', { pushTime: '10:00' }),
      row('carol', { pushTime: '11:00' }),
    ];

    const result = await prewarmDigests({
      scope: 'upcoming',
      now: new Date('2026-12-07T02:00:10.000Z'), // 北京 10:00 → 下一个半点 10:30
    });

    expect(associationMock.buildAssociations).toHaveBeenCalledTimes(1);
    expect(associationMock.buildAssociations.mock.calls[0]?.[0]).toBe('alice');
    expect(result.users).toBe(1);
  });

  it('09:00 前不建快照（避免把昨天的数据缓存成今天）', async () => {
    dbState.rows = [row('alice', { pushTime: '09:00' })];

    const result = await prewarmDigests({
      scope: 'upcoming',
      now: new Date('2026-12-07T00:30:00.000Z'), // 北京 08:30
    });

    expect(dbState.selectCalls).toBe(0);
    expect(snapshotMock.getDailySnapshot).not.toHaveBeenCalled();
    expect(result).toEqual({ users: 0, opportunities: 0, skipped: 0 });
  });

  it('单个用户生成失败不拖垮整轮', async () => {
    dbState.rows = [
      row('alice', { pushTime: '10:30' }),
      row('bob', { pushTime: '10:30' }),
    ];
    associationMock.buildAssociations
      .mockRejectedValueOnce(new Error('llm down'))
      .mockResolvedValueOnce([{ fullName: 'a/one' }]);

    const result = await prewarmDigests({
      scope: 'upcoming',
      now: new Date('2026-12-07T02:00:00.000Z'),
    });

    expect(result).toEqual({ users: 1, opportunities: 1, skipped: 1 });
  });
});
