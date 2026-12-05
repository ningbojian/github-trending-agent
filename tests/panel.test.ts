import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * 面板端点的关键边界：鉴权、版本失效、设置校验、跟踪动作。
 * 渲染内容只做包含断言，不逐字锁 HTML。
 */

const dbMock = vi.hoisted(() => ({
  selectQueue: [] as unknown[],
  updateCalls: [] as Record<string, unknown>[],
  deleteCalls: [] as unknown[],
}));

const versionMock = vi.hoisted(() => ({ version: 1 }));
const trackingMock = vi.hoisted(() => ({
  listTracked: vi.fn(async () => [] as Array<Record<string, unknown>>),
  addTrackedRepo: vi.fn(async () => ({ ok: true, displayName: 'a/b', stars: 1 })),
  removeTracked: vi.fn(async () => undefined),
}));
const prefsMock = vi.hoisted(() => ({
  mergePreferences: vi.fn(async () => undefined),
}));
const starsMock = vi.hoisted(() => ({
  loadBindingAuth: vi.fn(
    async (): Promise<
      | { kind: 'ok'; token: string; login: string }
      | { kind: 'unbound' }
      | { kind: 'expired' }
    > => ({ kind: 'ok' as const, token: 'gho_test', login: 'alice-gh' }),
  ),
  favoriteRepo: vi.fn(async () => 'synced' as const),
  unfavoriteRepo: vi.fn(async () => 'removed' as const),
  clearGithubBinding: vi.fn(async () => undefined),
  importGithubStars: vi.fn(async () => 0),
}));
const profileMock = vi.hoisted(() => ({
  readProfile: vi.fn(async () => ({
    facts: ['我主要做 Agent 开发'],
    updatedAt: '2026-10-29T00:00:00.000Z',
  })),
  rememberFact: vi.fn(async () => 'added' as const),
  forgetFacts: vi.fn(async () => ['我主要做 Agent 开发']),
  forgetAll: vi.fn(async () => true),
  PROFILE_MAX_FACTS: 20,
  PROFILE_MAX_FACT_CHARS: 100,
}));
const weeklyMock = vi.hoisted(() => ({
  readWeekStats: vi.fn(async () => ({
    pushed: 6,
    favorited: 3,
    liked: 1,
    disliked: 0,
    more: ['rust', 'agent'],
    less: [] as string[],
  })),
}));
const weatherMock = vi.hoisted(() => ({
  getWeatherForRequest: vi.fn(async () => ({
    condition: 'sun' as const,
    temperature: 26,
    city: '北京',
  })),
}));

vi.mock('../src/config', () => ({
  env: { TOKEN_ENCRYPT_KEY: 'panel-test-key' },
}));

vi.mock('../src/db/client', () => {
  /** 可 await 的 select 流水线：where/orderBy/limit 任意位置 await 都弹队列。 */
  function pipeline() {
    const chain = {
      orderBy: () => chain,
      limit: () => chain,
      then: (
        onFulfilled?: (value: unknown) => unknown,
        onRejected?: (reason: unknown) => unknown,
      ) =>
        Promise.resolve(dbMock.selectQueue.shift() ?? []).then(
          onFulfilled,
          onRejected,
        ),
    };
    return chain;
  }

  return {
    db: () => ({
      select: () => ({ from: () => ({ where: () => pipeline() }) }),
      update: () => ({
        set: (values: Record<string, unknown>) => ({
          where: async () => {
            dbMock.updateCalls.push(values);
          },
        }),
      }),
      insert: () => ({
        values: () => ({ onConflictDoUpdate: async () => undefined }),
      }),
      delete: () => ({
        where: async (condition: unknown) => {
          dbMock.deleteCalls.push(condition);
        },
      }),
    }),
  };
});

vi.mock('../src/panel/version', () => ({
  getPanelVersion: async () => versionMock.version,
  bumpPanelVersion: async () => versionMock.version + 1,
}));

vi.mock('../src/agent/tracking-service', () => ({
  listTracked: trackingMock.listTracked,
  addTrackedRepo: trackingMock.addTrackedRepo,
  removeTracked: trackingMock.removeTracked,
}));

vi.mock('../src/agent/subscription-store', () => ({
  mergePreferences: prefsMock.mergePreferences,
}));

vi.mock('../src/github/stars', () => ({
  loadBindingAuth: starsMock.loadBindingAuth,
  favoriteRepo: starsMock.favoriteRepo,
  unfavoriteRepo: starsMock.unfavoriteRepo,
  clearGithubBinding: starsMock.clearGithubBinding,
  importGithubStars: starsMock.importGithubStars,
}));

