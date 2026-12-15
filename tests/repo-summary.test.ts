import type { SQL } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';
import { beforeEach, describe, expect, it, vi } from 'vitest';

// ---------------------------------------------------------------------------
// Mocks：LLM / db 层 / config —— 不触网、不连库、不调 LLM。
// ---------------------------------------------------------------------------
const llmMock = vi.hoisted(() => ({
  generateObjectSafe: vi.fn(),
}));

const dbMock = vi.hoisted(() => ({
  selectCalls: 0,
  selectConditions: [] as unknown[],
  selectRows: [] as Record<string, unknown>[],
  insertValues: [] as Record<string, unknown>[],
}));

const configMock = vi.hoisted(() => ({
  env: { REPO_SUMMARY_MODE: undefined as string | undefined },
}));

vi.mock('../src/agent/llm', () => ({
  generateObjectSafe: llmMock.generateObjectSafe,
}));

vi.mock('../src/db/client', () => ({
  db: () => ({
    select: () => ({
      from: () => ({
        where: async (condition: unknown) => {
          dbMock.selectCalls += 1;
          dbMock.selectConditions.push(condition);
          return dbMock.selectRows;
        },
      }),
    }),
    insert: () => ({
      values: (rows: unknown) => {
        const arr = Array.isArray(rows) ? rows : [rows];
        dbMock.insertValues.push(...(arr as Record<string, unknown>[]));
        return { onConflictDoUpdate: async () => undefined };
      },
    }),
  }),
}));

vi.mock('../src/config', () => ({ env: configMock.env }));

import {
  loadRepoLongSummaries,
  loadRepoShortSummaries,
  loadRepoSummaries,
} from '../src/agent/repo-summary';

const DAY_MS = 24 * 60 * 60 * 1000;
const LONG_TTL_MS = 180 * DAY_MS;

/** 构造一条 kv_cache 命中行（未过期）。 */
function cacheRow(
  fullName: string,
  zh: string,
  src: string,
  ttlMs: number = LONG_TTL_MS,
): Record<string, unknown> {
  return {
    key: `repo-zh:${fullName}`,
    value: { zh, src },
    expiresAt: new Date(Date.now() + ttlMs),
  };
}

/** 把 drizzle SQL 对象编译为文本 + 参数，便于断言（不触库）。 */
function compileQuery(wrapper: unknown): { sql: string; params: unknown[] } {
  return new PgDialect().sqlToQuery(wrapper as SQL);
}

beforeEach(() => {
  vi.clearAllMocks();
  dbMock.selectCalls = 0;
  dbMock.selectConditions.length = 0;
  dbMock.selectRows.length = 0;
  dbMock.insertValues.length = 0;
  configMock.env.REPO_SUMMARY_MODE = undefined;
  llmMock.generateObjectSafe.mockResolvedValue(null);
});

// ---------------------------------------------------------------------------
// 缓存命中
// ---------------------------------------------------------------------------
describe('loadRepoSummaries — 缓存命中', () => {
  it('全命中：不调用 LLM，返回缓存 zh（src 与当前 description 一致）', async () => {
    dbMock.selectRows.push(
      cacheRow('a/one', '缓存简介一', 'desc one'),
      cacheRow('b/two', '缓存简介二', 'desc two'),
    );

    const map = await loadRepoSummaries([
      { fullName: 'a/one', description: 'desc one' },
      { fullName: 'b/two', description: 'desc two' },
    ]);

    expect(map.get('a/one')).toBe('缓存简介一');
    expect(map.get('b/two')).toBe('缓存简介二');
    expect(llmMock.generateObjectSafe).not.toHaveBeenCalled();
    expect(dbMock.insertValues).toHaveLength(0);
  });

  it('部分命中：只把 miss 放进 LLM 入参 prompt，命中项直接返回缓存 zh', async () => {
    dbMock.selectRows.push(cacheRow('a/one', '缓存一', 'desc one'));
    llmMock.generateObjectSafe.mockResolvedValue({
      summaries: [{ fullName: 'b/two', zh: '新生成简介' }],
    });

    const map = await loadRepoSummaries([
      { fullName: 'a/one', description: 'desc one' },
      { fullName: 'b/two', description: 'desc two' },
    ]);

    expect(map.get('a/one')).toBe('缓存一');
    expect(map.get('b/two')).toBe('新生成简介');
    expect(llmMock.generateObjectSafe).toHaveBeenCalledTimes(1);
    const prompt = String(llmMock.generateObjectSafe.mock.calls[0]?.[1]);
    expect(prompt).toContain('b/two');
    expect(prompt).toContain('desc two');
    expect(prompt).not.toContain('a/one');
  });

  it('src 变化：缓存失效，重新进 LLM 生成（prompt 带新 description）', async () => {
    dbMock.selectRows.push(cacheRow('a/one', '旧缓存', 'old desc'));
    llmMock.generateObjectSafe.mockResolvedValue({
      summaries: [{ fullName: 'a/one', zh: '重新生成的简介' }],
    });

    const map = await loadRepoSummaries([
      { fullName: 'a/one', description: 'new desc' },
    ]);

    expect(map.get('a/one')).toBe('重新生成的简介');
    expect(llmMock.generateObjectSafe).toHaveBeenCalledTimes(1);
    const prompt = String(llmMock.generateObjectSafe.mock.calls[0]?.[1]);
    expect(prompt).toContain('new desc');
  });

  it('缓存 zh 是英文降级值（非中文）：视为未命中，重新调 LLM 生成', async () => {
    dbMock.selectRows.push(
      cacheRow(
        'a/one',
        'Open-source AI video editor: edit your…',
        'desc one',
      ),
    );
    llmMock.generateObjectSafe.mockResolvedValue({
      summaries: [{ fullName: 'a/one', zh: '用 AI 剪辑视频的开源编辑器' }],
    });

    const map = await loadRepoSummaries([
      { fullName: 'a/one', description: 'desc one' },
    ]);

    expect(map.get('a/one')).toBe('用 AI 剪辑视频的开源编辑器');
    expect(llmMock.generateObjectSafe).toHaveBeenCalledTimes(1);
  });

  it('已过期（expiresAt <= now）的行视为未命中，重新生成', async () => {
    dbMock.selectRows.push({
      key: 'repo-zh:a/one',
      value: { zh: '过期缓存', src: 'desc one' },
      expiresAt: new Date(Date.now() - 1000),
    });
    llmMock.generateObjectSafe.mockResolvedValue({
      summaries: [{ fullName: 'a/one', zh: '新鲜简介' }],
    });

    const map = await loadRepoSummaries([
      { fullName: 'a/one', description: 'desc one' },
    ]);

    expect(map.get('a/one')).toBe('新鲜简介');
    expect(llmMock.generateObjectSafe).toHaveBeenCalledTimes(1);
  });
});

