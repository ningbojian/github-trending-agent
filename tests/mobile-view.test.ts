import { describe, expect, it, vi } from 'vitest';

const hoisted = vi.hoisted(() => ({
  archives: [] as Array<{ date: string; candidates: Array<Record<string, unknown>> }>,
  claims: new Set<string>(),
}));

vi.mock('../src/config', () => ({
  env: { TOKEN_ENCRYPT_KEY: 'test-key-for-mobile-clicks' },
}));

vi.mock('../src/agent/association-archive', () => ({
  readAssociationArchives: vi.fn(async () => hoisted.archives),
}));
vi.mock('../src/panel/opportunity-claim', () => ({
  readRecentClaims: vi.fn(async () => hoisted.claims),
  lockOpportunity: vi.fn((userid: string, fullName: string) => `lock-${userid}-${fullName}`),
}));
vi.mock('../src/panel/mobile-data', () => ({
  mobileTrending: vi.fn(async () => [
    { fullName: 'hot/repo', description: '热榜项目', stars: 100, htmlUrl: 'https://github.com/hot/repo' },
  ]),
  mobileFavorites: vi.fn(async () => [
    { fullName: 'fav/repo', description: '收藏项目', stars: 200, htmlUrl: 'https://github.com/fav/repo' },
  ]),
  mobileAccount: vi.fn(async () => ({
    active: true, digestCount: 5, pushTime: '09:00', intervalDays: 1, tracked: 3,
    trackedItems: [{ identifier: 'o/r', displayName: 'o/r' }],
    topics: ['agent'], languages: ['Rust'], keywords: ['llm'],
    facts: ['喜欢 Rust'], setKeyUrl: '/api/set-key?t=tok',
  })),
}));

import { renderMobilePanel, renderMobilePanelAsync } from '../src/panel/mobile-view.js';

const CAND = {
  fullName: 'o/r',
  description: '一个测试仓库',
  stars: 42000,
  htmlUrl: 'https://github.com/o/r',
  matchedTheme: 'agent',
  score: 1,
};

