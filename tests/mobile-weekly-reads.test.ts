import { beforeEach, describe, expect, it, vi } from 'vitest';

// mobile-data 顶层会读 config；这里只测纯函数和 weekly reads 聚合，不需要真实 env / DB。
vi.mock('../src/config', () => ({ env: { TOKEN_ENCRYPT_KEY: 'test-key' } }));

const hoisted = vi.hoisted(() => ({
  rows: [] as MobileReadingRow[],
  cached: new Map<string, { title: string; abstract: string }>(),
  summaries: new Map<string, { title: string; abstract: string }>(),
  calls: [] as Array<{ items: unknown; choice: unknown }>,
  waited: [] as Promise<unknown>[],
  failTranslate: false,
  holdTranslate: false,
  gate: null as Promise<void> | null,
}));

vi.mock('@vercel/functions', () => ({
  waitUntil: (promise: Promise<unknown>) => {
    hoisted.waited.push(promise);
  },
}));

vi.mock('../src/db/client', () => ({
  db: () => ({
    select: () => ({
      from: () => ({
        where: async () => hoisted.rows,
      }),
    }),
  }),
}));
vi.mock('../src/agent/story-summary', () => ({
  loadStorySummaries: vi.fn(async (items: unknown, choice?: { kind?: string }) => {
    hoisted.calls.push({ items, choice });
    if (choice?.kind === 'none') return hoisted.cached;
    if (hoisted.holdTranslate && hoisted.gate) await hoisted.gate;
    if (hoisted.failTranslate) throw new Error('translate boom');
    return hoisted.summaries;
  }),
}));

import {
  mobileWeeklyReads,
  rankWeeklyReads,
  type MobileReadingRow,
} from '../src/panel/mobile-data.js';

function row(
  source: string,
  sourceId: string,
  title: string,
  score: number,
  comments = 0,
): MobileReadingRow {
  return {
    source,
    sourceId,
    title,
    url: `https://example.com/${sourceId}`,
    description: null,
    metrics:
      source === 'hackernews'
        ? { points: score, comments }
        : { score, comments },
  };
}

beforeEach(() => {
  hoisted.rows = [];
  hoisted.cached = new Map();
  hoisted.summaries = new Map();
  hoisted.calls = [];
  hoisted.waited = [];
  hoisted.failTranslate = false;
  hoisted.holdTranslate = false;
  hoisted.gate = null;
});

describe('本周值得读的数据聚合', () => {
  it('同一故事多天出现只保留一条，记录 daysSeen 与最高分', () => {
    const out = rankWeeklyReads([
      row('hackernews', '1', 'A', 100),
      row('hackernews', '1', 'A 更新标题', 200),
      row('hackernews', '1', 'A', 150),
    ]);
    expect(out).toHaveLength(1);
    expect(out[0]).toMatchObject({
      title: 'A 更新标题',
      score: 200,
      daysSeen: 3,
      discussionUrl: 'https://news.ycombinator.com/item?id=1',
    });
  });

  it('分源配额：最多 3 条 HN + 2 条 Lobsters', () => {
    const rows = [
      ...Array.from({ length: 6 }, (_, i) => row('hackernews', `h${i}`, `H${i}`, 1000 - i)),
      ...Array.from({ length: 4 }, (_, i) => row('lobsters', `l${i}`, `L${i}`, 100 - i)),
    ];
    const out = rankWeeklyReads(rows);
    expect(out.filter((item) => item.source === 'hackernews')).toHaveLength(3);
    expect(out.filter((item) => item.source === 'lobsters')).toHaveLength(2);
    expect(out.map((item) => item.title)).toEqual(['H0', 'H1', 'H2', 'L0', 'L1']);
  });

  it('某源不足时从另一源补齐', () => {
    const out = rankWeeklyReads([
      row('hackernews', 'h1', 'H1', 100),
      row('lobsters', 'l1', 'L1', 50),
      row('lobsters', 'l2', 'L2', 40),
    ]);
    expect(out).toHaveLength(3);
    expect(out.map((item) => item.title)).toEqual(['H1', 'L1', 'L2']);
  });

  it('空数据返回空数组', () => {
    expect(rankWeeklyReads([])).toEqual([]);
  });

  it('Lobsters 的讨论页链接按 short_id 生成', () => {
    const [item] = rankWeeklyReads([row('lobsters', 'abc123', 'L', 10)]);
    expect(item?.discussionUrl).toBe('https://lobste.rs/s/abc123');
  });

  it('HN 摘要清理 HTML：段落转纯文本、纯链接丢弃、标题解实体', () => {
    const out = rankWeeklyReads([
      {
        ...row('hackernews', 'h1', 'What&#x27;s next &amp; why', 100),
        description: '<p>Hello &amp; <a href="https://x.com">world</a></p>',
      },
      {
        ...row('hackernews', 'h2', 'Link only', 90),
        description:
          '<a href="https:&#x2F;&#x2F;x.com&#x2F;foo">https:&#x2F;&#x2F;x.com&#x2F;foo</a>',
      },
    ]);
    const first = out.find((item) => item.sourceId === 'h1');
    const second = out.find((item) => item.sourceId === 'h2');
    expect(first?.title).toBe("What's next & why");
    expect(first?.abstract).toBe('Hello & world');
    expect(second?.abstract).toBeNull();
  });
});