// ---------------------------------------------------------------------------
// LLM 失败降级
// ---------------------------------------------------------------------------
describe('loadRepoSummaries — LLM 失败降级', () => {
  it('LLM 返回 null：降级 description 截断 40 字符，并以约 1 天短 TTL 写缓存；无 description 不入 Map 不写缓存', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-10-24T00:00:00Z'));
    try {
      llmMock.generateObjectSafe.mockResolvedValue(null);
      const longDesc =
        'A rather long English description that definitely exceeds forty characters limit.';

      const map = await loadRepoSummaries([
        { fullName: 'a/one', description: longDesc },
        { fullName: 'b/two', description: null },
      ]);

      expect(map.get('a/one')).toBe(`${longDesc.slice(0, 38)}…`);
      expect(map.has('b/two')).toBe(false);

      expect(dbMock.insertValues).toHaveLength(1);
      const written = dbMock.insertValues[0]!;
      expect(written.key).toBe('repo-zh:a/one');
      expect(written.value).toEqual({
        zh: `${longDesc.slice(0, 38)}…`,
        src: longDesc,
      });
      // expiresAt ≈ now + 1 天（冻结时钟下精确相等）
      expect((written.expiresAt as Date).getTime()).toBe(Date.now() + DAY_MS);
    } finally {
      vi.useRealTimers();
    }
  });

  it('英文长描述按词边界截断并加省略号（不切断单词）', async () => {
    llmMock.generateObjectSafe.mockResolvedValue(null);
    const longDesc =
      'Alpha bravo charlie delta echo foxtrot golf hotel india juliet kilo.';

    const map = await loadRepoSummaries([
      { fullName: 'z/nine', description: longDesc },
    ]);

    const zh = map.get('z/nine')!;
    expect(zh).toBe('Alpha bravo charlie delta echo foxtrot…');
    expect(Array.from(zh).length).toBeLessThanOrEqual(40);
    // 省略号之前的每个字符都必须逐字来自原文（只丢掉末尾的半个词）
    expect(longDesc.startsWith(zh.slice(0, -1))).toBe(true);
    expect(zh.slice(0, -1).endsWith(' ')).toBe(false);
  });

  it('LLM 抛错（违反 never-reject 契约）：同样降级截断 + 短 TTL', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-10-24T00:00:00Z'));
    try {
      llmMock.generateObjectSafe.mockRejectedValue(new Error('llm exploded'));
      const desc = 'English description used for degradation path testing.';

      const map = await loadRepoSummaries([
        { fullName: 'a/one', description: desc },
      ]);

      expect(map.get('a/one')).toBe('English description used for…');
      expect(dbMock.insertValues).toHaveLength(1);
      expect((dbMock.insertValues[0]!.expiresAt as Date).getTime()).toBe(
        Date.now() + DAY_MS,
      );
    } finally {
      vi.useRealTimers();
    }
  });
});