describe('移动端面板', () => {
  it('4 个 Tab，当前 Tab 高亮，底部工具栏样式', () => {
    const html = renderMobilePanel('u1', 'tok', 'opportunity', '');
    for (const label of ['机会', '热榜', '收藏', '我的']) expect(html).toContain(label);
    expect(html).toContain('tab=opportunity');
    expect(html).toContain('class="tab on"');
    expect(html).toContain('position:fixed;bottom:0');
    expect(html).toContain('-4px 4px 0 var(--ink)');
  });

  it('没有顶部状态栏、没有标题', () => {
    const html = renderMobilePanel('u1', 'tok', 'opportunity', '');
    expect(html).not.toContain('class="status"');
    expect(html).not.toContain('▮▮▮');
    expect(html).not.toContain('机会 · 脉冲');
  });

  it('每个 Tab 末尾都有可点击的 GitHub 像素猫', () => {
    for (const tab of ['opportunity', 'trending', 'favorites', 'account']) {
      const html = renderMobilePanel('u1', 'tok', tab, '');
      expect(html).toContain('ghcat-foot');
      expect(html).toContain('https://github.com/ningbojian/github-trending-agent');
    }
  });

  it('顶金币：最近 7 天归档有未领项目时首屏出现（含跨天兜底）', async () => {
    hoisted.claims = new Set();
    // 昨天归档、今天没发过「机会」——也必须出现游戏
    hoisted.archives = [{ date: '2026-12-02', candidates: [CAND] }];
    const html = await renderMobilePanelAsync('u1', 'tok', 'opportunity', 'https://ghtrending.cyou');
    expect(html).toContain('id="coinstage"');
    expect(html).toContain('小人跳起来吃金币');
    expect(html).toContain('action=claim');
    expect(html).toContain("body.set('lock','lock-u1-o/r')"); // 服务端锁定凭证
    expect(html).toContain("body.set('repo','o/r')");
    // 游戏感：像素云、金币自转、吃到粒子
    expect(html).toContain('coin-cloud');
    expect(html).toContain('coinSpin');
    expect(html).toContain('spark');
    // 分层逻辑：金币在上方轨道 top:6px，小人 bottom:10px，平时不重叠
    expect(html).toContain('.coin{position:absolute;top:6px');
    expect(html).toContain('.coin-player{position:absolute;bottom:10px');
    expect(html).toContain('playerJump'); // 只有起跳头部才够到金币
    // 跳跃最高点判定一次，不主动操作（不起跳）绝不接住
    expect(html).toContain('setTimeout(checkCatch,210)');
    expect(html).toContain('if(caught||jumping) return');
    expect(html).not.toContain('requestAnimationFrame'); // 不再每帧检测
    expect(html).toContain("addEventListener('touchstart'");
  });

  it('防重入：当天项目已领则游戏消失', async () => {
    hoisted.claims = new Set(['o/r']);
    hoisted.archives = [{ date: new Date().toISOString().slice(0, 10), candidates: [CAND] }];
    const html = await renderMobilePanelAsync('u1', 'tok', 'opportunity', 'https://ghtrending.cyou');
    expect(html).not.toContain('id="coinstage"'); // CSS 类名仍在，但不生成游戏 DOM
    expect(html).toContain('o/r'); // 归档卡片仍在
  });

  it('机会页按日期分组，今天的标签是「今天」，无接星星彩蛋', async () => {
    hoisted.claims = new Set(['o/r']);
    hoisted.archives = [
      { date: new Date().toISOString().slice(0, 10), candidates: [CAND] },
      { date: '2026-12-02', candidates: [CAND] },
    ];
    const html = await renderMobilePanelAsync('u1', 'tok', 'opportunity', 'https://ghtrending.cyou');
    expect(html).toContain('今天');
    expect(html).toContain('2026-12-02');
    expect(html).not.toContain('egg-stage');
    expect(html).not.toContain('接住 5 颗星星');
  });

  it('无归档时给明确提示，不白屏', async () => {
    hoisted.claims = new Set();
    hoisted.archives = [];
    const html = await renderMobilePanelAsync('u1', 'tok', 'opportunity', 'https://ghtrending.cyou');
    expect(html).toContain('还没有机会记录');
  });

  it('热榜 / 收藏 / 我的 Tab 显示真实数据，无「迁移中」占位', async () => {
    const trending = await renderMobilePanelAsync('u1', 'tok', 'trending', 'https://ghtrending.cyou');
    expect(trending).toContain('今日热榜');
    expect(trending).toContain('近 7 天涨星聚合，和官方当日榜不同'); // 一行说清差异，不占空间
    expect(trending).toContain('hot/repo');
    expect(trending).not.toContain('迁移中');

    const favorites = await renderMobilePanelAsync('u1', 'tok', 'favorites', 'https://ghtrending.cyou');
    expect(favorites).toContain('我的收藏');
    expect(favorites).toContain('fav/repo');
    expect(favorites).toContain('取消收藏'); // 收藏页的按钮是取消，不是重复标「收藏」
    expect(favorites).not.toContain('>收藏</button>');
    expect(favorites).not.toContain('迁移中');

    const account = await renderMobilePanelAsync('u1', 'tok', 'account', 'https://ghtrending.cyou');
    expect(account).toContain('已订阅');
    expect(account).toContain('推送设置');
    expect(account).toContain('data-action="save-prefs"');
    expect(account).toContain('我的记忆');
    expect(account).toContain('data-action="remember"');
    expect(account).toContain('data-forget=');
    expect(account).toContain('追踪的仓库');
    expect(account).toContain('data-action="add-tracked"');
    expect(account).toContain('data-remove-tracked=');
    expect(account).toContain('每 N 天推一次');
    expect(account).toContain('min="09:00"'); // 榜单 08:30 才更新，不能设更早
    expect(account).toContain('09:00 / 10:00 两轮触发'); // 说明真实触发机制
    expect(account).toContain('关键词（逗号分隔）');
    expect(account).toContain('配置 / 更换我的 AI Key');
    expect(account).not.toContain('view=history'); // 不跳旧面板
  });

  it('OG 图走像素化端点，展示去 owner 但链接完整', async () => {
    hoisted.claims = new Set(['o/r']);
    hoisted.archives = [{ date: '2026-12-02', candidates: [CAND] }];
    const html = await renderMobilePanelAsync('u1', 'tok', 'opportunity', 'https://ghtrending.cyou');
    expect(html).toContain('/api/panel?view=og-pixel&repo=o%2Fr');
    expect(html).toContain('<div class="title">r</div>');
    expect(html).toMatch(/view=go(&amp;|&)t=/); // 走采集短链，token 内绑完整 repo
  });

  it('口味反馈只在机会页：有感兴趣/不感兴趣，热榜收藏没有', async () => {
    hoisted.claims = new Set(['o/r']);
    hoisted.archives = [{ date: '2026-12-02', candidates: [CAND] }];
    const opportunity = await renderMobilePanelAsync('u1', 'tok', 'opportunity', 'https://ghtrending.cyou');
    expect(opportunity).toContain('data-action="like"');
    expect(opportunity).toContain('data-action="dislike"');
    expect(opportunity).toContain('不感兴趣');

    const trending = await renderMobilePanelAsync('u1', 'tok', 'trending', 'https://ghtrending.cyou');
    expect(trending).not.toContain('data-action="like"');
    const favorites = await renderMobilePanelAsync('u1', 'tok', 'favorites', 'https://ghtrending.cyou');
    expect(favorites).not.toContain('data-action="dislike"');
  });

  it('机会/热榜/收藏三个 Tab 的卡片都走点击短链（行为记录）', async () => {
    hoisted.claims = new Set(['o/r']);
    hoisted.archives = [{ date: '2026-12-02', candidates: [CAND] }];
    for (const tab of ['opportunity', 'trending', 'favorites']) {
      const html = await renderMobilePanelAsync('u1', 'tok', tab, 'https://ghtrending.cyou');
      expect(html).toMatch(/view=go(&amp;|&)t=/); // 每张卡片点击都会被记录
    }
  });

  it('收藏按钮存在；GitHub 猫走直链不记行为', async () => {
    hoisted.claims = new Set(['o/r']);
    hoisted.archives = [{ date: '2026-12-02', candidates: [CAND] }];
    const html = await renderMobilePanelAsync('u1', 'tok', 'opportunity', 'https://ghtrending.cyou');
    expect(html).toContain('data-action="favorite"');
    expect(html).toContain('fav-form');
    // 猫的 href 是仓库直链（唯一不含 view=go 的外链），不污染行为画像
    expect(html).toContain('href="https://github.com/ningbojian/github-trending-agent"');
  });

  it('非法 tab 回落到机会', () => {
    const html = renderMobilePanel('u1', 'tok', 'evil<script>', '');
    expect(html).toContain('class="tab on"');
    expect(html).not.toContain('evil<script>');
  });
});
