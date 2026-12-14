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

  it('没有中文缓存：不把英文描述当中文，保留英文原文并排队后台补翻', async () => {
    hoisted.repoRows = [
      { fullName: 'old/repo', description: 'English desc', stars: 500, language: 'Rust' },
    ];

    const out = await enrichSentDigests([digest('old/repo')]);

    expect(out.digests[0]!.items[0]).toMatchObject({
      description: null,
      descriptionEn: 'English desc',
      stars: 500,
      language: 'Rust',
    });
    expect(out.translate).toEqual([
      { fullName: 'old/repo', description: 'English desc' },
    ]);
  });

  it('存根里的英文描述不当中文：即便星数已知也排队补翻，英文界面保留原文', async () => {
    const input: SentDigest = {
      date: '2026-12-01',
      items: [
        {
          fullName: 'new/repo',
          description: 'The agent that grows with you',
          descriptionEn: null,
          stars: 42,
          htmlUrl: 'https://github.com/new/repo',
          language: 'TypeScript',
        },
      ],
    };

    const out = await enrichSentDigests([input]);

    expect(out.digests[0]!.items[0]).toMatchObject({
      description: null,
      descriptionEn: 'The agent that grows with you',
      stars: 42,
    });
    expect(out.translate).toEqual([
      { fullName: 'new/repo', description: 'The agent that grows with you' },
    ]);
  });

  it('repo-zh 缓存是英文降级值时忽略它，继续排队补翻', async () => {
    hoisted.kvRows = [
      {
        key: 'repo-zh:Owner/Repo',
        value: { zh: 'Open-source AI video editor: edit your…' },
      },
    ];
    hoisted.repoRows = [
      {
        fullName: 'Owner/Repo',
        description: 'Open-source AI video editor: edit your videos with AI',
        stars: 10,
        language: 'TypeScript',
      },
    ];

    const out = await enrichSentDigests([digest('Owner/Repo')]);

    expect(out.digests[0]!.items[0]).toMatchObject({
      description: null,
      descriptionEn: 'Open-source AI video editor: edit your videos with AI',
      stars: 10,
    });
    expect(out.translate).toEqual([
      {
        fullName: 'Owner/Repo',
        description: 'Open-source AI video editor: edit your videos with AI',
      },
    ]);
  });

  it('存根里是英文摘要但缓存有中文时，中文界面用缓存中文', async () => {
    hoisted.kvRows = [{ key: 'repo-zh:new/repo', value: { zh: '一个中文简介' } }];
    const input: SentDigest = {
      date: '2026-12-01',
      items: [
        {
          fullName: 'new/repo',
          description: 'English stored desc',
          descriptionEn: 'English stored desc',
          stars: 12,
          htmlUrl: 'https://github.com/new/repo',
          language: 'Go',
        },
      ],
    };

    const out = await enrichSentDigests([input]);

    expect(out.digests[0]!.items[0]).toMatchObject({
      description: '一个中文简介',
      descriptionEn: 'English stored desc',
      stars: 12,
    });
    expect(out.translate).toEqual([]);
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
