import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * 每日快照：db / llm / repo-summary 全部打桩，绝不触网。
 * env 未在快照模块中使用，无需 mock config。
 */
const dbState = vi.hoisted(() => ({
  cacheRows: [] as Array<{ key: string; value: unknown; expiresAt: Date }>,
  insertCalls: [] as Array<{ key: string; value: unknown; expiresAt: Date }>,
  executeRows: [] as unknown[],
  executeCalls: 0,
  executeError: null as Error | null,
  updateCalls: [] as Array<{ value: unknown; expiresAt: Date }>,
  takeoverRows: [] as Array<{ key: string }>,
  lockInsertRows: [] as Array<{ key: string }>,
}));

vi.mock('../src/db/client', () => ({
  db: () => ({
    select: () => ({
      from: () => ({
        where: () => Promise.resolve([...dbState.cacheRows]),
      }),
    }),
    insert: () => ({
      values: (values: { key: string; value: unknown; expiresAt: Date }) => {
        dbState.insertCalls.push(values);
        return {
          onConflictDoUpdate: async () => {
            // 模拟真实库：写入后后续 select 能读到（用于验证第二次调用命中缓存）。
            dbState.cacheRows = [
              ...dbState.cacheRows.filter((row) => row.key !== values.key),
              values,
            ];
          },
          onConflictDoNothing: () => ({
            returning: async () => [...dbState.lockInsertRows],
          }),
        };
      },
    }),
    update: () => ({
      set: (values: { value: unknown; expiresAt: Date }) => ({
        where: () => ({
          returning: async () => {
            dbState.updateCalls.push(values);
            return [...dbState.takeoverRows];
          },
        }),
      }),
    }),
    execute: async () => {
      dbState.executeCalls += 1;
      if (dbState.executeError) throw dbState.executeError;
      return { rows: [...dbState.executeRows] };
    },
  }),
}));

const llmState = vi.hoisted(() => ({
  abstract: null as string | null,
  fail: false,
  prompts: [] as string[],
}));

vi.mock('../src/agent/llm', () => ({
  generateObjectSafe: async (_schema: unknown, prompt: string) => {
    llmState.prompts.push(prompt);
    if (llmState.fail) throw new Error('llm down');
    return llmState.abstract === null ? null : { abstract: llmState.abstract };
  },
}));

const summaryState = vi.hoisted(() => ({
  summaries: new Map<string, string>(),
  /** 命中该 fullName 的批次抛错（模拟批间失败）。 */
  failFor: new Set<string>(),
  /** 首次调用抛错、之后恢复（模拟瞬时失败，用于验证重试）。 */
  failFirstCallFor: new Set<string>(),
  calls: [] as string[][],
  options: [] as Array<Record<string, unknown> | undefined>,
}));

const shortState = vi.hoisted(() => ({
  shorts: new Map<string, string>(),
  /** 首次调用故意遗漏、之后恢复（模拟模型漏条目，用于验证重试）。 */
  missFirstCallFor: new Set<string>(),
  calls: [] as string[][],
  options: [] as Array<Record<string, unknown> | undefined>,
}));

const longState = vi.hoisted(() => ({
  longs: new Map<string, { long: string; fit: string }>(),
  /** 首次调用故意遗漏、之后恢复。 */
  missFirstCallFor: new Set<string>(),
  /** 整批抛错：快照必须降级到 28 字 summary，而不是构建失败。 */
  fail: false,
  calls: [] as string[][],
  options: [] as Array<Record<string, unknown> | undefined>,
}));

