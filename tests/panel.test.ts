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
  favoriteRepo: vi.fn(
    async (): Promise<'synced' | 'auth_failed' | 'sync_failed'> => 'synced',
  ),
  unfavoriteRepo: vi.fn(
    async (): Promise<'removed' | 'auth_failed' | 'failed'> => 'removed',
  ),
  clearGithubBinding: vi.fn(async () => undefined),
  importGithubStars: vi.fn(async () => 0),
}));
const tasteMock = vi.hoisted(() => ({
  setRepoFeedback: vi.fn(async () => undefined),
  clearFeedback: vi.fn(async () => undefined),
}));
const archiveMock = vi.hoisted(() => ({
  readAssociationArchives: vi.fn(
    async (): Promise<
      Array<{
        date: string;
        candidates: Array<{ fullName: string; language?: string | null; topics?: string[] }>;
      }>
    > => [],
  ),
}));
// 塔罗翻牌：面板动作测试只关心端点边界，抽牌逻辑在 tests/tarot-draw.test.ts。
const tarotMock = vi.hoisted(() => ({
  flipTarotCard: vi.fn(
    async (
      _userid: string,
      _slot: number,
    ): Promise<null | {
      day: {
        date: string;
        cards: Array<{
          id: number;
          reversed: boolean;
          question: string;
          good: string;
          bad: string;
        }>;
        flipped: number[];
      };
      collection: { ids: number[] };
      fresh: boolean;
    }> => null,
  ),
}));
// 成长 ping：只验证端点返回；档位计算在 tests/growth.test.ts。
const growthMock = vi.hoisted(() => {
  const state = {
    days: 4,
    level: 3,
    name: '开花',
    nameEn: 'Bloom',
    toNext: 3,
    nextName: '小树',
    nextNameEn: 'Sapling',
    pct: 0,
  };
  return {
    bumpGrowth: vi.fn(async () => state),
    readGrowth: vi.fn(async () => state),
  };
});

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
  // 首屏空态会读订阅偏好；这个测试文件只关心鉴权/动作，固定返回 null。
  readSubscription: async () => null,
}));

// 口味反馈走动态 import：只覆盖写库入口，其余导出用真实现（面板渲染仍要它们）。
vi.mock('../src/agent/taste', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/agent/taste')>();
  return {
    ...actual,
    setRepoFeedback: tasteMock.setRepoFeedback,
    clearFeedback: tasteMock.clearFeedback,
  };
});

vi.mock('../src/agent/association-archive', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../src/agent/association-archive')>();
  return {
    ...actual,
    readAssociationArchives: archiveMock.readAssociationArchives,
  };
});

vi.mock('../src/tarot/draw', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/tarot/draw')>();
  return {
    ...actual,
    // 页面渲染需要：固定一副牌，避免碰真实存储
    ensureDailyDraw: async () => ({
      date: '2026-12-10',
      cards: actual.drawForUser('fixture', '2026-12-10').cards,
      flipped: [],
    }),
    readTarotCollection: async () => ({ ids: [] }),
    flipTarotCard: tarotMock.flipTarotCard,
  };
});

vi.mock('../src/panel/growth', () => ({
  bumpGrowth: growthMock.bumpGrowth,
  readGrowth: growthMock.readGrowth,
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
  // 面板动作测试不碰真实 Key；「我的」页渲染时按未配置处理。
  loadUserLlm: async () => null,
}));

// 短缓存单独测（tests/panel-cache.test.ts）；面板行为测试里一律当未命中。
vi.mock('../src/panel/cache', () => ({
  readPanelDirty: async () => '',
  bumpPanelDirty: async () => {},
  readPanelHtml: async () => null,
  writePanelHtml: async () => {},
  panelCacheScope: () => 'scope',
}));

// 设备准入逻辑单独测（tests/panel-access.test.ts）；面板行为测试默认放行。
const accessMock = vi.hoisted(() => ({
  result: { kind: 'allow', setCookie: 'pulse_panel=sid; HttpOnly' } as
    | { kind: 'allow'; setCookie: string }
    | { kind: 'waiting' }
    | { kind: 'promo' }
    | { kind: 'full' }
    | { kind: 'unavailable' },
}));
vi.mock('../src/panel/access.js', () => ({
  checkPanelAccess: async () => accessMock.result,
}));

// 等待页轮询端点单独测；面板行为测试里固定没有 pending。
vi.mock('../src/panel/approval.js', () => ({
  readApprovalState: async () => 'pending',
}));

import handler from '../api/panel';
import { signPanelToken } from '../src/panel/token';
import { decideTextRoute } from '../src/wecom/route-decision';

