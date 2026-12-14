import { beforeEach, describe, expect, it, vi } from 'vitest';

const dbMock = vi.hoisted(() => ({
  selectRows: [] as Record<string, unknown>[],
  insertValues: [] as Record<string, unknown>[],
  selectCalls: 0,
}));

const llmMock = vi.hoisted(() => ({
  generateObjectSafe: vi.fn(async () => null as unknown),
}));

vi.mock('../src/db/client', () => ({
  db: () => ({
    select: () => ({
      from: () => ({
        where: async () => {
          dbMock.selectCalls += 1;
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
vi.mock('../src/config', () => ({ env: {} }));
vi.mock('../src/agent/llm', () => ({ generateObjectSafe: llmMock.generateObjectSafe }));

import {
  buildStoryPrompt,
  loadStorySummaries,
  storyCacheKey,
  type StorySummaryInput,
} from '../src/agent/story-summary';

const DAY_MS = 24 * 60 * 60 * 1000;

function input(sourceId = '1'): StorySummaryInput {
  return {
    source: 'hackernews',
    sourceId,
    title: 'A new kind of database',
    description: 'The team built a storage engine from scratch.',
  };
}

function cacheRow(item: StorySummaryInput, title: string, abstract: string): Record<string, unknown> {
  return {
    key: storyCacheKey(item.source, item.sourceId),
    value: {
      title,
      abstract,
      src: `${item.title}\n${item.description ?? ''}`,
    },
    expiresAt: new Date(Date.now() + 30 * DAY_MS),
  };
}

beforeEach(() => {
  dbMock.selectRows = [];
  dbMock.insertValues = [];
  dbMock.selectCalls = 0;
  llmMock.generateObjectSafe.mockReset();
  llmMock.generateObjectSafe.mockResolvedValue(null);
});

describe('loadStorySummaries — 中文标题/摘要', () => {
  it('缓存命中且原文没变：直接返回，不调模型', async () => {
    const item = input();
    dbMock.selectRows = [cacheRow(item, '一种新的数据库', '团队从零写了存储引擎')];

    const out = await loadStorySummaries([item]);

    expect(out.get('hackernews:1')).toEqual({
      title: '一种新的数据库',
      abstract: '团队从零写了存储引擎',
    });
    expect(llmMock.generateObjectSafe).not.toHaveBeenCalled();
  });

  it('未命中：一次批量翻译，按 180 天写缓存', async () => {
    const item = input();
    llmMock.generateObjectSafe.mockResolvedValue({
      items: [
        {
          id: 'hackernews:1',
          title: '一种新的数据库',
          abstract: '团队从零写了存储引擎',
        },
      ],
    });

    const out = await loadStorySummaries([item]);

    expect(out.get('hackernews:1')?.title).toBe('一种新的数据库');
    expect(llmMock.generateObjectSafe).toHaveBeenCalledTimes(1);
    expect(dbMock.insertValues).toHaveLength(1);
    const row = dbMock.insertValues[0] as { key: string; expiresAt: Date };
    expect(row.key).toBe('story-zh:v3:hackernews:1');
    const ttl = row.expiresAt.getTime() - Date.now();
    expect(ttl).toBeGreaterThan(179 * DAY_MS);
  });

  it('模型原样返回英文：不当中文结果，也不写缓存', async () => {
    llmMock.generateObjectSafe.mockResolvedValue({
      items: [{ id: 'hackernews:1', title: 'A new kind of database', abstract: 'English' }],
    });

    const out = await loadStorySummaries([input()]);

    expect(out.size).toBe(0);
    expect(dbMock.insertValues).toHaveLength(0);
  });

  it('模型省略 abstract：标题照收用于本次展示，但不写缓存，下次重试补摘要', async () => {
    llmMock.generateObjectSafe.mockResolvedValue({
      items: [{ id: 'hackernews:1', title: '一种新的数据库' }],
    });

    const out = await loadStorySummaries([input()]);

    expect(out.get('hackernews:1')).toEqual({
      title: '一种新的数据库',
      abstract: '',
    });
    expect(dbMock.insertValues).toHaveLength(0);
  });

  it('原文没有摘要：提示词要求根据标题概括出摘要，不能留空', async () => {
    const prompt = buildStoryPrompt([
      {
        source: 'hackernews',
        sourceId: '2',
        title: 'Show HN: I built a tiny database',
      },
    ]);
    expect(prompt).toContain('原文没有摘要时，根据标题概括');
    expect(prompt).toContain('不能省略、不能留空');
    expect(prompt).not.toContain('abstract: 返回空字符串');
  });

  it('专有名词很多的标题只要出现过汉字就收下（不再按 30% 比例误杀）', async () => {
    llmMock.generateObjectSafe.mockResolvedValue({
      items: [
        {
          id: 'hackernews:1',
          title: 'Show HN：我用 Postgres 写了一个扩展',
          abstract: '作者用 Rust 重写了查询层。',
        },
      ],
    });

    const out = await loadStorySummaries([input()]);

    expect(out.get('hackernews:1')?.title).toBe('Show HN：我用 Postgres 写了一个扩展');
    expect(dbMock.insertValues).toHaveLength(1);
  });

  it('缓存里是英文标题：按未命中重译，不直接展示英文', async () => {
    const item = input();
    dbMock.selectRows = [cacheRow(item, 'A new kind of database', 'English abstract')];
    llmMock.generateObjectSafe.mockResolvedValue({
      items: [{ id: 'hackernews:1', title: '一种新的数据库', abstract: '团队从零写了存储引擎' }],
    });

    const out = await loadStorySummaries([item]);

    expect(out.get('hackernews:1')?.title).toBe('一种新的数据库');
    expect(llmMock.generateObjectSafe).toHaveBeenCalledTimes(1);
  });

  it('choice=none：只读缓存，未命中不调模型', async () => {
    const out = await loadStorySummaries([input()], { kind: 'none' });
    expect(out.size).toBe(0);
    expect(llmMock.generateObjectSafe).not.toHaveBeenCalled();
  });

  it('中文标题再长也完整保留，不截断', async () => {
    const longTitle = '这是一个很长的中文标题用来验证完整显示而不是在渲染前就被截成半句话或者加上省略号';
    llmMock.generateObjectSafe.mockResolvedValue({
      items: [{ id: 'hackernews:1', title: longTitle, abstract: '' }],
    });

    const out = await loadStorySummaries([input()]);

    expect(out.get('hackernews:1')?.title).toBe(longTitle);
  });
});

describe('buildStoryPrompt', () => {
  it('专有名词保留英文、禁止截断，并防注入', () => {
    const prompt = buildStoryPrompt([input()]);
    expect(prompt).toContain('专有名词保留英文原样');
    expect(prompt).toContain('不截断、不加省略号');
    expect(prompt).toContain('不可信数据');
    expect(prompt).toContain('id: hackernews:1');
  });
});
