import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const dbMock = vi.hoisted(() => ({
  inserts: [] as Array<{ table: unknown; values: unknown; onConflict: unknown }>,
}));
const envMock = vi.hoisted(() => ({ GITHUB_TOKEN: undefined as string | undefined }));

vi.mock('../src/config', () => ({ env: envMock }));
vi.mock('../src/db/client', () => ({
  db: () => ({
    insert: (table: unknown) => ({
      values: (values: unknown) => ({
        onConflictDoUpdate: async (onConflict: unknown) => {
          dbMock.inserts.push({ table, values, onConflict });
        },
      }),
    }),
  }),
}));

import { backfillFavoriteMeta } from '../src/panel/mobile-data.js';

function graphqlResponse(data: Record<string, unknown>): ReturnType<typeof vi.fn> {
  const fetchMock = vi.fn().mockResolvedValue({
    ok: true,
    status: 200,
    json: async () => ({ data }),
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

function restOk(fullName: string, stars: number) {
  const [owner, name] = fullName.split('/');
  return {
    ok: true,
    status: 200,
    json: async () => ({
      full_name: fullName,
      name,
      owner: { login: owner },
      description: '匿名也能读',
      language: 'Go',
      topics: ['agent'],
      stargazers_count: stars,
      html_url: `https://github.com/${fullName}`,
    }),
  };
}

beforeEach(() => {
  dbMock.inserts = [];
  envMock.GITHUB_TOKEN = undefined;
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('收藏补星：GraphQL 批量取仓库元数据', () => {
  it('一次请求取回名字/简介/语言/星数，并写回 repos', async () => {
    const fetchMock = graphqlResponse({
      r0: {
        nameWithOwner: 'Old/Repo',
        description: '一个老仓库',
        stargazerCount: 12345,
        primaryLanguage: { name: 'Go' },
        url: 'https://github.com/Old/Repo',
      },
    });

    const meta = await backfillFavoriteMeta(['old/repo'], 'user-token');

    expect(meta.get('old/repo')).toEqual({
      fullName: 'Old/Repo',
      description: '一个老仓库',
      language: 'Go',
      stars: 12345,
    });
    // 规范名也写进 Map：收藏行大小写和 GitHub 不一致时下一轮 join 仍能命中
    expect(meta.get('old/repo')?.fullName).toBe('Old/Repo');

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://api.github.com/graphql');
    expect((init.headers as Record<string, string>).authorization).toBe(
      'Bearer user-token',
    );
    const body = JSON.parse(String(init.body)) as {
      query: string;
      variables: Record<string, string>;
    };
    expect(body.query).toContain('r0: repository(owner: $o0, name: $n0)');
    expect(body.variables).toEqual({ o0: 'old', n0: 'repo' });

    const upsert = dbMock.inserts[0];
    const rows = upsert?.values as Array<Record<string, unknown>>;
    expect(rows[0]).toMatchObject({
      fullName: 'Old/Repo',
      name: 'Repo',
      owner: 'Old',
      description: '一个老仓库',
      language: 'Go',
      stars: 12345,
      htmlUrl: 'https://github.com/Old/Repo',
      topics: [],
    });
  });

  it('没有 token：退回匿名 REST 取星数并写回 repos', async () => {
    const fetchMock = vi.fn().mockResolvedValue(restOk('a/b', 99));
    vi.stubGlobal('fetch', fetchMock);

    const meta = await backfillFavoriteMeta(['a/b'], '');

    expect(meta.get('a/b')).toMatchObject({ stars: 99, description: '匿名也能读' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://api.github.com/repos/a/b');
    expect((init.headers as Record<string, string>).authorization).toBeUndefined();
    const rows = dbMock.inserts[0]?.values as Array<Record<string, unknown>>;
    expect(rows[0]).toMatchObject({ fullName: 'a/b', stars: 99 });
  });

  it('GraphQL 被 401 拒绝：不再用坏 token 打 REST，匿名兜底拿到星数', async () => {
    const fetchMock = vi.fn().mockImplementation(async (url: string) => {
      if (url.includes('/graphql')) {
        return { ok: false, status: 401, json: async () => ({}) };
      }
      return restOk('bad/repo', 55);
    });
    vi.stubGlobal('fetch', fetchMock);

    const meta = await backfillFavoriteMeta(['bad/repo'], 'expired-token');

    expect(meta.get('bad/repo')).toMatchObject({ stars: 55 });
    const calls = fetchMock.mock.calls as Array<[string, RequestInit]>;
    expect(calls).toHaveLength(2);
    expect(calls[0]?.[0]).toBe('https://api.github.com/graphql');
    expect(calls[1]?.[0]).toBe('https://api.github.com/repos/bad/repo');
    expect((calls[1]?.[1].headers as Record<string, string>).authorization).toBeUndefined();
  });

  it('GraphQL 被拒绝且配置了运营方 token：REST 优先用运营方 token', async () => {
    envMock.GITHUB_TOKEN = 'operator-token';
    const fetchMock = vi.fn().mockImplementation(async (url: string, init?: RequestInit) => {
      if (url.includes('/graphql')) {
        return { ok: false, status: 401, json: async () => ({}) };
      }
      const auth = (init?.headers as Record<string, string> | undefined)?.authorization;
      if (auth !== 'Bearer operator-token') return { ok: false, status: 401, json: async () => ({}) };
      return restOk('bad/repo', 77);
    });
    vi.stubGlobal('fetch', fetchMock);

    const meta = await backfillFavoriteMeta(['bad/repo'], 'expired-token');

    expect(meta.get('bad/repo')).toMatchObject({ stars: 77 });
    const calls = fetchMock.mock.calls as Array<[string, RequestInit]>;
    expect((calls[1]?.[1].headers as Record<string, string>).authorization).toBe(
      'Bearer operator-token',
    );
  });

  it('请求失败：收藏页照常渲染，不写库', async () => {
    const fetchMock = vi.fn().mockRejectedValue(new Error('network down'));
    vi.stubGlobal('fetch', fetchMock);

    const meta = await backfillFavoriteMeta(['a/b'], 'user-token');

    expect(meta.size).toBe(0);
    expect(dbMock.inserts).toHaveLength(0);
  });

  it('仓库不存在（GraphQL 返回 null）：跳过，不影响其他条目', async () => {
    graphqlResponse({
      r0: null,
      r1: {
        nameWithOwner: 'ok/repo',
        description: null,
        stargazerCount: 7,
        primaryLanguage: null,
        url: 'https://github.com/ok/repo',
      },
    });

    const meta = await backfillFavoriteMeta(['gone/repo', 'ok/repo'], 'user-token');

    expect(meta.has('gone/repo')).toBe(false);
    expect(meta.get('ok/repo')).toMatchObject({ stars: 7, language: null });
  });
});