// ---------------------------------------------------------------------------
// 中文 description 与 off 开关
// ---------------------------------------------------------------------------
describe('loadRepoSummaries — 中文直取与 REPO_SUMMARY_MODE=off', () => {
  it('中文 description（CJK 占非空白字符 ≥30%）不调 LLM，截断 28 字并以长 TTL 写缓存', async () => {
    const zhDesc =
      '一个用 Rust 编写的高性能终端工具，支持丰富的插件扩展与主题定制功能。这个描述比较长以便验证 28 字截断行为。';

    const map = await loadRepoSummaries([
      { fullName: 'a/one', description: zhDesc },
    ]);

    expect(llmMock.generateObjectSafe).not.toHaveBeenCalled();
    expect(map.get('a/one')).toBe(
      Array.from(zhDesc).slice(0, 28).join(''),
    );
    expect(dbMock.insertValues).toHaveLength(1);
    const written = dbMock.insertValues[0]!;
    expect(written.key).toBe('repo-zh:a/one');
    const ttl = (written.expiresAt as Date).getTime() - Date.now();
    expect(ttl).toBeGreaterThan(LONG_TTL_MS - 5000);
    expect(ttl).toBeLessThanOrEqual(LONG_TTL_MS);
  });

  it('REPO_SUMMARY_MODE=off：完全不调 LLM，全部走 description 截断（短 TTL），无 description 不入 Map', async () => {
    configMock.env.REPO_SUMMARY_MODE = 'off';
    const desc = 'English description that would normally be translated by LLM.';

    const map = await loadRepoSummaries([
      { fullName: 'a/one', description: desc },
      { fullName: 'b/two', description: null },
    ]);

    expect(llmMock.generateObjectSafe).not.toHaveBeenCalled();
    expect(map.get('a/one')).toBe('English description that would…');
    expect(map.has('b/two')).toBe(false);
    expect(dbMock.insertValues).toHaveLength(1);
    const ttl =
      (dbMock.insertValues[0]!.expiresAt as Date).getTime() - Date.now();
    expect(ttl).toBeGreaterThan(DAY_MS - 5000);
    expect(ttl).toBeLessThanOrEqual(DAY_MS);
  });

  it('REPO_SUMMARY_MODE=off 时中文 description 仍走 28 字直取（长 TTL），不调 LLM', async () => {
    configMock.env.REPO_SUMMARY_MODE = 'off';
    const zhDesc = '用 Go 编写的高性能分布式消息队列系统';

    const map = await loadRepoSummaries([
      { fullName: 'a/one', description: zhDesc },
    ]);

    expect(llmMock.generateObjectSafe).not.toHaveBeenCalled();
    expect(map.get('a/one')).toBe(zhDesc);
    const ttl =
      (dbMock.insertValues[0]!.expiresAt as Date).getTime() - Date.now();
    expect(ttl).toBeGreaterThan(LONG_TTL_MS - 5000);
  });

  it('纯韩语 description（谚文 U+AC00+ 不属 CJK 汉字区段）不走中文快路径，必须进 LLM', async () => {
    llmMock.generateObjectSafe.mockResolvedValue({
      summaries: [{ fullName: 'a/one', zh: '韩语开源项目简介' }],
    });

    const map = await loadRepoSummaries([
      {
        fullName: 'a/one',
        description: '한국어로 작성된 오픈소스 프로젝트 설명입니다',
      },
    ]);

    // 回归：CJK 区间若误吞谚文（如第三段起点错写成 U+8C48），此断言会失败。
    expect(llmMock.generateObjectSafe).toHaveBeenCalledTimes(1);
    expect(map.get('a/one')).toBe('韩语开源项目简介');
    expect(dbMock.insertValues).toHaveLength(1);
    expect((dbMock.insertValues[0]!.value as { zh: string }).zh).toBe(
      '韩语开源项目简介',
    );
  });
});

// ---------------------------------------------------------------------------
// 空输入 / 返回值对齐
// ---------------------------------------------------------------------------
describe('loadRepoSummaries — LlmChoice（互动不烧运营方 token）', () => {
  const config = {
    baseUrl: 'https://api.deepseek.com/v1',
    model: 'deepseek-chat',
    apiKey: 'sk-user-000000000000',
  };

  it('kind: none → 只读共享缓存，不调模型、不写缓存，未命中退回 description 截断', async () => {
    dbMock.selectRows = [cacheRow('a/one', '缓存里的中文简介', 'desc one')];

    const map = await loadRepoSummaries(
      [
        { fullName: 'a/one', description: 'desc one' },
        { fullName: 'b/two', description: 'An English description for two' },
      ],
      { kind: 'none' },
    );

    expect(llmMock.generateObjectSafe).not.toHaveBeenCalled();
    expect(dbMock.insertValues).toHaveLength(0);
    expect(map.get('a/one')).toBe('缓存里的中文简介');
    expect(map.get('b/two')).toBe('An English description for two');
  });

  it('kind: user → 用用户配置调一次，成功后仍写回共享缓存（下个用户免费受益）', async () => {
    llmMock.generateObjectSafe.mockResolvedValue({
      summaries: [{ fullName: 'a/one', zh: '写着玩的简介' }],
    });

    const map = await loadRepoSummaries(
      [{ fullName: 'a/one', description: 'desc' }],
      { kind: 'user', config },
    );

    expect(llmMock.generateObjectSafe).toHaveBeenCalledWith(
      expect.anything(),
      expect.any(String),
      config,
    );
    expect(map.get('a/one')).toBe('写着玩的简介');
    expect(dbMock.insertValues).toHaveLength(1);
    const ttl =
      (dbMock.insertValues[0]!.expiresAt as Date).getTime() - Date.now();
    expect(ttl).toBeGreaterThan(LONG_TTL_MS - 5000);
  });
});

