import { describe, expect, it, vi } from 'vitest';

// mobile-data 顶层会读 config；这里只测纯函数，不需要真实 env / DB。
vi.mock('../src/config', () => ({ env: { TOKEN_ENCRYPT_KEY: 'test-key' } }));

import { rankWeeklyReads, type MobileReadingRow } from '../src/panel/mobile-data.js';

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
    metrics:
      source === 'hackernews'
        ? { points: score, comments }
        : { score, comments },
  };
}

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
});
