import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * 收藏元数据兜底：没有用户 token、或用户 token 过期时，也要能用运营方 token /
 * 匿名 REST 把仓库描述和星数补进 repos，收藏卡片才不会时有时无。
 */
const dbState = vi.hoisted(() => ({
  existing: [] as Array<{ description: string | null }>,
  inserts: [] as Array<{ table: unknown; values: unknown }>,
}));
const envMock = vi.hoisted(() => ({ GITHUB_TOKEN: undefined as string | undefined }));

vi.mock('../src/config', () => ({ env: envMock }));
vi.mock('../src/db/client', () => ({
  db: () => ({
    select: () => ({
      from: () => ({
        where: () => ({
          limit: async () => dbState.existing,
        }),
      }),
    }),
    insert: (table: unknown) => ({
      values: (values: unknown) => ({
        onConflictDoUpdate: async () => {
          dbState.inserts.push({ table, values });
        },
      }),
    }),
  }),
}));

import { ensureRepoMeta } from '../src/panel/mobile-data.js';

function restResponse(fullName: string, stars: number, status = 200) {
  const [owner, name] = fullName.split('/');
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => ({
      full_name: fullName,
      name,
      owner: { login: owner },
      description: '仓库描述',
      language: 'TypeScript',
      topics: ['agent'],
      stargazers_count: stars,
      html_url: `https://github.com/${fullName}`,
    }),
  };
}

beforeEach(() => {
  dbState.existing = [];
  dbState.inserts = [];
  envMock.GITHUB_TOKEN = undefined;
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe('ensureRepoMeta 无 token / token 失效兜底', () => {
  it('没有任何 token：匿名 REST 也能补元数据并写回 repos', async () => {
    const fetchMock = vi.fn().mockResolvedValue(restResponse('a/b', 42));
    vi.stubGlobal('fetch', fetchMock);

    await ensureRepoMeta('a/b');

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://api.github.com/repos/a/b');
    expect((init.headers as Record<string, string>).authorization).toBeUndefined();
    const rows = dbState.inserts[0]?.values as Array<Record<string, unknown>>;
    expect(rows[0]).toMatchObject({
      fullName: 'a/b',
      description: '仓库描述',
      language: 'TypeScript',
      stars: 42,
      topics: ['agent'],
    });
  });

  it('传了用户 token 就带上；被 401 拒绝后自动匿名重试', async () => {
    const fetchMock = vi.fn().mockImplementation(async (_url: string, init?: RequestInit) => {
      const auth = (init?.headers as Record<string, string> | undefined)?.authorization;
      if (auth === 'Bearer bad-token') return restResponse('a/b', 0, 401);
      return restResponse('a/b', 12);
    });
    vi.stubGlobal('fetch', fetchMock);

    await ensureRepoMeta('a/b', 'bad-token');

    expect(fetchMock).toHaveBeenCalledTimes(2);
    const calls = fetchMock.mock.calls as Array<[string, RequestInit]>;
    expect((calls[0]?.[1].headers as Record<string, string>).authorization).toBe(
      'Bearer bad-token',
    );
    expect((calls[1]?.[1].headers as Record<string, string>).authorization).toBeUndefined();
    const rows = dbState.inserts[0]?.values as Array<Record<string, unknown>>;
    expect(rows[0]).toMatchObject({ fullName: 'a/b', stars: 12 });
  });

  it('没有用户 token 时优先用运营方 GITHUB_TOKEN', async () => {
    envMock.GITHUB_TOKEN = 'operator-token';
    const fetchMock = vi.fn().mockResolvedValue(restResponse('a/b', 8));
    vi.stubGlobal('fetch', fetchMock);

    await ensureRepoMeta('a/b');

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect((init.headers as Record<string, string>).authorization).toBe('Bearer operator-token');
  });

  it('repos 里已有描述：直接返回，不请求也不写库', async () => {
    dbState.existing = [{ description: '已有描述' }];
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    await ensureRepoMeta('a/b', 'user-token');

    expect(fetchMock).not.toHaveBeenCalled();
    expect(dbState.inserts).toHaveLength(0);
  });
});