vi.mock('../src/agent/repo-summary', () => ({
  loadRepoSummaries: async (
    items: Array<{ fullName: string }>,
    _choice?: unknown,
    options?: Record<string, unknown>,
  ) => {
    summaryState.calls.push(items.map((item) => item.fullName));
    summaryState.options.push(options);
    if (items.some((item) => summaryState.failFor.has(item.fullName))) {
      throw new Error('summary batch failed');
    }
    const flaky = items.some((item) =>
      summaryState.failFirstCallFor.has(item.fullName),
    );
    if (flaky) {
      for (const item of items) {
        summaryState.failFirstCallFor.delete(item.fullName);
      }
      throw new Error('summary batch failed once');
    }
    const out = new Map<string, string>();
    for (const item of items) {
      const zh = summaryState.summaries.get(item.fullName);
      if (zh !== undefined) out.set(item.fullName, zh);
    }
    return out;
  },
  loadRepoShortSummaries: async (
    items: Array<{ fullName: string; zh: string }>,
    _choice?: unknown,
    options?: Record<string, unknown>,
  ) => {
    shortState.calls.push(items.map((item) => item.fullName));
    shortState.options.push(options);
    const out = new Map<string, string>();
    for (const item of items) {
      if (shortState.missFirstCallFor.has(item.fullName)) {
        shortState.missFirstCallFor.delete(item.fullName);
        continue;
      }
      const short = shortState.shorts.get(item.fullName);
      if (short !== undefined) out.set(item.fullName, short);
    }
    return out;
  },
  loadRepoLongSummaries: async (
    items: Array<{ fullName: string }>,
    _choice?: unknown,
    options?: Record<string, unknown>,
  ) => {
    longState.calls.push(items.map((item) => item.fullName));
    longState.options.push(options);
    if (longState.fail) throw new Error('long batch failed');
    const out = new Map<string, { long: string; fit: string }>();
    for (const item of items) {
      if (longState.missFirstCallFor.has(item.fullName)) {
        longState.missFirstCallFor.delete(item.fullName);
        continue;
      }
      const value = longState.longs.get(item.fullName);
      if (value !== undefined) out.set(item.fullName, value);
    }
    return out;
  },
}));

import {
  composeCandidatesSql,
  getDailySnapshot,
  readDailySnapshotCache,
  readSnapshotCacheForDisplay,
  selectEntriesForPreferences,
  selectSnapshotPool,
  tryClaimBuild,
  type DigestSnapshotItem,
} from '../src/agent/digest-snapshot';
import { PgDialect } from 'drizzle-orm/pg-core';
import type { SQL } from 'drizzle-orm';

const NOW = new Date('2026-10-25T01:00:00Z'); // 北京时间 09:00

function row(fullName: string, overrides: Record<string, unknown> = {}) {
  return {
    fullName,
    description: `${fullName} 的描述`,
    topics: ['ai'],
    language: 'TypeScript',
    stars: 1000,
    starsDelta: 100,
    isNew: false,
    htmlUrl: `https://github.com/${fullName}`,
    dataDate: '2026-10-25',
    ...overrides,
  };
}

function item(
  fullName: string,
  overrides: Partial<DigestSnapshotItem> = {},
): DigestSnapshotItem {
  return {
    fullName,
    description: null,
    topics: [],
    language: 'typescript',
    stars: 1,
    starsDelta: 1,
    isNew: false,
    htmlUrl: `https://github.com/${fullName}`,
    ...overrides,
  };
}

beforeEach(() => {
  dbState.cacheRows = [];
  dbState.insertCalls = [];
  dbState.executeRows = [];
  dbState.executeCalls = 0;
  dbState.executeError = null;
  dbState.updateCalls = [];
  dbState.takeoverRows = [];
  dbState.lockInsertRows = [];
  llmState.abstract = '今天的榜单集中在 AI 工具与开发效率上。';
  llmState.fail = false;
  llmState.prompts = [];
  summaryState.summaries = new Map();
  summaryState.failFor = new Set();
  summaryState.failFirstCallFor = new Set();
  summaryState.calls = [];
  summaryState.options = [];
  shortState.shorts = new Map();
  shortState.missFirstCallFor = new Set();
  shortState.calls = [];
  shortState.options = [];
  longState.longs = new Map();
  longState.missFirstCallFor = new Set();
  longState.fail = false;
  longState.calls = [];
  longState.options = [];
});

