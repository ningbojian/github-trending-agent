import type { SQL } from 'drizzle-orm';
import { PgDialect } from 'drizzle-orm/pg-core';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const dbMock = vi.hoisted(() => ({
  inserts: [] as Array<{ table: unknown; values: unknown; onConflict: unknown }>,
  failRepos: false,
  reposTable: null as unknown,
}));

vi.mock('../src/config', () => ({
  env: { TOKEN_ENCRYPT_KEY: 'unit-test-encrypt-key' },
}));
vi.mock('../src/shared/wecom-api', () => ({ sendWeComText: vi.fn() }));
vi.mock('../src/db/client', () => ({
  db: () => ({
    insert: (table: unknown) => ({
      values: (values: unknown) => ({
        onConflictDoUpdate: async (onConflict: unknown) => {
          if (dbMock.failRepos && table === dbMock.reposTable) {
            throw new Error('db down');
          }
          dbMock.inserts.push({ table, values, onConflict });
        },
      }),
    }),
  }),
}));

import { importGithubStars } from '../src/github/stars.js';
import { favorites, repos } from '../src/db/schema.js';

dbMock.reposTable = repos;

function starredRow(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    full_name: 'vercel/next.js',
    name: 'next.js',
    owner: { login: 'vercel' },
    description: 'The React Framework',
    language: 'JavaScript',
    topics: ['react', 'nextjs'],
    stargazers_count: 130000,
    html_url: 'https://github.com/vercel/next.js',
    ...overrides,
  };
}

function stubStarred(rows: unknown[]): ReturnType<typeof vi.fn> {
  const fetchMock = vi.fn().mockResolvedValue({
    status: 200,
    ok: true,
    json: async () => rows,
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

beforeEach(() => {
  dbMock.inserts = [];
  dbMock.failRepos = false;
});

describe('importGithubStars — star 列表顺带落仓库元数据', () => {
  it('收藏行照旧只存名字；stars/简介/语言同时写进 repos', async () => {
    stubStarred([starredRow()]);

    const imported = await importGithubStars('u1', 'gho_test', 'octocat');

    expect(imported).toBe(1);
    const favoriteRows = dbMock.inserts.find((call) => call.table === favorites)
      ?.values as Array<Record<string, unknown>>;
    expect(favoriteRows).toEqual([
      { wecomUserid: 'u1', fullName: 'vercel/next.js', starredOnGithub: true },
    ]);

    const repoRows = dbMock.inserts.find((call) => call.table === repos)
      ?.values as Array<Record<string, unknown>>;
    expect(repoRows[0]).toMatchObject({
      fullName: 'vercel/next.js',
      name: 'next.js',
      owner: 'vercel',
      description: 'The React Framework',
      language: 'JavaScript',
      topics: ['react', 'nextjs'],
      stars: 130000,
      htmlUrl: 'https://github.com/vercel/next.js',
    });
  });

  it('repos.topics 冲突更新用 jsonb_array_length（jsonb 没有 cardinality）', async () => {
    stubStarred([starredRow()]);

    await importGithubStars('u1', 'gho_test', 'octocat');

    const repoInsert = dbMock.inserts.find((call) => call.table === repos);
    const onConflict = repoInsert?.onConflict as {
      set: { topics: unknown };
    };
    const compiled = new PgDialect().sqlToQuery(onConflict.set.topics as SQL);
    expect(compiled.sql).toContain('jsonb_array_length');
    expect(compiled.sql).not.toContain('cardinality');
    expect(compiled.sql).toContain('excluded.topics');
  });

  it('元数据写库失败不影响收藏导入：仍返回导入数量', async () => {
    stubStarred([starredRow()]);
    dbMock.failRepos = true;

    const imported = await importGithubStars('u1', 'gho_test', 'octocat');

    expect(imported).toBe(1);
    expect(dbMock.inserts.some((call) => call.table === favorites)).toBe(true);
    expect(dbMock.inserts.some((call) => call.table === repos)).toBe(false);
  });

  it('缺字段的行用仓库名兜底，坏行直接跳过', async () => {
    stubStarred([
      { full_name: 'only/name' },
      { full_name: 'broken' },
      null,
      'not-an-object',
    ]);

    const imported = await importGithubStars('u1', 'gho_test', 'octocat');

    expect(imported).toBe(1);
    const repoRows = dbMock.inserts.find((call) => call.table === repos)
      ?.values as Array<Record<string, unknown>>;
    expect(repoRows).toHaveLength(1);
    expect(repoRows[0]).toMatchObject({
      fullName: 'only/name',
      name: 'name',
      owner: 'only',
      description: null,
      language: null,
      topics: [],
      stars: 0,
      htmlUrl: 'https://github.com/only/name',
    });
  });
});