function response() {
  const state: {
    status: number;
    body: string;
    headers: Record<string, string | string[]>;
  } = {
    status: 0,
    body: '',
    headers: {},
  };
  const res = {
    status(code: number) {
      state.status = code;
      return res;
    },
    setHeader(name: string, value: string | string[]) {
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
  dbMock.selectQueue.length = 0;
  dbMock.updateCalls.length = 0;
  dbMock.deleteCalls.length = 0;
  versionMock.version = 1;
  accessMock.result = { kind: 'allow', setCookie: 'pulse_panel=sid; HttpOnly' };
});

describe('api/panel 鉴权', () => {
  it('没有 token → 回推广页，不显示错误页', async () => {
    const { state, res } = response();
    await handler({ method: 'GET', query: {} }, res);
    expect(state.status).toBe(302);
    expect(state.headers.Location).toBe('/api/join?from=panel');
  });

  it('版本不匹配 → 回推广页（旧链接彻底作废）', async () => {
    versionMock.version = 2;
    const stale = signPanelToken('alice', 1);
    const { state, res } = response();
    await handler({ method: 'GET', query: { t: stale, view: 'overview' } }, res);
    expect(state.status).toBe(302);
    expect(state.headers.Location).toBe('/api/join?from=panel');
    versionMock.version = 1;
  });

  it('转发链接/抓取器 → 推广页，零个人数据', async () => {
    accessMock.result = { kind: 'promo' };
    const { state, res } = response();
    await handler(
      { method: 'GET', query: { t: token(), view: 'mobile', tab: 'favorites' } },
      res,
    );
    expect(state.status).toBe(302);
    expect(state.headers.Location).toBe('/api/join?from=panel');
    expect(state.headers['set-cookie']).toBeUndefined();
  });

  it('新设备 → 先跳到公开加入页（带主人验证入口），不在面板这一侧发消息', async () => {
    accessMock.result = { kind: 'waiting' };
    const value = token();
    const { state, res } = response();
    await handler({ method: 'GET', query: { t: value, view: 'mobile' } }, res);
    expect(state.status).toBe(302);
    // 默认落 Join 公开页：好友误点不会自动进验证码页被骚扰，主人点页内入口再验证。
    expect(state.headers.Location).toBe(`/api/join?t=${encodeURIComponent(value)}`);
  });

  it('设备数已满 → 409', async () => {
    accessMock.result = { kind: 'full' };
    const { state, res } = response();
    await handler({ method: 'GET', query: { t: token(), view: 'mobile' } }, res);
    expect(state.status).toBe(409);
  });

  it('准入库读不了 → 503，不误判成「没权限」', async () => {
    accessMock.result = { kind: 'unavailable' };
    const { state, res } = response();
    await handler({ method: 'GET', query: { t: token(), view: 'mobile' } }, res);
    expect(state.status).toBe(503);
    expect(state.body).toContain('暂时验证不了');
  });
});

describe('api/panel 确认状态轮询', () => {
  it('没有设备 Cookie → none', async () => {
    const { state, res } = response();
    await handler(
      { method: 'GET', query: { t: token(), view: 'approval-status' } },
      res,
    );
    expect(state.status).toBe(200);
    expect(JSON.parse(state.body)).toEqual({ status: 'none' });
  });

  it('带设备 Cookie → 返回该设备自己的 pending 状态', async () => {
    const { state, res } = response();
    await handler(
      {
        method: 'GET',
        query: { t: token(), view: 'approval-status' },
        headers: { cookie: 'pulse_panel=Abcdefghijklmnop1234' },
      },
      res,
    );
    expect(JSON.parse(state.body)).toEqual({ status: 'pending' });
  });

  it('token 已过期 → 返回 expired JSON，而不是 302（轮询要能收尾）', async () => {
    const { state, res } = response();
    await handler(
      { method: 'GET', query: { t: 'abc', view: 'approval-status' } },
      res,
    );
    expect(state.status).toBe(200);
    expect(JSON.parse(state.body)).toEqual({ status: 'expired' });
  });
});

describe('api/panel 安全边界', () => {
  it('所有响应都带防嵌套头（不给自己以外的页面嵌）', async () => {
    const { state, res } = response();
    await handler({ method: 'GET', query: {} }, res); // 401 也一样带
    expect(state.headers['x-frame-options']).toBe('DENY');
    expect(state.headers['content-security-policy']).toContain("frame-ancestors 'none'");
  });

  it('个人页面不许缓存，也不把带 token 的 URL 通过 Referer 漏出去', async () => {
    const { state, res } = response();
    await handler({ method: 'GET', query: { t: token(), view: 'mobile' } }, res);
    expect(state.headers['cache-control']).toBe('private, no-store');
    expect(state.headers['referrer-policy']).toBe('no-referrer');
  });

  it('放行时把设备 Cookie 带在响应上（续期 90 天）', async () => {
    accessMock.result = {
      kind: 'allow',
      setCookie: 'pulse_panel=sid; HttpOnly; Max-Age=7776000',
    };
    const { state, res } = response();
    await handler({ method: 'GET', query: { t: token(), view: 'mobile' } }, res);
    expect(state.headers['set-cookie']).toContain('pulse_panel=');
    expect(state.headers['set-cookie']).toContain('Max-Age=7776000');
  });

  it('?lang=en：写设备 Cookie + 订阅偏好，并按英文渲染', async () => {
    const { state, res } = response();
    await handler(
      { method: 'GET', query: { t: token(), view: 'mobile', tab: 'account', lang: 'en' } },
      res,
    );
    expect(state.status).toBe(200);
    expect(state.body).toContain('<html lang="en">');
    expect(state.body).toContain('My Pulse');
    const cookies = state.headers['set-cookie'];
    expect(Array.isArray(cookies)).toBe(true);
    expect(cookies).toEqual(
      expect.arrayContaining([
        expect.stringContaining('pulse_panel='),
        expect.stringContaining('pulse_lang=en'),
      ]),
    );
    expect(prefsMock.mergePreferences).toHaveBeenCalledWith('alice', { uiLang: 'en' });
  });

  it('设备 Cookie 是英文时，普通打开也按英文渲染', async () => {
    const { state, res } = response();
    await handler(
      {
        method: 'GET',
        query: { t: token(), view: 'mobile', tab: 'account' },
        headers: { cookie: 'pulse_lang=en' },
      },
      res,
    );
    expect(state.body).toContain('<html lang="en">');
    expect(state.body).toContain('My Pulse');
    expect(prefsMock.mergePreferences).not.toHaveBeenCalled();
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

  it('旧表单的 POST → 303 回对应 H5 Tab，不再执行桌面动作', async () => {
    const { state, res } = response();
    await handler(
      {
        method: 'POST',
        query: { t: token(), view: 'settings' },
        body: { action: 'resubscribe' },
      },
      res,
    );
    expect(state.status).toBe(303);
    expect(state.headers.Location).toContain('view=mobile');
    expect(state.headers.Location).toContain('tab=account');
    expect(prefsMock.mergePreferences).not.toHaveBeenCalled();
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
    const payload = JSON.parse(state.body) as {
      ok: boolean;
      message: string;
      needBind?: boolean;
      url?: string;
    };
    expect(payload.ok).toBe(false);
    expect(payload.needBind).toBe(true);
    expect(payload.message).toContain('没有绑定 GitHub Token');
    expect(payload.url).toContain('github.com/login/oauth/authorize');
    // 未绑定就没有 star 可写，不能触达写路径
    expect(starsMock.favoriteRepo).not.toHaveBeenCalled();
  });

  it('H5 未绑定 GitHub 时点取消收藏 → 同样返回绑定入口', async () => {
    starsMock.loadBindingAuth.mockResolvedValueOnce({ kind: 'unbound' });
    const { state, res } = response();
    await handler(
      {
        method: 'POST',
        query: { t: token(), view: 'mobile', action: 'unfavorite', tab: 'favorites' },
        body: { repo: 'o/r' },
      },
      res,
    );
    expect(state.status).toBe(400);
    const payload = JSON.parse(state.body) as {
      ok: boolean;
      needBind?: boolean;
      url?: string;
      message: string;
    };
    expect(payload.ok).toBe(false);
    expect(payload.needBind).toBe(true);
    expect(payload.url).toContain('github.com/login/oauth/authorize');
    expect(payload.message).toContain('没有绑定 GitHub Token');
    expect(payload.message).toContain('取消收藏前先绑定 GitHub');
    expect(starsMock.unfavoriteRepo).not.toHaveBeenCalled();
  });

  it('H5 已收藏但 GitHub 授权失效 → 仍返回成功（本地已收藏），不误报失败', async () => {
    starsMock.favoriteRepo.mockResolvedValueOnce('auth_failed');
    dbMock.selectQueue.push([]); // 收藏冷却查询：空 = 没在冷却
    dbMock.selectQueue.push([{ starred: false }]); // 尚未同步过
    const { state, res } = response();
    await handler(
      {
        method: 'POST',
        query: { t: token(), view: 'mobile', action: 'favorite', tab: 'trending' },
        body: { repo: 'owner/repo' },
      },
      res,
    );
    expect(state.status).toBe(200);
    const payload = JSON.parse(state.body) as {
      ok: boolean;
      message: string;
      needBind?: boolean;
      url?: string;
    };
    expect(payload.ok).toBe(true);
    expect(payload.message).toContain('已收藏到 Pulse：owner/repo');
    expect(payload.message).toContain('GitHub 授权已过期');
    // 授权过期也必须有可点的重新绑定入口
    expect(payload.needBind).toBe(true);
    expect(payload.url).toContain('github.com/login/oauth/authorize');
    expect(starsMock.favoriteRepo).toHaveBeenCalledWith('alice', 'gho_test', 'owner/repo');
  });

  it('H5 取消收藏遇到 GitHub 授权失效 → 报失败，不谎称已取消', async () => {
    starsMock.unfavoriteRepo.mockResolvedValueOnce('auth_failed');
    dbMock.selectQueue.push([]); // 收藏冷却查询：空 = 没在冷却
    const { state, res } = response();
    await handler(
      {
        method: 'POST',
        query: { t: token(), view: 'mobile', action: 'unfavorite', tab: 'favorites' },
        body: { repo: 'vercel/next.js' },
      },
      res,
    );
    expect(state.status).toBe(400);
    const payload = JSON.parse(state.body) as {
      ok: boolean;
      message: string;
      needBind?: boolean;
      url?: string;
    };
    expect(payload.ok).toBe(false);
    expect(payload.message).toContain('没取消成功');
    expect(payload.needBind).toBe(true);
    expect(payload.url).toContain('github.com/login/oauth/authorize');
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

  it('H5 保存推送设置 → 回执区分「热榜即时」与「机会明天」', async () => {
    const { state, res } = response();
    await handler(
      {
        method: 'POST',
        query: { t: token(), view: 'mobile', action: 'save-prefs' },
        body: {
          pushTime: '10:30',
          digestCount: '5',
          opportunityCount: '2',
          intervalDays: '1',
          keywords: 'agent',
          languages: 'go',
        },
      },
      res,
    );
    expect(state.status).toBe(200);
    expect(prefsMock.mergePreferences).toHaveBeenCalledWith(
      'alice',
      expect.objectContaining({
        pushTime: '10:30',
        digestCount: 5,
        opportunityCount: 2,
      }),
    );
    const payload = JSON.parse(state.body) as { ok: boolean; message: string };
    expect(payload.ok).toBe(true);
    expect(payload.message).toContain('热榜筛选即时生效，机会明天按新口味生成');
  });

  it('H5 取消所有关注方向 → 提交空数组，而不是保留旧值', async () => {
    const { state, res } = response();
    await handler(
      {
        method: 'POST',
        query: { t: token(), view: 'mobile', action: 'save-prefs' },
        body: {
          pushTime: '10:30',
          digestCount: '5',
          opportunityCount: '2',
          intervalDays: '1',
          topicsPresent: '1',
          keywords: '',
          languages: '',
        },
      },
      res,
    );
    expect(state.status).toBe(200);
    expect(prefsMock.mergePreferences).toHaveBeenCalledWith(
      'alice',
      expect.objectContaining({ topics: [] }),
    );
  });

  it('H5 重置口味 → 文案说明热榜恢复不限、机会明天，且不删联想缓存', async () => {
    const { state, res } = response();
    await handler(
      {
        method: 'POST',
        query: { t: token(), view: 'mobile', action: 'reset-taste' },
        body: {},
      },
      res,
    );
    expect(state.status).toBe(200);
    expect(prefsMock.mergePreferences).toHaveBeenCalledWith('alice', {
      topics: [],
      keywords: [],
      languages: [],
    });
    expect(tasteMock.clearFeedback).toHaveBeenCalledWith('alice');
    const payload = JSON.parse(state.body) as { message: string };
    expect(payload.message).toContain('热榜已恢复不限；明天的机会按热门来');
    expect(dbMock.deleteCalls).toHaveLength(0);
  });

  it('H5 红心反馈 → 回执说明热榜即时、机会明天，且不删当天联想缓存', async () => {
    archiveMock.readAssociationArchives.mockResolvedValueOnce([
      {
        date: '2026-12-07',
        candidates: [{ fullName: 'o/r', language: 'Go', topics: ['agent'] }],
      },
    ]);
    const { state, res } = response();
    await handler(
      {
        method: 'POST',
        query: { t: token(), view: 'mobile', action: 'like' },
        body: { repo: 'o/r' },
      },
      res,
    );
    expect(state.status).toBe(200);
    expect(tasteMock.setRepoFeedback).toHaveBeenCalledWith('alice', 'o/r', 'like', {
      fullName: 'o/r',
      language: 'Go',
      topics: ['agent'],
    });
    const payload = JSON.parse(state.body) as { message: string };
    expect(payload.message).toContain('热榜即时调整，机会明天生效');
    expect(dbMock.deleteCalls).toHaveLength(0);
  });

  it('H5 不感兴趣 / 撤销反馈 → 文案区分即时与明天', async () => {
    archiveMock.readAssociationArchives.mockResolvedValue([
      {
        date: '2026-12-07',
        candidates: [{ fullName: 'o/r', language: 'Go', topics: ['agent'] }],
      },
    ]);
    for (const [action, expected] of [
      ['dislike', '这类少推'],
      ['clear', '撤销了'],
    ] as const) {
      const { state, res } = response();
      await handler(
        {
          method: 'POST',
          query: { t: token(), view: 'mobile', action },
          body: { repo: 'o/r' },
        },
        res,
      );
      expect(state.status).toBe(200);
      const payload = JSON.parse(state.body) as { message: string };
      expect(payload.message).toContain(expected);
      expect(payload.message).toContain('热榜即时调整，机会明天生效');
    }
    expect(tasteMock.setRepoFeedback).toHaveBeenCalledWith('alice', 'o/r', null, {
      fullName: 'o/r',
      language: 'Go',
      topics: ['agent'],
    });
    expect(dbMock.deleteCalls).toHaveLength(0);
  });

  it('H5 翻塔罗 → 回牌面与阅读块，前端就地换面', async () => {
    const card = {
      id: 17,
      reversed: false,
      question: '今天有没有一个人帮了你一个小忙，你没说谢谢？',
      good: '补一句谢谢',
      bad: '理所当然',
    };
    tarotMock.flipTarotCard.mockResolvedValueOnce({
      day: {
        date: '2026-12-10',
        cards: [card, { ...card, id: 3 }, { ...card, id: 4 }],
        flipped: [0],
      },
      collection: { ids: [17] },
      fresh: true,
    });
    const { state, res } = response();
    await handler(
      {
        method: 'POST',
        query: { t: token(), view: 'mobile', action: 'tarot-flip' },
        body: { slot: '0' },
      },
      res,
    );
    expect(state.status).toBe(200);
    expect(tarotMock.flipTarotCard).toHaveBeenCalledWith('alice', 0);
    const payload = JSON.parse(state.body) as {
      ok: boolean;
      card: { name: string };
      faceHtml: string;
      html: string;
      note: string;
      collected: number;
      fresh: boolean;
    };
    expect(payload.ok).toBe(true);
    expect(payload.card.name).toBe('星星');
    expect(payload.faceHtml).toContain('星星');
    expect(payload.faceHtml).toContain('正位');
    expect(payload.html).toContain('宜 · 补一句谢谢');
    expect(payload.html).toContain('data-tarot-share');
    expect(payload.note).toContain('今天还有 2 张');
    expect(payload.fresh).toBe(true);
    expect(payload.collected).toBe(1);
  });

  it('H5 成长 ping：打开页面就算今天来过，并返回成长卡最新数据', async () => {
    const { state, res } = response();
    await handler(
      {
        method: 'POST',
        query: { t: token(), view: 'mobile', action: 'growth-ping' },
        body: {},
      },
      res,
    );
    expect(state.status).toBe(200);
    expect(growthMock.bumpGrowth).toHaveBeenCalledWith('alice');
    const payload = JSON.parse(state.body) as {
      ok: boolean;
      growth: { days: number; leftHtml: string; right: string; plant: string; pct: number };
    };
    expect(payload.ok).toBe(true);
    expect(payload.growth.days).toBe(4);
    expect(payload.growth.leftHtml).toContain('连续 4 天');
    expect(payload.growth.right).toContain('再 3 天到小树');
    expect(payload.growth.plant).toContain('<svg');
  });

  it('H5 翻塔罗：槽位越界 → 400，不写任何东西', async () => {
    const { state, res } = response();
    await handler(
      {
        method: 'POST',
        query: { t: token(), view: 'mobile', action: 'tarot-flip' },
        body: { slot: '9' },
      },
      res,
    );
    expect(state.status).toBe(400);
    const payload = JSON.parse(state.body) as { ok: boolean; message: string };
    expect(payload.ok).toBe(false);
    expect(payload.message).toContain('没有这张牌');
  });

});

describe('命令路由', () => {
  it('「我的面板」路由到 panel', () => {
    expect(decideTextRoute('我的面板')).toEqual({ kind: 'handler', handler: 'panel' });
  });
});