describe('getDailySnapshot', () => {
  it('builds from the 7-day candidate pool and attaches Chinese summaries', async () => {
    dbState.executeRows = [row('a/one'), row('b/two', { language: 'Rust' })];
    summaryState.summaries.set('a/one', '第一个项目。');

    const snapshot = await getDailySnapshot(NOW);

    expect(snapshot).not.toBeNull();
    expect(snapshot?.date).toBe('2026-10-25');
    expect(snapshot?.abstract).toBe(llmState.abstract);
    expect(snapshot?.items.map((entry) => entry.fullName)).toEqual([
      'a/one',
      'b/two',
    ]);
    expect(snapshot?.items[0].summary).toBe('第一个项目。');
    expect(snapshot?.items[1].summary).toBeUndefined();
    // 首次缺 b/two 的简介，缺口会再补一次小批次。
    expect(summaryState.calls).toEqual([['a/one', 'b/two'], ['b/two']]);
  });

  it('为有摘要的条目生成卡片短句（≤10 字），没有摘要的不生成', async () => {
    dbState.executeRows = [row('a/one'), row('b/two', { language: 'Rust' })];
    summaryState.summaries.set('a/one', '第一个项目。');
    shortState.shorts.set('a/one', '第一个项目');

    const snapshot = await getDailySnapshot(NOW);

    expect(snapshot?.items[0].short).toBe('第一个项目');
    expect(snapshot?.items[1].short).toBeUndefined();
    expect(shortState.calls).toEqual([['a/one']]);
  });

  it('简介批次瞬时失败时重试一次，避免整天缺描述', async () => {
    dbState.executeRows = [row('a/one')];
    summaryState.summaries.set('a/one', '第一个项目。');
    summaryState.failFirstCallFor.add('a/one');

    const snapshot = await getDailySnapshot(NOW);

    expect(snapshot?.items[0].summary).toBe('第一个项目。');
    expect(summaryState.calls).toHaveLength(2);
  });

  it('短句批次漏条目时重试一次，避免标题只剩仓库名', async () => {
    dbState.executeRows = [row('a/one')];
    summaryState.summaries.set('a/one', '第一个项目。');
    shortState.shorts.set('a/one', '第一个项目');
    shortState.missFirstCallFor.add('a/one');

    const snapshot = await getDailySnapshot(NOW);

    expect(snapshot?.items[0].short).toBe('第一个项目');
    expect(shortState.calls).toHaveLength(2);
  });

  it('为有摘要的条目附上两句推荐和「适合谁」，没有摘要的不请求', async () => {
    const long =
      '把仓库的中文简介整理成两句推荐文案，帮助用户判断值不值得打开。第二句补充适用人群和具体使用场景，避免空话和营销词。';
    dbState.executeRows = [row('a/one'), row('b/two')];
    summaryState.summaries.set('a/one', '第一个项目。');
    longState.longs.set('a/one', { long, fit: '独立开发者' });

    const snapshot = await getDailySnapshot(NOW);

    expect(snapshot?.items[0].long).toBe(long);
    expect(snapshot?.items[0].fit).toBe('独立开发者');
    expect(snapshot?.items[1].long).toBeUndefined();
    // 没摘要的条目连 long 请求都不发：省 token，也避免生成无源文案。
    expect(longState.calls).toEqual([['a/one']]);
  });

  it('两句推荐批次失败时降级到 28 字 summary，快照本身仍然生成', async () => {
    dbState.executeRows = [row('a/one')];
    summaryState.summaries.set('a/one', '第一个项目。');
    longState.fail = true;

    const snapshot = await getDailySnapshot(NOW);

    expect(snapshot?.items[0].summary).toBe('第一个项目。');
    expect(snapshot?.items[0].long).toBeUndefined();
    expect(snapshot?.items[0].fit).toBeUndefined();
  });

  it('两句推荐漏条目时重试一次，避免公开页只剩旧文案', async () => {
    const long =
      '把仓库的中文简介整理成两句推荐文案，帮助用户判断值不值得打开。第二句补充适用人群和具体使用场景，避免空话和营销词。';
    dbState.executeRows = [row('a/one')];
    summaryState.summaries.set('a/one', '第一个项目。');
    longState.longs.set('a/one', { long, fit: '独立开发者' });
    longState.missFirstCallFor.add('a/one');

    const snapshot = await getDailySnapshot(NOW);

    expect(snapshot?.items[0].long).toBe(long);
    expect(longState.calls).toHaveLength(2);
  });

  it('旧快照没有 long/fit 字段：直接读取仍有效，不触发重建', async () => {
    dbState.executeRows = [row('a/one')];
    dbState.cacheRows = [
      {
        key: 'digest-snapshot:2026-10-25',
        value: {
          date: '2026-10-25',
          dataDate: '2026-10-25',
          abstract: '旧快照。',
          items: [
            {
              fullName: 'a/one',
              description: null,
              topics: [],
              language: 'typescript',
              stars: 1,
              starsDelta: 1,
              isNew: false,
              htmlUrl: 'https://github.com/a/one',
              summary: '旧文案。',
            },
          ],
        },
        expiresAt: new Date(Date.now() + 60 * 60 * 1000),
      },
    ];

    const snapshot = await getDailySnapshot(NOW);

    expect(snapshot?.items[0].summary).toBe('旧文案。');
    expect(snapshot?.items[0].long).toBeUndefined();
    expect(dbState.executeCalls).toBe(1);
    expect(summaryState.calls).toEqual([]);
    expect(longState.calls).toEqual([]);
  });

  it('确实拿不到简介时给一个完整兜底，绝不留空描述', async () => {
    dbState.executeRows = [
      row('a/one', { description: null, topics: [], language: 'Lua' }),
    ];

    const snapshot = await getDailySnapshot(NOW);

    expect(snapshot?.items[0].summary).toBe('Lua 项目，暂无简介');
    // 兜底文案只给展示，不喂给 abstract 生成。
    expect(llmState.prompts.join('\n')).not.toContain('暂无简介');
  });

  it('把前几日的 abstract 带进概览提示词，模型不必凭空对比', async () => {
    dbState.cacheRows = [
      {
        key: 'digest-snapshot:2026-10-24',
        value: {
          date: '2026-10-24',
          dataDate: '2026-10-24',
          abstract: '昨天集中在数据库与存储。',
          items: [],
        },
        expiresAt: new Date(Date.now() + 60 * 60 * 1000),
      },
    ];
    dbState.executeRows = [row('a/one')];

    await getDailySnapshot(NOW);

    expect(llmState.prompts.join('\n')).toContain('昨天集中在数据库与存储。');
  });

  it('writes the snapshot to kv_cache under digest-snapshot:<date>', async () => {
    dbState.executeRows = [row('a/one')];
    await getDailySnapshot(NOW);

    expect(dbState.insertCalls).toHaveLength(1);
    const written = dbState.insertCalls[0];
    expect(written.key).toBe('digest-snapshot:2026-10-25');
    const ttl = written.expiresAt.getTime() - Date.now();
    expect(ttl).toBeGreaterThan(23 * 60 * 60 * 1000);
    expect(ttl).toBeLessThanOrEqual(24 * 60 * 60 * 1000);
    expect((written.value as { date: string }).date).toBe('2026-10-25');
  });

  it('reuses the cached snapshot while the source data has not changed', async () => {
    dbState.executeRows = [row('a/one')];
    const first = await getDailySnapshot(NOW);
    const second = await getDailySnapshot(NOW);

    // 当日快照每次都会读一次候选池（用于校验 dataDate），但命中后不重建。
    expect(dbState.executeCalls).toBe(2);
    expect(dbState.insertCalls).toHaveLength(1);
    // 首次构建 + 缺口重试；命中缓存后不再调用。
    expect(summaryState.calls).toHaveLength(2);
    expect(second).toEqual(first);
  });

  it('rebuilds once the day’s scrape lands later in the day', async () => {
    // 北京 00:00 的 tick 先缓存了一份基于「昨天数据」的快照；08:30 抓取落库后，
    // 09:00 的 tick 必须发现 dataDate 变了并重建，否则全天都在发昨天的榜。
    dbState.cacheRows = [
      {
        key: 'digest-snapshot:2026-10-25',
        value: {
          date: '2026-10-25',
          dataDate: '2026-10-24',
          abstract: null,
          items: [item('stale/repo')],
        },
        expiresAt: new Date(Date.now() + 60 * 60 * 1000),
      },
    ];
    dbState.executeRows = [row('a/one')];

    const snapshot = await getDailySnapshot(NOW);

    expect(snapshot?.dataDate).toBe('2026-10-25');
    expect(snapshot?.items.map((entry) => entry.fullName)).toEqual(['a/one']);
    expect(dbState.insertCalls).toHaveLength(1);
    // 首次构建 + 缺口重试（mock 没有配置简介）。
    expect(summaryState.calls).toHaveLength(2);
  });

  it('keeps the cache when the data date matches', async () => {
    dbState.cacheRows = [
      {
        key: 'digest-snapshot:2026-10-25',
        value: {
          date: '2026-10-25',
          dataDate: '2026-10-25',
          abstract: '旧概览。',
          items: [item('cached/repo')],
        },
        expiresAt: new Date(Date.now() + 60 * 60 * 1000),
      },
    ];
    dbState.executeRows = [row('a/one')];

    const snapshot = await getDailySnapshot(NOW);

    expect(snapshot?.items.map((entry) => entry.fullName)).toEqual(['cached/repo']);
    expect(dbState.insertCalls).toHaveLength(0);
    expect(summaryState.calls).toHaveLength(0);
  });

  it('ignores an expired cache entry', async () => {
    dbState.cacheRows = [
      {
        key: 'digest-snapshot:2026-10-25',
        value: { date: '2026-10-25', abstract: null, items: [item('old/repo')] },
        expiresAt: new Date(Date.now() - 1000),
      },
    ];
    dbState.executeRows = [row('a/one')];

    const snapshot = await getDailySnapshot(NOW);
    expect(dbState.executeCalls).toBe(1);
    expect(snapshot?.items.map((entry) => entry.fullName)).toEqual(['a/one']);
  });

  it('ignores a cache value whose date does not match the key day', async () => {
    dbState.cacheRows = [
      {
        key: 'digest-snapshot:2026-10-25',
        value: { date: '2026-10-24', abstract: null, items: [item('old/repo')] },
        expiresAt: new Date(Date.now() + 60_000),
      },
    ];
    dbState.executeRows = [row('a/one')];

    const snapshot = await getDailySnapshot(NOW);
    expect(dbState.executeCalls).toBe(1);
    expect(snapshot?.items.map((entry) => entry.fullName)).toEqual(['a/one']);
  });

  it('returns a snapshot but does not cache an empty pool', async () => {
    dbState.executeRows = [];
    const snapshot = await getDailySnapshot(NOW);

    expect(snapshot).toEqual({
      date: '2026-10-25',
      dataDate: null,
      abstract: null,
      items: [],
    });
    // 空榜没有可概括的内容：不再为一个空段落白烧一次模型调用。
    expect(llmState.prompts).toHaveLength(0);
    expect(dbState.insertCalls).toHaveLength(0);
  });

  it('returns null when the candidate query fails (caller falls back)', async () => {
    dbState.executeError = new Error('neon down');
    const snapshot = await getDailySnapshot(NOW);
    expect(snapshot).toBeNull();
    expect(dbState.insertCalls).toHaveLength(0);
  });

  it('omits the abstract and still sends when the abstract call fails', async () => {
    dbState.executeRows = [row('a/one')];
    llmState.fail = true;

    const snapshot = await getDailySnapshot(NOW);
    expect(snapshot?.abstract).toBeNull();
    expect(snapshot?.items).toHaveLength(1);
  });

  it('keeps the snapshot when a summary batch fails', async () => {
    dbState.executeRows = [row('a/one'), row('b/two')];
    summaryState.summaries.set('a/one', '第一个项目。');
    // 两条同批（SUMMARY_BATCH=40）→ 该批整体失败：简介全部缺失，
    // 但快照本身仍返回（简报降级为无简介，绝不因此不发）。
    summaryState.failFor.add('b/two');

    const snapshot = await getDailySnapshot(NOW);
    expect(snapshot).not.toBeNull();
    expect(snapshot?.items).toHaveLength(2);
    expect(snapshot?.items.every((entry) => entry.summary === undefined)).toBe(
      true,
    );
    expect(snapshot?.abstract).toBe(llmState.abstract);
  });

  it('truncates the abstract to ABSTRACT_MAX_CHARS code points', async () => {
    dbState.executeRows = [row('a/one')];
    llmState.abstract = '今'.repeat(500);

    const snapshot = await getDailySnapshot(NOW);
    expect(Array.from(snapshot?.abstract ?? '')).toHaveLength(320);
  });

  it('把构建预算、单次调用预算、共享熔断器与条目上限传给模型层', async () => {
    dbState.executeRows = [row('a/one')];
    summaryState.summaries.set('a/one', '中文简介。');
    shortState.shorts.set('a/one', '短句');
    longState.longs.set('a/one', { long: '长简介', fit: '适合谁' });

    await getDailySnapshot(NOW);

    expect(summaryState.options[0]).toEqual(
      expect.objectContaining({
        deadlineMs: expect.any(Number),
        callBudgetMs: 40_000,
        circuit: expect.objectContaining({ open: false }),
      }),
    );
    expect(shortState.options[0]).toEqual(
      expect.objectContaining({ maxLlmItems: 30 }),
    );
    expect(longState.options[0]).toEqual(
      expect.objectContaining({ maxLlmItems: 24 }),
    );
    // 短句/长简介/概览共享同一个熔断器实例。
    expect(shortState.options[0]?.circuit).toBe(
      longState.options[0]?.circuit,
    );
  });

  it('首轮短句/长简介全部落空且缺口很大时不重试（避免放大故障）', async () => {
    dbState.executeRows = Array.from({ length: 12 }, (_, index) =>
      row(`a/repo-${index}`),
    );
    for (let index = 0; index < 12; index += 1) {
      summaryState.summaries.set(`a/repo-${index}`, '中文简介。');
    }

    const snapshot = await getDailySnapshot(NOW);
    expect(snapshot?.items).toHaveLength(12);
    expect(summaryState.calls).toHaveLength(1);
    expect(shortState.calls).toHaveLength(1);
    expect(longState.calls).toHaveLength(1);
  });
});

