import { beforeEach, describe, expect, it, vi } from 'vitest';

const hoisted = vi.hoisted(() => ({
  generateObjectSafe: vi.fn(async (_schema: unknown, _prompt: string) => null as unknown),
  cacheRead: vi.fn(async () => null as unknown),
  cacheWrite: vi.fn(async () => {}),
  loadUserClicks: vi.fn(async () => [] as unknown[]),
  loadUserSignals: vi.fn(async () => ({
    starred: new Set<string>(),
    languageBoost: new Map<string, number>(),
    topicBoost: new Map<string, number>(),
    suppressed: new Set<string>(),
  })),
  loadRepoSummaries: vi.fn(async () => new Map<string, string>()),
  readSubscription: vi.fn(async () => null as unknown),
  loadCooccurringRepos: vi.fn(async () => [] as unknown[]),
  readArchives: vi.fn(async () => [] as unknown[]),
  selectCalls: 0,
  reposRows: [] as Array<{
    fullName: string;
    description: string | null;
    stars: number;
    htmlUrl: string;
    language?: string | null;
    topics?: string[];
  }>,
  favRows: [] as Array<{ fullName: string; createdAt: Date }>,
  cooccurRows: [] as Array<{
    fullName: string;
    description: string | null;
    stars: number;
    htmlUrl: string;
    count: number;
  }>,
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
// 口味画像在真实实现里要读收藏与 kv；测试只关心它怎么影响排序，直接给替身。
vi.mock('../src/agent/taste', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/agent/taste.js')>();
  return { ...actual, loadUserSignals: hoisted.loadUserSignals };
});
vi.mock('../src/agent/subscription-store', () => ({
  readSubscription: hoisted.readSubscription,
}));
// 中文简介：测试只关心「最终 3 条带没带 summaryZh」，不让它去碰真实 DB/模型。
vi.mock('../src/agent/repo-summary', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/agent/repo-summary.js')>();
  return { ...actual, loadRepoSummaries: hoisted.loadRepoSummaries };
});
vi.mock('../src/agent/cooccurrence', () => ({
  loadCooccurringRepos: hoisted.loadCooccurringRepos,
}));
// 归档是展示增强，测试里 stub 掉避免 db mock 没有 insert 产生噪音
vi.mock('../src/agent/association-archive', () => ({
  writeAssociationArchive: vi.fn(async () => {}),
  readAssociationArchives: hoisted.readArchives,
  ASSOCIATION_ARCHIVE_DAYS: 14,
}));
vi.mock('../src/db/client', () => ({
  db: () => ({
    select: () => ({
      from: (table: unknown) => {
        // repos 表带 htmlUrl 列；其余（favorites/clicks）继续走 favRows 替身。
        const isRepos =
          typeof table === 'object' && table !== null && 'htmlUrl' in table;
        return {
          where: async () => {
            hoisted.selectCalls += 1;
            return isRepos ? hoisted.reposRows : hoisted.favRows;
          },
          then: (resolve: (value: unknown) => unknown, reject?: (e: unknown) => unknown) => {
            hoisted.selectCalls += 1;
            return Promise.resolve(hoisted.reposRows).then(resolve, reject);
          },
        };
      },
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
    language: 'TypeScript', topics: ['agent'],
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
  hoisted.loadUserSignals.mockReset();
  hoisted.loadUserSignals.mockResolvedValue({
    starred: new Set<string>(),
    languageBoost: new Map<string, number>(),
    topicBoost: new Map<string, number>(),
    suppressed: new Set<string>(),
  });
  hoisted.loadRepoSummaries.mockReset();
  hoisted.loadRepoSummaries.mockResolvedValue(new Map<string, string>());
  hoisted.readSubscription.mockReset();
  hoisted.readSubscription.mockResolvedValue(null);
  hoisted.reposRows = [];
  hoisted.favRows = [];
  hoisted.loadCooccurringRepos.mockReset();
  hoisted.loadCooccurringRepos.mockResolvedValue([]);
  hoisted.readArchives.mockReset();
  hoisted.readArchives.mockResolvedValue([]);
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

  it('昨天归档里出现过的仓库不再当新机会推', async () => {
    hoisted.favRows = [{ fullName: 'o/agent-anchor', createdAt: now }];
    const row = (name: string, description: string) => ({
      fullName: name,
      description,
      stars: 5000,
      htmlUrl: `https://github.com/${name}`,
    });
    hoisted.reposRows = [
      row('o/agent-seen', 'agent skills for developers'),
      row('o/agent-fresh', 'agent tools for developers'),
    ];
    hoisted.readArchives.mockResolvedValue([
      {
        date: '2026-12-01',
        candidates: [{ ...candidate('o/agent-seen', 1), description: 'agent skills for developers' }],
      },
    ]);
    const result = await buildAssociations('u1', { now, limit: 3 });
    expect(result.map((c) => c.fullName)).toEqual(['o/agent-fresh']);
  });

  it('今天的归档不参与跨天排除：当天重算仍能拿到同一批', async () => {
    hoisted.favRows = [{ fullName: 'o/agent-anchor', createdAt: now }];
    hoisted.reposRows = [
      {
        fullName: 'o/agent-seen',
        description: 'agent skills for developers',
        stars: 5000,
        htmlUrl: 'https://github.com/o/agent-seen',
      },
    ];
    hoisted.readArchives.mockResolvedValue([
      {
        date: '2026-12-02',
        candidates: [{ ...candidate('o/agent-seen', 1), description: 'agent skills for developers' }],
      },
    ]);
    const result = await buildAssociations('u1', { now, limit: 3 });
    expect(result.map((c) => c.fullName)).toEqual(['o/agent-seen']);
  });

  it('调用方已读归档时不再重复读（H5 换一批的快速通道）', async () => {
    hoisted.favRows = [{ fullName: 'o/agent-anchor', createdAt: now }];
    hoisted.reposRows = [
      {
        fullName: 'o/agent-seen',
        description: 'agent skills for developers',
        stars: 5000,
        htmlUrl: 'https://github.com/o/agent-seen',
      },
      {
        fullName: 'o/agent-fresh',
        description: 'agent tools for developers',
        stars: 5000,
        htmlUrl: 'https://github.com/o/agent-fresh',
      },
    ];
    const result = await buildAssociations('u1', {
      now,
      limit: 3,
      priorArchives: [
        {
          date: '2026-12-01',
          candidates: [
            { ...candidate('o/agent-seen', 1), description: 'agent skills for developers' },
          ],
        },
      ],
    });
    expect(hoisted.readArchives).not.toHaveBeenCalled();
    expect(result.map((c) => c.fullName)).toEqual(['o/agent-fresh']);
  });

  it('换一批只读简介缓存，不请求摘要模型', async () => {
    hoisted.favRows = [{ fullName: 'o/agent-anchor', createdAt: now }];
    hoisted.reposRows = [
      {
        fullName: 'o/agent-new',
        description: 'agent tools for developers',
        stars: 5000,
        htmlUrl: 'https://github.com/o/agent-new',
      },
    ];
    await buildAssociations('u1', {
      now,
      limit: 3,
      skipLlm: true,
      exclude: ['o/already-shown'],
    });
    expect(hoisted.loadRepoSummaries).toHaveBeenCalledWith(expect.any(Array), {
      kind: 'none',
    });
    expect(hoisted.generateObjectSafe).not.toHaveBeenCalled();
  });

  it('LLM 只挑 1 个时用规则层补到 limit，理由走模板', async () => {
    hoisted.favRows = [{ fullName: 'o/agent-anchor', createdAt: now }];
    hoisted.reposRows = Array.from({ length: 5 }, (_, i) => ({
      fullName: `o/agent-${i}`,
      description: `agent project ${i}`,
      stars: 5000,
      htmlUrl: `https://github.com/o/agent-${i}`,
    }));
    hoisted.generateObjectSafe.mockResolvedValue({
      picks: [{ repo: 'o/agent-0', reason: '和你关注的 agent 方向相关' }],
    });
    const result = await buildAssociations('u1', { now, limit: 3 });
    expect(result.map((c) => c.fullName)).toHaveLength(3);
    expect(result[0]!.fullName).toBe('o/agent-0');
    expect(result[0]!.description).toContain('和你关注的 agent 方向相关');
    // 规则层补位也要带候选自己的证据（语言/话题/星数），不再只写「与你的关注 X 相关」
    expect(result[1]!.description).toContain('同属「agent」方向 · 5k★');
    expect(result[1]!.description).not.toContain('与你的关注「agent」相关');
  });

  it('历史共现补充候选：无字面命中时也能出结果', async () => {
    hoisted.favRows = [{ fullName: 'o/agent-anchor', createdAt: now }];
    // 字面候选池里没有任何匹配主题的行（描述都是无关词）
    hoisted.reposRows = [
      {
        fullName: 'o/unrelated',
        description: 'totally unrelated project',
        stars: 5000,
        htmlUrl: 'https://github.com/o/unrelated',
      },
    ];
    hoisted.loadCooccurringRepos.mockResolvedValue([
      {
        fullName: 'o/cooccur-one',
        description: 'a repo seen on the same trending day',
        stars: 8000,
        htmlUrl: 'https://github.com/o/cooccur-one',
        count: 4,
      },
    ]);

    const result = await buildAssociations('u1', { now, limit: 3 });
    expect(result.map((c) => c.fullName)).toContain('o/cooccur-one');
    expect(hoisted.loadCooccurringRepos).toHaveBeenCalledWith(
      expect.arrayContaining(['o/agent-anchor']),
      now,
    );
  });

  it('共现仓库不覆盖字面命中，也不重复已看过的', async () => {
    hoisted.favRows = [{ fullName: 'o/agent-anchor', createdAt: now }];
    hoisted.reposRows = [
      {
        fullName: 'o/agent-direct',
        description: 'agent skills for developers',
        stars: 5000,
        htmlUrl: 'https://github.com/o/agent-direct',
      },
    ];
    hoisted.loadCooccurringRepos.mockResolvedValue([
      {
        fullName: 'o/agent-anchor',
        description: 'already favorited',
        stars: 9000,
        htmlUrl: 'https://github.com/o/agent-anchor',
        count: 5,
      },
      {
        fullName: 'o/agent-direct',
        description: 'duplicate of literal hit',
        stars: 9000,
        htmlUrl: 'https://github.com/o/agent-direct',
        count: 5,
      },
    ]);

    const result = await buildAssociations('u1', { now, limit: 3 });
    const names = result.map((c) => c.fullName);
    expect(names).toContain('o/agent-direct');
    expect(names.filter((n) => n === 'o/agent-direct')).toHaveLength(1);
    expect(names).not.toContain('o/agent-anchor');
  });

  it('LLM prompt 带 few-shot 案例（两正一反）', async () => {
    hoisted.favRows = [{ fullName: 'o/agent-anchor', createdAt: now }];
    hoisted.reposRows = Array.from({ length: 25 }, (_, i) => ({
      fullName: `o/agent-${i}`,
      description: 'x'.repeat(200),
      stars: 5000,
      htmlUrl: `https://github.com/o/agent-${i}`,
    }));
    await buildAssociations('u1', { now, limit: 3 });

    const prompt = String(hoisted.generateObjectSafe.mock.calls[0]![1]);
    expect(prompt).toContain('反例：superpowers');
    expect(prompt).toContain('正例：OpenViking');
    expect(prompt).toContain('正例：codegraph');
  });

  it('没有任何点击收藏时，用首屏保存的方向出机会（并照常缓存）', async () => {
    hoisted.readSubscription.mockResolvedValue({
      active: true,
      preferences: { topics: ['frontend'] },
    });
    hoisted.reposRows = [
      {
        fullName: 'o/ui-kit',
        description: 'frontend components for design systems',
        stars: 5000,
        htmlUrl: 'https://github.com/o/ui-kit',
      },
      {
        fullName: 'o/agent-kit',
        description: 'agent runtime',
        stars: 5000,
        htmlUrl: 'https://github.com/o/agent-kit',
      },
    ];

    const result = await buildAssociations('u1', { now, limit: 3 });
    expect(result.map((c) => c.fullName)).toEqual(['o/ui-kit']);
    expect(result[0]?.matchedTheme).toBe('frontend');
    // 保存的方向是长期信号：走正常缓存/归档，而不是 extraThemes 的「当次探索」
    expect(hoisted.cacheWrite).toHaveBeenCalledTimes(1);
  });

  it('微信里现答的方向优先，不与保存的方向混用', async () => {
    hoisted.readSubscription.mockResolvedValue({
      active: true,
      preferences: { topics: ['frontend'] },
    });
    hoisted.reposRows = [
      {
        fullName: 'o/ui-kit',
        description: 'frontend components for design systems',
        stars: 5000,
        htmlUrl: 'https://github.com/o/ui-kit',
      },
      {
        fullName: 'o/agent-kit',
        description: 'agent runtime',
        stars: 5000,
        htmlUrl: 'https://github.com/o/agent-kit',
      },
    ];

    const result = await buildAssociations('u1', {
      now,
      limit: 3,
      extraThemes: ['agent'],
    });
    expect(result.map((c) => c.fullName)).toEqual(['o/agent-kit']);
    // 显式主题是当次探索：不读保存的方向，也不写缓存/归档
    expect(hoisted.readSubscription).not.toHaveBeenCalled();
    expect(hoisted.cacheWrite).not.toHaveBeenCalled();
  });

  it('不感兴趣压到屏蔽线的语言直接不进候选（不是降权）', async () => {
    hoisted.favRows = [{ fullName: 'o/agent-anchor', createdAt: now }];
    hoisted.reposRows = [
      {
        fullName: 'o/agent-go',
        description: 'agent runtime',
        stars: 5000,
        htmlUrl: 'https://github.com/o/agent-go',
        language: 'Go',
        topics: ['agent'],
      },
      {
        fullName: 'o/agent-ts',
        description: 'agent runtime',
        stars: 5000,
        htmlUrl: 'https://github.com/o/agent-ts',
        language: 'TypeScript',
        topics: ['agent'],
      },
    ];
    hoisted.loadUserSignals.mockResolvedValue({
      starred: new Set<string>(),
      languageBoost: new Map([['go', -3]]),
      topicBoost: new Map<string, number>(),
      suppressed: new Set(['go']),
    });

    const result = await buildAssociations('u1', { now, limit: 3 });

    expect(result.map((c) => c.fullName)).toEqual(['o/agent-ts']);
  });

  it('口味 boost 能在同一主题内改变先后', async () => {
    hoisted.favRows = [{ fullName: 'o/agent-anchor', createdAt: now }];
    hoisted.reposRows = [
      {
        fullName: 'o/agent-rust',
        description: 'agent runtime',
        stars: 5000,
        htmlUrl: 'https://github.com/o/agent-rust',
        language: 'Rust',
        topics: ['agent'],
      },
      {
        fullName: 'o/agent-go',
        description: 'agent runtime',
        stars: 5000,
        htmlUrl: 'https://github.com/o/agent-go',
        language: 'Go',
        topics: ['agent'],
      },
    ];
    hoisted.loadUserSignals.mockResolvedValue({
      starred: new Set<string>(),
      languageBoost: new Map([['go', 2]]),
      topicBoost: new Map<string, number>(),
      suppressed: new Set<string>(),
    });

    const result = await buildAssociations('u1', { now, limit: 3 });

    // 池里 Rust 在前，但 Go 有正向口味信号 → 排到第一
    expect(result.map((c) => c.fullName)).toEqual(['o/agent-go', 'o/agent-rust']);
  });

  it('最终候选带中文简介并随缓存写入；英文兜底不算', async () => {
    hoisted.favRows = [{ fullName: 'o/agent-anchor', createdAt: now }];
    hoisted.reposRows = [
      {
        fullName: 'o/agent-one',
        description: 'agent runtime',
        stars: 5000,
        htmlUrl: 'https://github.com/o/agent-one',
        language: 'TypeScript',
        topics: ['agent'],
      },
      {
        fullName: 'o/agent-two',
        description: 'agent toolbox',
        stars: 5000,
        htmlUrl: 'https://github.com/o/agent-two',
        language: 'TypeScript',
        topics: ['agent'],
      },
    ];
    hoisted.loadRepoSummaries.mockResolvedValue(
      new Map([
        ['o/agent-one', 'Agent 运行时'],
        // 模型失败时的英文截断兜底：不能当成中文简介
        ['o/agent-two', 'agent toolbox for…'],
      ]),
    );

    const result = await buildAssociations('u1', { now, limit: 3 });

    expect(result.find((c) => c.fullName === 'o/agent-one')?.summaryZh).toBe('Agent 运行时');
    expect(result.find((c) => c.fullName === 'o/agent-two')?.summaryZh).toBeUndefined();
    expect(hoisted.cacheWrite).toHaveBeenCalledWith(
      'u1',
      expect.arrayContaining([
        expect.objectContaining({ fullName: 'o/agent-one', summaryZh: 'Agent 运行时' }),
      ]),
      now,
    );
  });

  it('用户说过「少看」的方向会写进重排 prompt', async () => {
    hoisted.favRows = [{ fullName: 'o/agent-anchor', createdAt: now }];
    hoisted.reposRows = Array.from({ length: 25 }, (_, i) => ({
      fullName: `o/agent-${i}`,
      description: 'x'.repeat(200),
      stars: 5000,
      htmlUrl: `https://github.com/o/agent-${i}`,
      language: 'TypeScript',
      topics: ['agent'],
    }));
    hoisted.loadUserSignals.mockResolvedValue({
      starred: new Set<string>(),
      languageBoost: new Map<string, number>(),
      topicBoost: new Map([['blockchain', -2]]),
      suppressed: new Set(['cobol']),
    });

    await buildAssociations('u1', { now, limit: 3 });

    expect(hoisted.generateObjectSafe).toHaveBeenCalledTimes(1);
    const prompt = String(hoisted.generateObjectSafe.mock.calls[0]![1]);
    expect(prompt).toContain('用户最近明确表示少看：cobol、blockchain。不要挑这些方向。');
  });
});