describe('本周值得读 — 中文标题/摘要挂载', () => {
  it('按 source:sourceId 取到翻译结果（修复带前缀 key 查不到的问题）', async () => {
    hoisted.rows = [row('hackernews', '1', 'A', 100), row('lobsters', 'l1', 'L', 50)];
    hoisted.summaries = new Map([
      ['hackernews:1', { title: '甲', abstract: '甲的摘要' }],
      ['lobsters:l1', { title: '乙', abstract: '乙的摘要' }],
    ]);

    const out = await mobileWeeklyReads(new Date('2026-12-14T04:00:00Z'), 7, {
      translate: 'wait',
    });

    expect(out.find((item) => item.sourceId === '1')).toMatchObject({
      titleZh: '甲',
      abstractZh: '甲的摘要',
    });
    expect(out.find((item) => item.sourceId === 'l1')).toMatchObject({
      titleZh: '乙',
      abstractZh: '乙的摘要',
    });
    expect(hoisted.calls).toHaveLength(1);
    expect(hoisted.calls[0]?.choice).toBeUndefined();
  });

  it('翻译结果只有标题没有摘要时，不挂空摘要字段', async () => {
    hoisted.rows = [row('hackernews', '1', 'A', 100)];
    hoisted.summaries = new Map([['hackernews:1', { title: '甲', abstract: '' }]]);

    const out = await mobileWeeklyReads(new Date('2026-12-14T04:00:00Z'), 7, {
      translate: 'wait',
    });

    expect(out[0]).toMatchObject({ titleZh: '甲' });
    expect(out[0]?.abstractZh).toBeUndefined();
  });
});

describe('本周值得读 — 面板路径不阻塞在模型翻译上', () => {
  const date = new Date('2026-12-14T04:00:00Z');

  it('默认只读缓存，未命中的交给 waitUntil 后台补译', async () => {
    hoisted.rows = [row('hackernews', '1', 'A', 100), row('lobsters', 'l1', 'L', 50)];
    hoisted.cached = new Map([['hackernews:1', { title: '甲', abstract: '甲的摘要' }]]);
    hoisted.summaries = new Map([
      ['hackernews:1', { title: '甲', abstract: '甲的摘要' }],
      ['lobsters:l1', { title: '乙', abstract: '乙的摘要' }],
    ]);
    // 模型调用挂起：页面必须不等它，先把缓存结果渲染出去。
    let release = (): void => {};
    hoisted.gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    hoisted.holdTranslate = true;

    const out = await mobileWeeklyReads(date);

    // 本次渲染只用缓存：命中的中文直接用，未命中的保持英文原文，不等模型返回。
    expect(out.find((item) => item.sourceId === '1')).toMatchObject({ titleZh: '甲' });
    expect(out.find((item) => item.sourceId === 'l1')?.titleZh).toBeUndefined();
    expect(hoisted.calls).toHaveLength(2);
    expect(hoisted.calls[0]?.choice).toEqual({ kind: 'none' });
    expect(hoisted.calls[1]?.choice).toBeUndefined();
    expect(hoisted.waited).toHaveLength(1);

    release();
    await hoisted.waited[0];
  });

  it('全部命中缓存时不再发起后台翻译', async () => {
    hoisted.rows = [row('hackernews', '1', 'A', 100)];
    hoisted.cached = new Map([['hackernews:1', { title: '甲', abstract: '甲的摘要' }]]);

    const out = await mobileWeeklyReads(date);

    expect(out[0]).toMatchObject({ titleZh: '甲', abstractZh: '甲的摘要' });
    expect(hoisted.calls).toHaveLength(1);
    expect(hoisted.waited).toHaveLength(0);
  });

  it('后台翻译失败只记日志，waitUntil 收到的是兜底后的 promise', async () => {
    hoisted.rows = [row('hackernews', '1', 'A', 100)];
    hoisted.failTranslate = true;

    const out = await mobileWeeklyReads(date);

    expect(out[0]?.titleZh).toBeUndefined();
    expect(hoisted.waited).toHaveLength(1);
    await expect(hoisted.waited[0]).resolves.toBeUndefined();
  });
});