// 删除 AI Key：只关心是否调用了清空逻辑。
const userLlmMock = vi.hoisted(() => ({
  clearUserLlm: vi.fn(async () => undefined),
}));
vi.mock('../src/agent/user-llm', () => ({
  clearUserLlm: userLlmMock.clearUserLlm,
}));

vi.mock('../src/agent/profile', () => ({
  readProfile: profileMock.readProfile,
  rememberFact: profileMock.rememberFact,
  forgetFacts: profileMock.forgetFacts,
  forgetAll: profileMock.forgetAll,
  PROFILE_MAX_FACTS: profileMock.PROFILE_MAX_FACTS,
  PROFILE_MAX_FACT_CHARS: profileMock.PROFILE_MAX_FACT_CHARS,
}));

vi.mock('../src/agent/weekly-review', () => ({
  readWeekStats: weeklyMock.readWeekStats,
}));

vi.mock('../src/weather/service', () => ({
  getWeatherForRequest: weatherMock.getWeatherForRequest,
}));

// 面板天气在 handler 里统一取一次；测试固定返回晴天，避免额外的 DB 读取。
const panelWeatherMock = vi.hoisted(() => ({
  weatherForPanel: vi.fn(async () => ({
    condition: 'sun' as const,
    temperature: 26,
    city: '北京',
  })),
}));

vi.mock('../src/panel/weather', () => ({
  weatherForPanel: panelWeatherMock.weatherForPanel,
}));

// 今日洞察只读快照缓存；测试默认没有快照，避免额外的队列消费。
const snapshotMock = vi.hoisted(() => ({
  readDailySnapshotCache: vi.fn(async (): Promise<unknown> => null),
}));
vi.mock('../src/agent/digest-snapshot', () => ({
  readDailySnapshotCache: snapshotMock.readDailySnapshotCache,
}));

// 短缓存单独测（tests/panel-cache.test.ts）；面板行为测试里一律当未命中。
vi.mock('../src/panel/cache', () => ({
  readPanelDirty: async () => '',
  bumpPanelDirty: async () => {},
  readPanelHtml: async () => null,
  writePanelHtml: async () => {},
}));

import handler from '../api/panel';
import { signPanelToken } from '../src/panel/token';
import { decideTextRoute } from '../src/wecom/route-decision';

function response() {
  const state: { status: number; body: string; headers: Record<string, string> } = {
    status: 0,
    body: '',
    headers: {},
  };
  const res = {
    status(code: number) {
      state.status = code;
      return res;
    },
    setHeader(name: string, value: string) {
      state.headers[name] = value;
      return res;
    },
    send(body: string) {
      state.body = body;
    },
  };
  return { state, res };
}

function token(): string {
  return signPanelToken('alice', versionMock.version);
}

beforeEach(() => {
  vi.clearAllMocks();
  snapshotMock.readDailySnapshotCache.mockResolvedValue(null);
  dbMock.selectQueue.length = 0;
  dbMock.updateCalls.length = 0;
  dbMock.deleteCalls.length = 0;
  versionMock.version = 1;
});

describe('api/panel 鉴权', () => {
  it('没有 token → 401', async () => {
    const { state, res } = response();
    await handler({ method: 'GET', query: {} }, res);
    expect(state.status).toBe(401);
  });

  it('版本不匹配 → 401（链接已被重置）', async () => {
    versionMock.version = 2;
    const stale = signPanelToken('alice', 1);
    const { state, res } = response();
    await handler({ method: 'GET', query: { t: stale, view: 'overview' } }, res);
    expect(state.status).toBe(401);
    versionMock.version = 1;
  });
});

describe('api/panel 安全边界', () => {
  it('所有响应都带防嵌套头（不给自己以外的页面嵌）', async () => {
    const { state, res } = response();
    await handler({ method: 'GET', query: {} }, res); // 401 也一样带
    expect(state.headers['x-frame-options']).toBe('DENY');
    expect(state.headers['content-security-policy']).toContain("frame-ancestors 'none'");
  });

  it('配图端点没签名 → 403，不当公开图片代理', async () => {
    const { state, res } = response();
    await handler({ method: 'GET', query: { view: 'og-pixel', repo: 'o/r' } }, res);
    expect(state.status).toBe(403);
    expect(state.body).toContain('bad signature');
  });

  it('配图端点签名不对 → 403（改仓库名换不出新图）', async () => {
    const { state, res } = response();
    await handler(
      { method: 'GET', query: { view: 'og-pixel', repo: 'evil/repo', s: 'aaaaaaaaaaaaaaaa' } },
      res,
    );
    expect(state.status).toBe(403);
  });
});

