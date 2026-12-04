import { beforeEach, describe, expect, it, vi } from 'vitest';

const hoisted = vi.hoisted(() => ({
  rows: [] as Array<{ key: string; value: unknown; expiresAt: Date }>,
  inserted: [] as Array<{ key: string; value: unknown; expiresAt: Date }>,
}));

vi.mock('../src/db/client', () => ({
  db: () => ({
    select: () => ({
      from: () => ({
        where: () => ({
          limit: async () => hoisted.rows,
        }),
      }),
    }),
    insert: () => ({
      values: (row: { key: string; value: unknown; expiresAt: Date }) => ({
        onConflictDoUpdate: async () => {
          hoisted.inserted.push(row);
        },
      }),
    }),
  }),
}));

import { readShuffleGate, takeShuffle } from '../src/panel/opportunity-shuffle.js';

const NOW = new Date('2026-12-03T02:00:00.000Z');

function state(value: { at: number; count: number }): void {
  hoisted.rows = [
    { key: 'opp-shuffle:v1:u1:2026-12-03', value, expiresAt: new Date(NOW.getTime() + 86400000) },
  ];
}

describe('换一批的闸门', () => {
  beforeEach(() => {
    hoisted.rows = [];
    hoisted.inserted = [];
  });

  it('第一次放行，并写一份计数', async () => {
    const gate = await takeShuffle('u1', NOW);
    expect(gate.ok).toBe(true);
    expect(gate.left).toBe(2);
    expect(hoisted.inserted).toHaveLength(1);
    expect((hoisted.inserted[0]!.value as { count: number }).count).toBe(1);
  });

  it('10 分钟内再点 → 冷却，且不消耗次数', async () => {
    state({ at: NOW.getTime() - 60_000, count: 1 });
    const gate = await takeShuffle('u1', NOW);
    expect(gate.ok).toBe(false);
    expect(gate.reason).toBe('cooldown');
    expect(gate.waitMin).toBe(9);
    expect(gate.left).toBe(2);
    expect(hoisted.inserted).toHaveLength(0);
  });

  it('一天 3 次用满 → 挡住，并说明是次数上限而不是冷却', async () => {
    state({ at: NOW.getTime() - 3_600_000, count: 3 });
    const gate = await takeShuffle('u1', NOW);
    expect(gate.ok).toBe(false);
    expect(gate.reason).toBe('limit');
    expect(gate.left).toBe(0);
  });

  it('过期的计数不算数（跨天重来）', async () => {
    hoisted.rows = [
      { key: 'opp-shuffle:v1:u1:2026-12-02', value: { at: NOW.getTime(), count: 3 }, expiresAt: new Date(NOW.getTime() - 1000) },
    ];
    const gate = await readShuffleGate('u1', NOW);
    expect(gate.left).toBe(3);
    expect(gate.ok).toBe(true);
  });

  it('读库炸了也放行：宁可多按一次，也别让功能整个不可用', async () => {
    const spy = vi.spyOn(hoisted, 'rows', 'get').mockImplementation(() => {
      throw new Error('db down');
    });
    const gate = await readShuffleGate('u1', NOW);
    expect(gate.ok).toBe(true);
    spy.mockRestore();
  });
});
