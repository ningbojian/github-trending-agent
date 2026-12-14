import { beforeEach, describe, expect, it, vi } from 'vitest';

// mobile-data 顶层会读 config；这里只测纯函数和 weekly reads 聚合，不需要真实 env / DB。
vi.mock('../src/config', () => ({ env: { TOKEN_ENCRYPT_KEY: 'test-key' } }));

const hoisted = vi.hoisted(() => ({
  rows: [] as MobileReadingRow[],
  summaries: new Map<string, { title: string; abstract: string }>(),
  calls: [] as unknown[],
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
  loadStorySummaries: vi.fn(async (items: unknown) => {
    hoisted.calls.push(items);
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
  hoisted.summaries = new Map();
  hoisted.calls = [];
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

    const out = await mobileWeeklyReads(new Date('2026-12-14T04:00:00Z'));

    expect(out.find((item) => item.sourceId === '1')).toMatchObject({
      titleZh: '甲',
      abstractZh: '甲的摘要',
    });
    expect(out.find((item) => item.sourceId === 'l1')).toMatchObject({
      titleZh: '乙',
      abstractZh: '乙的摘要',
    });
    expect(hoisted.calls).toHaveLength(1);
  });

  it('翻译结果只有标题没有摘要时，不挂空摘要字段', async () => {
    hoisted.rows = [row('hackernews', '1', 'A', 100)];
    hoisted.summaries = new Map([['hackernews:1', { title: '甲', abstract: '' }]]);

    const out = await mobileWeeklyReads(new Date('2026-12-14T04:00:00Z'));

    expect(out[0]).toMatchObject({ titleZh: '甲' });
    expect(out[0]?.abstractZh).toBeUndefined();
  });
});
