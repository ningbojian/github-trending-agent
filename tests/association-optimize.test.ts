import { beforeEach, describe, expect, it, vi } from 'vitest';

const hoisted = vi.hoisted(() => ({
  generateObjectSafe: vi.fn(async (_schema: unknown, _prompt: string) => null as unknown),
  cacheRead: vi.fn(async () => null as unknown),
  cacheWrite: vi.fn(async () => {}),
  loadUserClicks: vi.fn(async () => [] as unknown[]),
  selectCalls: 0,
  reposRows: [] as Array<{
    fullName: string;
    description: string | null;
    stars: number;
    htmlUrl: string;
  }>,
  favRows: [] as Array<{ fullName: string; createdAt: Date }>,
}));

vi.mock('../src/agent/llm', () => ({ generateObjectSafe: hoisted.generateObjectSafe }));
vi.mock('../src/agent/association-cache', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/agent/association-cache.js')>();
  return {
    ...actual,
    readAssociationCache: hoisted.cacheRead,
    writeAssociationCache: hoisted.cacheWrite,
  };
});
vi.mock('../src/panel/click', () => ({ loadUserClicks: hoisted.loadUserClicks }));
vi.mock('../src/db/client', () => ({
  db: () => ({
    select: () => ({
      from: (_table: unknown) => ({
        where: async () => {
          hoisted.selectCalls += 1;
          return hoisted.favRows;
        },
        then: (resolve: (value: unknown) => unknown, reject?: (e: unknown) => unknown) => {
          hoisted.selectCalls += 1;
          return Promise.resolve(hoisted.reposRows).then(resolve, reject);
        },
      }),
    }),
  }),
}));

import { buildAssociations, shouldSkipLlm } from '../src/agent/association.js';
import { associationCacheKey } from '../src/agent/association-cache.js';
import type { AssociationCandidate } from '../src/agent/association.js';

function candidate(fullName: string, score: number): AssociationCandidate {
  return {
    fullName,
    description: `description of ${fullName}`,
    stars: 1000,
    htmlUrl: `https://github.com/${fullName}`,
    matchedTheme: 'agent',
    score,
  };
}

beforeEach(() => {
  hoisted.generateObjectSafe.mockReset();
  hoisted.generateObjectSafe.mockResolvedValue(null);
  hoisted.cacheRead.mockReset();
  hoisted.cacheRead.mockResolvedValue(null);
  hoisted.cacheWrite.mockReset();
  hoisted.cacheWrite.mockResolvedValue(undefined);
  hoisted.loadUserClicks.mockReset();
  hoisted.loadUserClicks.mockResolvedValue([]);
  hoisted.reposRows = [];
  hoisted.favRows = [];
  hoisted.selectCalls = 0;
});

describe('shouldSkipLlm — 规则层直出判断', () => {
  it('候选数不超过 limit 时直出', () => {
    expect(shouldSkipLlm([candidate('o/a', 1)], 3)).toBe(true);
  });

  it('第一名明显领先时直出', () => {
    const ranked = [
      candidate('o/a', 9),
      candidate('o/b', 3),
      candidate('o/c', 2),
      candidate('o/d', 1),
    ];
    expect(shouldSkipLlm(ranked, 3)).toBe(true);
  });

  it('分数接近时交给 LLM 重排', () => {
    const ranked = [
      candidate('o/a', 4),
      candidate('o/b', 3.9),
      candidate('o/c', 3.8),
      candidate('o/d', 3.7),
    ];
    expect(shouldSkipLlm(ranked, 3)).toBe(false);
  });
});

describe('associationCacheKey — 按北京日分桶（真实实现）', () => {
  it('同一天同一用户 key 相同', () => {
    const morning = new Date('2026-12-02T01:00:00Z'); // 北京 09:00
    const evening = new Date('2026-12-02T10:00:00Z'); // 北京 18:00
    expect(associationCacheKey('u1', morning)).toBe(associationCacheKey('u1', evening));
  });

  it('跨北京日 key 不同', () => {
    const before = new Date('2026-12-02T15:59:00Z'); // 北京 23:59
    const after = new Date('2026-12-02T16:01:00Z'); // 北京次日 00:01
    expect(associationCacheKey('u1', before)).not.toBe(associationCacheKey('u1', after));
  });
});

describe('buildAssociations — 省钱链路', () => {
  const now = new Date('2026-12-02T08:00:00Z');

  it('缓存命中时直接返回缓存候选，不读库、不调 LLM、不回写', async () => {
    const cached = [candidate('o/cached', 1)];
    hoisted.cacheRead.mockResolvedValue(cached);
    const result = await buildAssociations('u1', { now, limit: 3 });
    expect(result.map((c) => c.fullName)).toEqual(['o/cached']);
    expect(hoisted.generateObjectSafe).not.toHaveBeenCalled();
    expect(hoisted.selectCalls).toBe(0);
    expect(hoisted.cacheWrite).not.toHaveBeenCalled();
  });

  it('LLM prompt 只带 20 个候选、描述截到 60 字', async () => {
    // 收藏一个 agent-* 仓库 → 主题 = agent
    hoisted.favRows = [{ fullName: 'o/agent-anchor', createdAt: now }];
    // 25 个候选，分数全部相同 → shouldSkipLlm=false，走 LLM
    const longDesc = 'x'.repeat(200);
    hoisted.reposRows = Array.from({ length: 25 }, (_, i) => ({
      fullName: `o/agent-${i}`,
      description: longDesc,
      stars: 5000,
      htmlUrl: `https://github.com/o/agent-${i}`,
    }));
    await buildAssociations('u1', { now, limit: 3 });

    expect(hoisted.generateObjectSafe).toHaveBeenCalledTimes(1);
    const prompt = String(hoisted.generateObjectSafe.mock.calls[0]![1]);
    const listed = prompt.split('\n').filter((line) => line.startsWith('- o/agent-'));
    // 1 个已收藏仓库在 seen 列表里，20 个在候选列表里
    expect(listed).toHaveLength(21);
    expect(prompt).not.toContain('x'.repeat(61));
    expect(prompt).toContain('与他关注领域相关、且他还不知道');
  });
});