describe('快照读取与重建锁', () => {
  const original = process.env.SNAPSHOT_BUILD_LOCK_TEST;

  afterEach(() => {
    if (original === undefined) delete process.env.SNAPSHOT_BUILD_LOCK_TEST;
    else process.env.SNAPSHOT_BUILD_LOCK_TEST = original;
  });

  it('过期快照允许用于展示读取，但不算今日有效快照', async () => {
    dbState.cacheRows = [
      {
        key: 'digest-snapshot:2026-10-25',
        value: {
          date: '2026-10-25',
          dataDate: '2026-10-25',
          abstract: null,
          items: [item('old/repo')],
        },
        expiresAt: new Date(Date.now() - 1000),
      },
    ];

    expect(await readDailySnapshotCache(NOW)).toBeNull();
    const display = await readSnapshotCacheForDisplay('2026-10-25');
    expect(display?.items.map((entry) => entry.fullName)).toEqual(['old/repo']);
    expect(await readSnapshotCacheForDisplay('2026-10-24')).toBeNull();
  });

  it('锁已过期：原子接管并成功抢到锁', async () => {
    process.env.SNAPSHOT_BUILD_LOCK_TEST = '1';
    dbState.takeoverRows = [{ key: 'snapshot-build:v1:2026-10-25' }];

    const claimed = await tryClaimBuild('2026-10-25', NOW);

    expect(claimed).toBe(true);
    expect(dbState.updateCalls).toHaveLength(1);
    expect(dbState.updateCalls[0]?.expiresAt.getTime()).toBe(
      NOW.getTime() + 5 * 60 * 1000,
    );
    expect(dbState.insertCalls).toHaveLength(0);
  });

  it('锁未过期：接管不到、插入也冲突 → 抢锁失败', async () => {
    process.env.SNAPSHOT_BUILD_LOCK_TEST = '1';
    dbState.takeoverRows = [];
    dbState.lockInsertRows = [];

    const claimed = await tryClaimBuild('2026-10-25', NOW);

    expect(claimed).toBe(false);
    expect(dbState.updateCalls).toHaveLength(1);
    expect(dbState.insertCalls).toHaveLength(1);
    expect(dbState.insertCalls[0]?.key).toBe('snapshot-build:v1:2026-10-25');
  });

  it('没有锁行：插入成功即抢到锁', async () => {
    process.env.SNAPSHOT_BUILD_LOCK_TEST = '1';
    dbState.takeoverRows = [];
    dbState.lockInsertRows = [{ key: 'snapshot-build:v1:2026-10-25' }];

    expect(await tryClaimBuild('2026-10-25', NOW)).toBe(true);
  });
});