describe('loadRepoSummaries — 边界', () => {
  it('空输入：直接返回空 Map，不查库、不调 LLM、不写缓存', async () => {
    const map = await loadRepoSummaries([]);

    expect(map.size).toBe(0);
    expect(dbMock.selectCalls).toBe(0);
    expect(llmMock.generateObjectSafe).not.toHaveBeenCalled();
    expect(dbMock.insertValues).toHaveLength(0);
  });

  it('返回值 Map 的 key 与输入 fullName 对齐（LLM 成功 + 降级混合）', async () => {
    llmMock.generateObjectSafe.mockResolvedValue({
      summaries: [{ fullName: 'a/one', zh: '生成简介' }],
    });
    const fallbackDesc = 'Fallback English description for degradation.';

    const map = await loadRepoSummaries([
      { fullName: 'a/one', description: 'desc one' },
      { fullName: 'b/two', description: fallbackDesc },
      { fullName: 'c/three', description: null },
    ]);

    expect([...map.keys()].sort()).toEqual(['a/one', 'b/two']);
    expect(map.get('a/one')).toBe('生成简介');
    expect(map.get('b/two')).toBe('Fallback English description for…');
  });

  it('LLM 成功：以长 TTL（180 天）回写 kv_cache，src 存当前 description', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-10-24T00:00:00Z'));
    try {
      llmMock.generateObjectSafe.mockResolvedValue({
        summaries: [{ fullName: 'a/one', zh: '终端神器' }],
      });

      await loadRepoSummaries([{ fullName: 'a/one', description: 'desc one' }]);

      expect(dbMock.insertValues).toHaveLength(1);
      const written = dbMock.insertValues[0]!;
      expect(written.value).toEqual({ zh: '终端神器', src: 'desc one' });
      expect((written.expiresAt as Date).getTime()).toBe(
        Date.now() + LONG_TTL_MS,
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it('缓存批量查询：inArray 条件的 params 必须是带 repo-zh: 前缀的完整 key', async () => {
    // 回归：若 select 的 key 去掉 `repo-zh:` 前缀，缓存将 100% miss 且本断言失败。
    llmMock.generateObjectSafe.mockResolvedValue({
      summaries: [{ fullName: 'a/one', zh: '生成简介' }],
    });

    await loadRepoSummaries([{ fullName: 'a/one', description: 'desc one' }]);

    expect(dbMock.selectCalls).toBe(1);
    expect(dbMock.selectConditions).toHaveLength(1);
    const compiled = compileQuery(dbMock.selectConditions[0]);
    expect(compiled.sql).toMatch(/"key" in \(\$\d+\)/);
    expect(compiled.params).toContain('repo-zh:a/one');
  });
});

// ---------------------------------------------------------------------------
// 短简介（news 卡片标题用）：模型生成 ≤10 个汉字的完整短语，绝不截半句
// ---------------------------------------------------------------------------
function shortCacheRow(fullName: string, short: string, src: string): Record<string, unknown> {
  return {
    key: `repo-short:v3:${fullName}`,
    value: { short, src: src + '|' },
    expiresAt: new Date(Date.now() + LONG_TTL_MS),
  };
}

describe('loadRepoShortSummaries — 卡片标题专用短句', () => {
  it('全命中：不调 LLM，直接返回缓存短句', async () => {
    dbMock.selectRows.push(shortCacheRow('a/one', '极快 linter', '中文简介一'));
    llmMock.generateObjectSafe.mockResolvedValue({
      summaries: [{ fullName: 'a/one', short: '不该被调用' }],
    });

    const result = await loadRepoShortSummaries([
      { fullName: 'a/one', zh: '中文简介一' },
    ]);

    expect(result.get('a/one')).toBe('极快 linter');
    expect(llmMock.generateObjectSafe).not.toHaveBeenCalled();
    expect(dbMock.insertValues).toHaveLength(0);
  });

  it('未命中：结合简介与原始 description 生成「能做什么」，写 repo-short 缓存（长 TTL）', async () => {
    llmMock.generateObjectSafe.mockResolvedValue({
      summaries: [{ fullName: 'a/one', short: '一键修复代码风格' }],
    });

    const result = await loadRepoShortSummaries([
      {
        fullName: 'a/one',
        zh: '用 Rust 写的极快 Python linter，替代 flake8',
        description: 'An extremely fast Python linter and code formatter',
        topics: ['python', 'linter', 'formatter'],
      },
    ]);

    expect(result.get('a/one')).toBe('一键修复代码风格');
    const prompt = llmMock.generateObjectSafe.mock.calls[0]?.[1] as string;
    expect(prompt).toContain('不超过 18 个汉字');
    expect(prompt).toContain('完成什么');
    expect(prompt).toContain('用 Rust 写的极快 Python linter');
    // 原始 description/topics 必须一起进 prompt——否则模型只能看到「XX 工具」的类别，写不出能力。
    expect(prompt).toContain('An extremely fast Python linter');
    expect(prompt).toContain('formatter');
    const written = dbMock.insertValues[0]!;
    expect(written.key).toBe('repo-short:v3:a/one');
    expect(written.value).toEqual({
      short: '一键修复代码风格',
      src: '用 Rust 写的极快 Python linter，替代 flake8|An extremely fast Python linter and code formatter',
    });
    const expiresAt = (written.expiresAt as Date).getTime();
    expect(expiresAt).toBeGreaterThanOrEqual(Date.now() + LONG_TTL_MS - 1000);
    expect(expiresAt).toBeLessThanOrEqual(Date.now() + LONG_TTL_MS + 1000);
  });

  it('LLM 失败：不写缓存、不返回——由渲染层退回完整分句或不写', async () => {
    llmMock.generateObjectSafe.mockResolvedValue(null);

    const result = await loadRepoShortSummaries([{ fullName: 'a/one', zh: '中文简介' }]);

    expect(result.size).toBe(0);
    expect(dbMock.insertValues).toHaveLength(0);
  });

  it('模型返回超宽短语（超过 20 列）：丢弃，不把长句硬塞进标题', async () => {
    llmMock.generateObjectSafe.mockResolvedValue({
      summaries: [
        { fullName: 'a/one', short: '这是一个非常非常长的短语完全放不进标题即使两行也放不下' },
      ],
    });

    const result = await loadRepoShortSummaries([{ fullName: 'a/one', zh: '中文简介' }]);

    expect(result.size).toBe(0);
  });

  it('kind: none（用户没配 Key）：只读缓存，不调模型', async () => {
    dbMock.selectRows.push(shortCacheRow('a/one', '缓存短句', '中文简介'));
    llmMock.generateObjectSafe.mockResolvedValue({
      summaries: [{ fullName: 'a/one', short: '不该被调用' }],
    });

    const result = await loadRepoShortSummaries(
      [{ fullName: 'a/one', zh: '中文简介' }],
      { kind: 'none' },
    );

    expect(result.get('a/one')).toBe('缓存短句');
    expect(llmMock.generateObjectSafe).not.toHaveBeenCalled();
  });

  it('REPO_SUMMARY_MODE=off：未命中也只读缓存，不调模型、不写缓存', async () => {
    configMock.env.REPO_SUMMARY_MODE = 'off';
    dbMock.selectRows.push(shortCacheRow('a/one', '缓存短句', '中文简介'));
    llmMock.generateObjectSafe.mockResolvedValue({
      summaries: [{ fullName: 'b/two', short: '不该被调用' }],
    });

    const result = await loadRepoShortSummaries([
      { fullName: 'a/one', zh: '中文简介' },
      { fullName: 'b/two', zh: '中文简介二' },
    ]);

    expect(result.get('a/one')).toBe('缓存短句');
    expect(result.has('b/two')).toBe(false);
    expect(llmMock.generateObjectSafe).not.toHaveBeenCalled();
    expect(dbMock.insertValues).toHaveLength(0);
  });

  it('空输入：不查库、不调模型', async () => {
    const result = await loadRepoShortSummaries([]);
    expect(result.size).toBe(0);
    expect(dbMock.selectCalls).toBe(0);
    expect(llmMock.generateObjectSafe).not.toHaveBeenCalled();
  });
});

describe('loadRepoShortSummaries — 分批', () => {
  it('超过单批上限时拆成多次调用（一次塞太多会超时）', async () => {
    const items = Array.from({ length: 25 }, (_, i) => ({
      fullName: `a/r${i}`,
      zh: `简介${i}`,
    }));
    llmMock.generateObjectSafe.mockImplementation(async (_schema, prompt: string) => {
      const names = [...prompt.matchAll(/- (a\/r\d+)：/g)].map((m) => m[1]!);
      return { summaries: names.map((fullName) => ({ fullName, short: '短句' })) };
    });

    const result = await loadRepoShortSummaries(items);

    expect(result.size).toBe(25);
    expect(llmMock.generateObjectSafe.mock.calls.length).toBeGreaterThan(1);
  });

  it('某一批失败不影响其他批的结果', async () => {
    const items = Array.from({ length: 20 }, (_, i) => ({
      fullName: `a/r${i}`,
      zh: `简介${i}`,
    }));
    let call = 0;
    llmMock.generateObjectSafe.mockImplementation(async (_schema, prompt: string) => {
      call += 1;
      if (call === 1) throw new Error('timeout');
      const names = [...prompt.matchAll(/- (a\/r\d+)：/g)].map((m) => m[1]!);
      return { summaries: names.map((fullName) => ({ fullName, short: '短句' })) };
    });

    const result = await loadRepoShortSummaries(items);

    expect(result.size).toBeGreaterThan(0);
    expect(result.size).toBeLessThan(20);
  });
});

// ---------------------------------------------------------------------------
// 两句推荐 + 「适合谁」：公开页 / 邮件 / 面板详情
// ---------------------------------------------------------------------------
const LONG_TEXT =
  '把仓库的中文简介整理成两句推荐文案，帮助用户判断值不值得打开。第二句补充适用人群和具体使用场景，避免空话和营销词。';
const FIT_TEXT = '独立开发者';

function longCacheRow(fullName: string, long: string, src: string): Record<string, unknown> {
  return {
    key: `repo-long:v1:${fullName}`,
    value: { long, src },
    expiresAt: new Date(Date.now() + LONG_TTL_MS),
  };
}

function fitCacheRow(fullName: string, fit: string, src: string): Record<string, unknown> {
  return {
    key: `repo-fit:v1:${fullName}`,
    value: { fit, src },
    expiresAt: new Date(Date.now() + LONG_TTL_MS),
  };
}

describe('loadRepoLongSummaries — 两句推荐缓存', () => {
  it('long/fit 双命中：不调 LLM，直接返回', async () => {
    const src = '中文简介一|desc one';
    dbMock.selectRows.push(
      longCacheRow('a/one', LONG_TEXT, src),
      fitCacheRow('a/one', FIT_TEXT, src),
    );

    const map = await loadRepoLongSummaries([
      { fullName: 'a/one', zh: '中文简介一', description: 'desc one' },
    ]);

    expect(map.get('a/one')).toEqual({ long: LONG_TEXT, fit: FIT_TEXT });
    expect(llmMock.generateObjectSafe).not.toHaveBeenCalled();
    expect(dbMock.insertValues).toHaveLength(0);
  });

  it('只有 long 命中、fit 缺失：整条重新生成，两个 key 一起写', async () => {
    const src = '中文简介一|desc one';
    dbMock.selectRows.push(longCacheRow('a/one', LONG_TEXT, src));
    llmMock.generateObjectSafe.mockResolvedValue({
      summaries: [{ fullName: 'a/one', long: LONG_TEXT, fit: FIT_TEXT }],
    });

    const map = await loadRepoLongSummaries([
      { fullName: 'a/one', zh: '中文简介一', description: 'desc one' },
    ]);

    expect(map.get('a/one')).toEqual({ long: LONG_TEXT, fit: FIT_TEXT });
    expect(llmMock.generateObjectSafe).toHaveBeenCalledTimes(1);
    expect(dbMock.insertValues.map((row) => row.key).sort()).toEqual([
      'repo-fit:v1:a/one',
      'repo-long:v1:a/one',
    ]);
  });

  it('src 变化：long/fit 都失效，重新生成', async () => {
    dbMock.selectRows.push(
      longCacheRow('a/one', LONG_TEXT, '旧简介|旧 desc'),
      fitCacheRow('a/one', FIT_TEXT, '旧简介|旧 desc'),
    );
    llmMock.generateObjectSafe.mockResolvedValue({
      summaries: [{ fullName: 'a/one', long: LONG_TEXT, fit: FIT_TEXT }],
    });

    const map = await loadRepoLongSummaries([
      { fullName: 'a/one', zh: '中文简介一', description: 'desc one' },
    ]);

    expect(map.size).toBe(1);
    expect(llmMock.generateObjectSafe).toHaveBeenCalledTimes(1);
  });

  it('生成成功：写 long/fit 两个键、180 天 TTL、src=zh|description，且不碰 repo-zh/repo-short', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(new Date('2026-12-06T00:00:00Z'));
    try {
      llmMock.generateObjectSafe.mockResolvedValue({
        summaries: [{ fullName: 'a/one', long: LONG_TEXT, fit: FIT_TEXT }],
      });

      await loadRepoLongSummaries([
        { fullName: 'a/one', zh: '中文简介一', description: 'desc one' },
      ]);

      expect(dbMock.insertValues).toHaveLength(2);
      const byKey = new Map(dbMock.insertValues.map((row) => [row.key, row]));
      expect(byKey.get('repo-long:v1:a/one')!.value).toEqual({
        long: LONG_TEXT,
        src: '中文简介一|desc one',
      });
      expect(byKey.get('repo-fit:v1:a/one')!.value).toEqual({
        fit: FIT_TEXT,
        src: '中文简介一|desc one',
      });
      for (const row of dbMock.insertValues) {
        expect((row.expiresAt as Date).getTime()).toBe(Date.now() + LONG_TTL_MS);
      }
      expect(dbMock.insertValues.some((row) => String(row.key).startsWith('repo-zh:'))).toBe(false);
      expect(dbMock.insertValues.some((row) => String(row.key).startsWith('repo-short:'))).toBe(false);
    } finally {
      vi.useRealTimers();
    }
  });

  it('规范化：fit 去掉「适合：」前缀和句号；long 只保留前两句', async () => {
    llmMock.generateObjectSafe.mockResolvedValue({
      summaries: [
        {
          fullName: 'a/one',
          long: `${LONG_TEXT}第三句话应该被丢掉。`,
          fit: '适合：独立开发者。',
        },
      ],
    });

    const map = await loadRepoLongSummaries([
      { fullName: 'a/one', zh: '中文简介一', description: null },
    ]);

    expect(map.get('a/one')).toEqual({ long: LONG_TEXT, fit: FIT_TEXT });

    const written = new Map(dbMock.insertValues.map((row) => [row.key, row]));
    expect((written.get('repo-long:v1:a/one')!.value as { long: string }).long).toBe(LONG_TEXT);
    expect((written.get('repo-fit:v1:a/one')!.value as { fit: string }).fit).toBe(FIT_TEXT);
  });

  it('模型只给一句 / fit 超长：丢弃该条，不写缓存', async () => {
    llmMock.generateObjectSafe.mockResolvedValue({
      summaries: [
        { fullName: 'a/one', long: '只有一句话，不能当两句推荐用。', fit: FIT_TEXT },
        { fullName: 'b/two', long: LONG_TEXT, fit: '适合所有开发者使用因为真的非常强大' },
      ],
    });

    const map = await loadRepoLongSummaries([
      { fullName: 'a/one', zh: '简介一', description: null },
      { fullName: 'b/two', zh: '简介二', description: null },
    ]);

    expect(map.size).toBe(0);
    expect(dbMock.insertValues).toHaveLength(0);
  });

  it('模型返回未请求的仓库：直接丢弃', async () => {
    llmMock.generateObjectSafe.mockResolvedValue({
      summaries: [
        { fullName: 'a/one', long: LONG_TEXT, fit: FIT_TEXT },
        { fullName: 'evil/repo', long: LONG_TEXT, fit: FIT_TEXT },
      ],
    });

    const map = await loadRepoLongSummaries([
      { fullName: 'a/one', zh: '简介一', description: null },
    ]);

    expect(map.has('evil/repo')).toBe(false);
    expect(map.size).toBe(1);
    expect(dbMock.insertValues.map((row) => row.key).sort()).toEqual([
      'repo-fit:v1:a/one',
      'repo-long:v1:a/one',
    ]);
  });

  it('kind: none / REPO_SUMMARY_MODE=off：只读缓存，不调模型、不写缓存', async () => {
    dbMock.selectRows.push(
      longCacheRow('a/one', LONG_TEXT, '简介一|'),
      fitCacheRow('a/one', FIT_TEXT, '简介一|'),
      longCacheRow('b/two', LONG_TEXT, '简介二|'),
      fitCacheRow('b/two', FIT_TEXT, '简介二|'),
    );

    for (const [choice, mode] of [
      [{ kind: 'none' as const }, undefined],
      [{ kind: 'operator' as const }, 'off'],
    ] as const) {
      configMock.env.REPO_SUMMARY_MODE = mode;
      const map = await loadRepoLongSummaries(
        [
          { fullName: 'a/one', zh: '简介一', description: null },
          { fullName: 'c/three', zh: '简介三', description: null },
        ],
        choice,
      );
      expect(map.get('a/one')).toEqual({ long: LONG_TEXT, fit: FIT_TEXT });
      expect(map.has('c/three')).toBe(false);
    }
    expect(llmMock.generateObjectSafe).not.toHaveBeenCalled();
    expect(dbMock.insertValues).toHaveLength(0);
  });

  it('LLM 返回 null / 抛错：不写缓存，也不抛出', async () => {
    llmMock.generateObjectSafe.mockResolvedValueOnce(null);
    const nullMap = await loadRepoLongSummaries([
      { fullName: 'a/one', zh: '简介一', description: null },
    ]);
    expect(nullMap.size).toBe(0);

    llmMock.generateObjectSafe.mockRejectedValueOnce(new Error('timeout'));
    const failMap = await loadRepoLongSummaries([
      { fullName: 'b/two', zh: '简介二', description: null },
    ]);
    expect(failMap.size).toBe(0);
    expect(dbMock.insertValues).toHaveLength(0);
  });

  it('超过 8 条拆批，批次上限放宽到 8', async () => {
    const items = Array.from({ length: 9 }, (_, i) => ({
      fullName: `a/r${i}`,
      zh: `简介${i}`,
      description: `desc${i}`,
    }));
    llmMock.generateObjectSafe.mockImplementation(async (_schema, prompt: string) => {
      const names = [...prompt.matchAll(/- (a\/r\d+)：中文简介：/g)].map((m) => m[1]!);
      return { summaries: names.map((fullName) => ({ fullName, long: LONG_TEXT, fit: FIT_TEXT })) };
    });

    const map = await loadRepoLongSummaries(items);

    expect(map.size).toBe(9);
    expect(llmMock.generateObjectSafe).toHaveBeenCalledTimes(2);
    expect(dbMock.insertValues).toHaveLength(18);
  });

  it('prompt 明确两句 50–65 字、fit 5–11 字和 JSON 输出契约', async () => {
    llmMock.generateObjectSafe.mockResolvedValue({ summaries: [] });

    await loadRepoLongSummaries([
      {
        fullName: 'a/one',
        zh: '中文简介一',
        description: 'desc one',
        topics: ['cli', 'rust'],
      },
    ]);

    const prompt = String(llmMock.generateObjectSafe.mock.calls[0]?.[1]);
    expect(prompt).toContain('恰好两句话');
    expect(prompt).toContain('50–65');
    expect(prompt).toContain('5–11');
    expect(prompt).toContain('{"summaries"');
    expect(prompt).toContain('desc one');
    expect(prompt).toContain('cli, rust');
  });
});

describe('构建预算 — 快照重建不因模型慢失败拖死', () => {
  it('deadlineMs 已过：不调用模型，摘要降级为英文截断', async () => {
    llmMock.generateObjectSafe.mockResolvedValue({
      summaries: [{ fullName: 'a/one', zh: '不该被用到' }],
    });

    const map = await loadRepoSummaries(
      [{ fullName: 'a/one', description: 'English desc' }],
      { kind: 'operator' },
      { deadlineMs: Date.now() - 1 },
    );

    expect(llmMock.generateObjectSafe).not.toHaveBeenCalled();
    expect(map.get('a/one')).toBe('English desc');
  });

  it('熔断器已打开：短句/长简介直接跳过模型', async () => {
    const circuit = { open: true };
    const shorts = await loadRepoShortSummaries(
      [{ fullName: 'a/one', zh: '中文简介' }],
      { kind: 'operator' },
      { circuit },
    );
    const longs = await loadRepoLongSummaries(
      [{ fullName: 'a/one', zh: '中文简介' }],
      { kind: 'operator' },
      { circuit },
    );

    expect(shorts.size).toBe(0);
    expect(longs.size).toBe(0);
    expect(llmMock.generateObjectSafe).not.toHaveBeenCalled();
  });

  it('把 deadline / circuit 折算后传给 generateObjectSafe', async () => {
    llmMock.generateObjectSafe.mockResolvedValue({ summaries: [] });
    const circuit = { open: false };
    const before = Date.now();

    await loadRepoSummaries(
      [{ fullName: 'a/one', description: 'English desc' }],
      { kind: 'operator' },
      { deadlineMs: before + 90_000, callBudgetMs: 5_000, circuit },
    );

    const call = llmMock.generateObjectSafe.mock.calls[0];
    const options = call?.[3] as { deadlineMs?: number; circuit?: unknown } | undefined;
    expect(options?.circuit).toBe(circuit);
    expect(options?.deadlineMs).toBeGreaterThanOrEqual(before + 4_000);
    expect(options?.deadlineMs).toBeLessThanOrEqual(Date.now() + 5_000);
  });

  it('maxLlmItems 只限制缺失条目的模型调用，缓存命中不受限', async () => {
    dbMock.selectRows.push({
      key: 'repo-short:v3:a/hit',
      value: { short: '命中短句', src: '中文简介一|desc hit' },
      expiresAt: new Date(Date.now() + LONG_TTL_MS),
    });
    llmMock.generateObjectSafe.mockImplementation(async (_schema, prompt: string) => ({
      summaries: [...prompt.matchAll(/- (a\/miss\d+)：/g)].map((m) => ({
        fullName: m[1]!,
        short: '模型短句',
      })),
    }));

    const map = await loadRepoShortSummaries(
      [
        { fullName: 'a/hit', zh: '中文简介一', description: 'desc hit' },
        { fullName: 'a/miss1', zh: '中文简介二', description: 'desc 1' },
        { fullName: 'a/miss2', zh: '中文简介三', description: 'desc 2' },
        { fullName: 'a/miss3', zh: '中文简介四', description: 'desc 3' },
      ],
      { kind: 'operator' },
      { maxLlmItems: 2 },
    );

    expect(map.get('a/hit')).toBe('命中短句');
    expect(map.get('a/miss1')).toBe('模型短句');
    expect(map.get('a/miss2')).toBe('模型短句');
    expect(map.has('a/miss3')).toBe(false);
    const prompt = String(llmMock.generateObjectSafe.mock.calls[0]?.[1]);
    expect(prompt).not.toContain('a/miss3');
  });
});