describe('api/panel 视图', () => {
  it('旧链接一律 301 到 H5 对应 Tab（桌面布局不再可达）', async () => {
    const mapping: Array<[string, string]> = [
      ['overview', 'opportunity'],
      ['opportunities', 'opportunity'],
      ['history', 'trending'],
      ['favorites', 'favorites'],
      ['memory', 'account'],
      ['settings', 'account'],
      ['tracking', 'account'],
      ['checkup', 'account'],
    ];
    for (const [view, tab] of mapping) {
      const { state, res } = response();
      await handler({ method: 'GET', query: { t: token(), view } }, res);
      expect(state.status).toBe(301);
      expect(state.headers.Location).toContain('view=mobile');
      expect(state.headers.Location).toContain(`tab=${tab}`);
      expect(state.headers.Location).toContain('t=');
    }
    // 不带 view 的老入口也跳，默认落机会页
    const bare = response();
    await handler({ method: 'GET', query: { t: token() } }, bare.res);
    expect(bare.state.status).toBe(301);
    expect(bare.state.headers.Location).toContain('tab=opportunity');
  });

  it('301 只对 GET 生效：旧表单的 POST 仍按原路径执行', async () => {
    dbMock.selectQueue.push([{ preferences: {}, active: true }]);
    const { state, res } = response();
    await handler(
      { method: 'POST', query: { t: token(), view: 'settings' }, body: { action: 'resubscribe' } },
      res,
    );
    expect(state.status).not.toBe(301);
    expect(prefsMock.mergePreferences).toHaveBeenCalled();
  });

  it('设置越界 → 400 且不写库', async () => {
    dbMock.selectQueue.push([
      { preferences: { languages: [], keywords: [] }, active: true },
    ]);
    const { state, res } = response();
    await handler(
      {
        method: 'POST',
        query: { t: token(), view: 'settings' },
        body: {
          pushTime: '25:99',
          digestCount: '8',
          intervalDays: '1',
          languages: '',
          keywords: '',
        },
      },
      res,
    );
    expect(state.status).toBe(400);
    expect(state.body).toContain('推送时间');
    expect(state.body).toContain('name="weatherCity"');
    expect(prefsMock.mergePreferences).not.toHaveBeenCalled();
  });

  it('跟踪动作成功 → 200 并带确认', async () => {
    const { state, res } = response();
    await handler(
      {
        method: 'POST',
        query: { t: token(), view: 'tracking' },
        body: { action: 'track', repo: 'a/b' },
      },
      res,
    );
    expect(state.status).toBe(200);
    expect(state.body).toContain('跟上了');
    expect(trackingMock.addTrackedRepo).toHaveBeenCalledWith('alice', 'a/b');
  });

  it('暂停推送 → 走 mergePreferences(active:false)', async () => {
    dbMock.selectQueue.push([
      { preferences: { languages: [], keywords: [] }, active: true },
    ]);
    dbMock.selectQueue.push([]); // archives
    const { state, res } = response();
    await handler(
      {
        method: 'POST',
        query: { t: token(), view: 'overview' },
        body: { action: 'unsubscribe' },
      },
      res,
    );
    expect(state.status).toBe(200);
    expect(prefsMock.mergePreferences).toHaveBeenCalledWith(
      'alice',
      {},
      { active: false },
    );
    expect(state.body).toContain('先安静几天');
  });

  it('删除 AI Key → 调用 clearUserLlm', async () => {
    dbMock.selectQueue.push([{ preferences: {}, active: true }]);
    const { state, res } = response();
    await handler(
      {
        method: 'POST',
        query: { t: token(), view: 'settings' },
        body: { action: 'clear-llm' },
      },
      res,
    );
    expect(userLlmMock.clearUserLlm).toHaveBeenCalledWith('alice');
    expect(state.body).toContain('已删除你的 AI Key');
  });

  it('解除 GitHub 绑定 → 调用 clearGithubBinding', async () => {
    dbMock.selectQueue.push([{ preferences: {}, active: true }]);
    const { state, res } = response();
    await handler(
      {
        method: 'POST',
        query: { t: token(), view: 'settings' },
        body: { action: 'unbind-github' },
      },
      res,
    );
    expect(starsMock.clearGithubBinding).toHaveBeenCalledWith('alice');
    expect(state.body).toContain('已解除 GitHub 绑定');
  });

  it('同步 GitHub 收藏 → importGithubStars', async () => {
    starsMock.importGithubStars.mockResolvedValueOnce(3);
    dbMock.selectQueue.push([]); // renderFavorites 的收藏列表
    const { state, res } = response();
    await handler(
      {
        method: 'POST',
        query: { t: token(), view: 'favorites' },
        body: { action: 'sync-stars' },
      },
      res,
    );
    expect(starsMock.importGithubStars).toHaveBeenCalledWith(
      'alice',
      'gho_test',
      'alice-gh',
    );
    expect(state.body).toContain('同步了 3 个收藏');
  });

  it('H5 未绑定 GitHub 时点收藏 → 直接返回授权链接，让前端当场跳转', async () => {
    starsMock.loadBindingAuth.mockResolvedValueOnce({ kind: 'unbound' });
    const { state, res } = response();
    await handler(
      {
        method: 'POST',
        query: { t: token(), view: 'mobile', action: 'favorite', tab: 'trending' },
        body: { repo: 'o/r' },
      },
      res,
    );
    expect(state.status).toBe(400);
    const payload = JSON.parse(state.body) as { ok: boolean; needBind?: boolean; url?: string };
    expect(payload.ok).toBe(false);
    expect(payload.needBind).toBe(true);
    expect(payload.url).toContain('github.com/login/oauth/authorize');
    // 未绑定就没有 star 可写，不能触达写路径
    expect(starsMock.favoriteRepo).not.toHaveBeenCalled();
  });

  it('H5 取消收藏 → 带回剩几张、共几页，收藏页才能就地判空', async () => {
    dbMock.selectQueue.push([]); // 收藏冷却查询：空 = 没在冷却
    dbMock.selectQueue.push([{ n: 3 }]); // 取消之后的收藏总数
    const { state, res } = response();
    await handler(
      {
        method: 'POST',
        query: { t: token(), view: 'mobile', action: 'unfavorite', tab: 'favorites' },
        body: { repo: 'vercel/next.js' },
      },
      res,
    );
    expect(state.status).toBe(200);
    const payload = JSON.parse(state.body) as {
      ok: boolean;
      remaining?: number;
      pages?: number;
    };
    expect(payload.ok).toBe(true);
    expect(payload.remaining).toBe(3);
    expect(payload.pages).toBe(1);
  });

  it('H5 首屏保存方向 → 只写合法 topics，脏值丢弃', async () => {
    const { state, res } = response();
    await handler(
      {
        method: 'POST',
        query: { t: token(), view: 'mobile', action: 'save-topics' },
        body: { topics: ['agent', 'frontend', 'not-a-direction'] },
      },
      res,
    );
    expect(state.status).toBe(200);
    expect(prefsMock.mergePreferences).toHaveBeenCalledWith('alice', {
      topics: ['agent', 'frontend'],
    });
    const payload = JSON.parse(state.body) as { ok: boolean; message: string };
    expect(payload.ok).toBe(true);
    expect(payload.message).toContain('方向记下了');
  });

  it('收藏动作 → 校验 owner/repo 后调用 favoriteRepo', async () => {
    dbMock.selectQueue.push([]); // renderFavorites 的收藏列表
    const { state, res } = response();
    await handler(
      {
        method: 'POST',
        query: { t: token(), view: 'favorites' },
        body: { action: 'favorite', fullName: 'vercel/next.js' },
      },
      res,
    );
    expect(starsMock.favoriteRepo).toHaveBeenCalledWith(
      'alice',
      'gho_test',
      'vercel/next.js',
    );
    expect(state.body).toContain('收好了');
    expect(state.body).toContain('vercel/next.js');
  });

  it('收藏动作的非法仓库名 → 不触达 stars 写路径', async () => {
    dbMock.selectQueue.push([]);
    const { state, res } = response();
    await handler(
      {
        method: 'POST',
        query: { t: token(), view: 'favorites' },
        body: { action: 'favorite', fullName: '../../evil' },
      },
      res,
    );
    expect(starsMock.favoriteRepo).not.toHaveBeenCalled();
    expect(state.body).toContain('仓库名不对');
  });

  it('取消收藏动作 → unfavoriteRepo', async () => {
    dbMock.selectQueue.push([]);
    const { state, res } = response();
    await handler(
      {
        method: 'POST',
        query: { t: token(), view: 'favorites' },
        body: { action: 'unfavorite', fullName: 'vercel/next.js' },
      },
      res,
    );
    expect(starsMock.unfavoriteRepo).toHaveBeenCalledWith(
      'alice',
      'gho_test',
      'vercel/next.js',
    );
    expect(state.body).toContain('取消了');
    expect(state.body).toContain('vercel/next.js');
  });

  it('记忆写入仍走原动作（页面已下线，动作保留给微信侧）', async () => {
    const added = response();
    await handler(
      {
        method: 'POST',
        query: { t: token(), view: 'memory' },
        body: { action: 'remember', fact: '我在做 Agent' },
      },
      added.res,
    );
    expect(profileMock.rememberFact).toHaveBeenCalledWith('alice', '我在做 Agent');
    expect(added.state.body).toContain('记住了');
  });
});

describe('命令路由', () => {
  it('「我的面板」路由到 panel', () => {
    expect(decideTextRoute('我的面板')).toEqual({ kind: 'handler', handler: 'panel' });
  });
});