describe('composeCandidatesSql', () => {
  it('selects the global top 20 plus each language’s top 15 in SQL', () => {
    // 只在 SQL 里按全局 delta 截断会让小语种整榜进不了候选池（语言偏好为空的
    // 订阅者因此收到 0 条）。这里钉住：语言榜的 15 条在 SQL 里单独排名并保留。
    const compiled = new PgDialect().sqlToQuery(composeCandidatesSql() as SQL);
    const text = compiled.sql.replace(/\s+/g, ' ');
    expect(text).toContain('row_number() over (partition by lower("language")');
    expect(text).toContain('max("entryDate") over ()');
    expect(text).toMatch(/global_rank <= \$?\d+ or language_rank <= \$?\d+/);
  });
});

describe('selectSnapshotPool', () => {
  it('keeps the global top 20 plus each language top 20, deduped', () => {
    const candidates = [
      ...Array.from({ length: 30 }, (_, index) =>
        item(`global/${index}`, { language: 'typescript' }),
      ),
      ...Array.from({ length: 25 }, (_, index) =>
        item(`rust/${index}`, { language: 'rust' }),
      ),
    ];

    const picked = selectSnapshotPool(candidates);
    const names = picked.map((entry) => entry.fullName);

    expect(names.slice(0, 20)).toEqual(
      Array.from({ length: 20 }, (_, index) => `global/${index}`),
    );
    // 语言榜 top 20：typescript 的前 20 已在前 20 中，rust 补 20 条。
    // 与邮箱可选的最大条数（20）对齐，避免「要 20 条只给 15 条」。
    expect(names).toHaveLength(40);
    expect(names.filter((name) => name.startsWith('rust/'))).toEqual(
      Array.from({ length: 20 }, (_, index) => `rust/${index}`),
    );
    expect(new Set(names).size).toBe(names.length);
  });

  it('ignores entries without a language for the per-language pass', () => {
    const candidates = [
      ...Array.from({ length: 20 }, (_, index) => item(`global/${index}`)),
      ...Array.from({ length: 5 }, (_, index) =>
        item(`no-lang/${index}`, { language: null }),
      ),
    ];
    const names = selectSnapshotPool(candidates).map((entry) => entry.fullName);
    expect(names).toHaveLength(20);
  });
});

