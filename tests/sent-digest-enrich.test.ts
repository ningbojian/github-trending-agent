import { beforeEach, describe, expect, it, vi } from 'vitest';

const hoisted = vi.hoisted(() => ({
  kvRows: [] as Array<Record<string, unknown>>,
  repoRows: [] as Array<Record<string, unknown>>,
}));

vi.mock('../src/config', () => ({ env: {} }));
// mobile-data 顶层 import 了一堆表；这里只给 enrichSentDigests 用到的两个表做标记。
vi.mock('../src/db/schema', () => ({
  kvCache: { table: 'kv' },
  repos: { table: 'repos' },
  favorites: { table: 'favorites' },
  sourceItems: { table: 'sourceItems' },
}));
vi.mock('../src/db/client', () => ({
  db: () => ({
    select: () => ({
      from: (table: { table: string }) => ({
        where: async () => (table.table === 'kv' ? hoisted.kvRows : hoisted.repoRows),
      }),
    }),
  }),
}));

import { enrichSentDigests } from '../src/panel/mobile-data.js';
import type { SentDigest } from '../src/agent/sent-digest.js';

function digest(fullName: string): SentDigest {
  return {
    date: '2026-12-01',
    items: [
      {
        fullName,
        description: null,
        descriptionEn: null,
        stars: 0,
        htmlUrl: `https://github.com/${fullName}`,
        language: null,
      },
    ],
  };
}

beforeEach(() => {
  hoisted.kvRows = [];
  hoisted.repoRows = [];
});

describe('往期简报补简介', () => {
  it('旧存根只有名字：命中 repo-zh 缓存就显示中文，星数/语言从 repos 补', async () => {
    hoisted.kvRows = [{ key: 'repo-zh:Owner/Repo', value: { zh: '一个中文简介' } }];
    hoisted.repoRows = [
      { fullName: 'Owner/Repo', description: 'English desc', stars: 123, language: 'Go' },
    ];

    const out = await enrichSentDigests([digest('Owner/Repo')]);

    expect(out.digests[0]!.items[0]).toMatchObject({
      description: '一个中文简介',
      stars: 123,
      language: 'Go',
    });
    expect(out.translate).toEqual([]);
  });

  it('没有中文缓存：先用英文描述兜底，并排队后台补翻', async () => {
    hoisted.repoRows = [
      { fullName: 'old/repo', description: 'English desc', stars: 500, language: 'Rust' },
    ];

    const out = await enrichSentDigests([digest('old/repo')]);

    expect(out.digests[0]!.items[0]).toMatchObject({
      description: 'English desc',
      stars: 500,
      language: 'Rust',
    });
    expect(out.translate).toEqual([
      { fullName: 'old/repo', description: 'English desc' },
    ]);
  });

  it('已经带简介和星数的存根不再改，也不触发补翻', async () => {
    hoisted.kvRows = [{ key: 'repo-zh:new/repo', value: { zh: '缓存里的旧说法' } }];
    const input: SentDigest = {
      date: '2026-12-01',
      items: [
        {
          fullName: 'new/repo',
          description: '推送时的中文简介',
          descriptionEn: 'Push-time English desc',
          stars: 42,
          htmlUrl: 'https://github.com/new/repo',
          language: 'Go',
        },
      ],
    };

    const out = await enrichSentDigests([input]);

    expect(out.digests[0]!.items[0]!.description).toBe('推送时的中文简介');
    expect(out.digests[0]!.items[0]!.stars).toBe(42);
    expect(out.translate).toEqual([]);
  });
});