describe('selectEntriesForPreferences', () => {
  const items = [
    item('a/ai-one', { language: 'python', description: 'LLM toolkit' }),
    item('b/web', { language: 'typescript', topics: ['react'] }),
    item('c/rust-ai', { language: 'rust', topics: ['ai'] }),
    item('d/other', { language: 'go' }),
  ];

  it('returns the same order when no preferences are set', () => {
    expect(
      selectEntriesForPreferences(items, {}).map((entry) => entry.fullName),
    ).toEqual(['a/ai-one', 'b/web', 'c/rust-ai', 'd/other']);
  });

  it('filters by language (case-insensitive, unknown values ignored)', () => {
    const picked = selectEntriesForPreferences(items, {
      languages: ['PYTHON', 'Rust', 'brainfuck'],
    });
    expect(picked.map((entry) => entry.fullName)).toEqual([
      'a/ai-one',
      'c/rust-ai',
    ]);
  });

  it('ranks keyword matches first without dropping the rest', () => {
    const picked = selectEntriesForPreferences(items, { keywords: 'ai' });
    expect(picked.map((entry) => entry.fullName)).toEqual([
      'a/ai-one',
      'c/rust-ai',
      'b/web',
      'd/other',
    ]);
  });

  it('cleans punctuation and lowercases keywords', () => {
    // 「AI！」清洗成 ai：命中 a/ai-one 与 c/rust-ai，其余保持原序。
    const picked = selectEntriesForPreferences(items, { keywords: 'AI！' });
    expect(picked.slice(0, 2).map((entry) => entry.fullName)).toEqual([
      'a/ai-one',
      'c/rust-ai',
    ]);
    // 大小写与首尾空白同样清洗：React → react 命中 b/web 的 topics。
    const react = selectEntriesForPreferences(items, { keywords: ' React ' });
    expect(react[0].fullName).toBe('b/web');
  });

  it('applies language filtering before keyword ranking', () => {
    const picked = selectEntriesForPreferences(items, {
      languages: ['typescript', 'go'],
      keywords: 'ai',
    });
    expect(picked.map((entry) => entry.fullName)).toEqual(['b/web', 'd/other']);
  });

  it('clamps digestCount to 1–20 and falls back on non-numbers', () => {
    const many = Array.from({ length: 25 }, (_, index) => item(`r/${index}`));
    expect(selectEntriesForPreferences(many, { digestCount: 20 })).toHaveLength(20);
    expect(selectEntriesForPreferences(many, { digestCount: 99 })).toHaveLength(20);
    expect(selectEntriesForPreferences(many, { digestCount: 0 })).toHaveLength(1);
    expect(selectEntriesForPreferences(many, { digestCount: 'x' })).toHaveLength(10);
    expect(
      selectEntriesForPreferences(many, {}, 15),
    ).toHaveLength(15);
  });

  it('accept 省略 / 传 undefined 时行为与现在逐字相同', () => {
    expect(selectEntriesForPreferences(items, {}, 10, undefined)).toEqual(
      selectEntriesForPreferences(items, {}, 10),
    );
  });

  it('accept 谓词在 slice 之前生效：剔除后仍凑满条数', () => {
    const picked = selectEntriesForPreferences(
      items,
      { digestCount: 2 },
      10,
      (entry) => !entry.fullName.startsWith('a/') && !entry.fullName.startsWith('b/'),
    );
    // 若先 slice(0,2) 再过滤，这里只剩 0 条。
    expect(picked.map((entry) => entry.fullName)).toEqual(['c/rust-ai', 'd/other']);
  });

  it('accept 在语言过滤与关键词排序之后生效（顺序不变）', () => {
    const picked = selectEntriesForPreferences(
      items,
      { languages: ['python', 'rust', 'go'], keywords: 'ai' },
      10,
      (entry) => entry.language !== 'go',
    );
    expect(picked.map((entry) => entry.fullName)).toEqual(['a/ai-one', 'c/rust-ai']);
  });
});
