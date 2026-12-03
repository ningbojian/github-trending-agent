import { describe, expect, it, vi } from 'vitest';

const hoisted = vi.hoisted(() => ({
  archives: [] as Array<{ date: string; candidates: Array<Record<string, unknown>> }>,
  claims: new Set<string>(),
}));

vi.mock('../src/agent/association-archive', () => ({
  readAssociationArchives: vi.fn(async () => hoisted.archives),
}));
vi.mock('../src/panel/opportunity-claim', () => ({
  readClaims: vi.fn(async () => hoisted.claims),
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
    displayName: '已订阅', digestCount: 5, pushTime: '09:00', tracked: 3, memoryCount: 2,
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

  it('顶金币：当天有未领项目时首屏出现，服务端锁定 + POST 领取', async () => {
    hoisted.claims = new Set();
    hoisted.archives = [{ date: new Date().toISOString().slice(0, 10), candidates: [CAND] }];
    const html = await renderMobilePanelAsync('u1', 'tok', 'opportunity');
    expect(html).toContain('coinstage');
    expect(html).toContain('用小人接住金币');
    expect(html).toContain('action=claim');
    expect(html).toContain("body.set('lock','lock-u1-o/r')"); // 服务端锁定凭证
    expect(html).toContain("body.set('repo','o/r')");
  });

  it('防重入：当天项目已领则游戏消失', async () => {
    hoisted.claims = new Set(['o/r']);
    hoisted.archives = [{ date: new Date().toISOString().slice(0, 10), candidates: [CAND] }];
    const html = await renderMobilePanelAsync('u1', 'tok', 'opportunity');
    expect(html).not.toContain('id="coinstage"'); // CSS 类名仍在，但不生成游戏 DOM
    expect(html).toContain('o/r'); // 归档卡片仍在
  });

  it('机会页按日期分组，今天的标签是「今天」，无接星星彩蛋', async () => {
    hoisted.claims = new Set(['o/r']);
    hoisted.archives = [
      { date: new Date().toISOString().slice(0, 10), candidates: [CAND] },
      { date: '2026-12-02', candidates: [CAND] },
    ];
    const html = await renderMobilePanelAsync('u1', 'tok', 'opportunity');
    expect(html).toContain('今天');
    expect(html).toContain('2026-12-02');
    expect(html).not.toContain('egg-stage');
    expect(html).not.toContain('接住 5 颗星星');
  });

  it('无归档时给明确提示，不白屏', async () => {
    hoisted.claims = new Set();
    hoisted.archives = [];
    const html = await renderMobilePanelAsync('u1', 'tok', 'opportunity');
    expect(html).toContain('还没有机会记录');
  });

  it('热榜 / 收藏 / 我的 Tab 显示真实数据，无「迁移中」占位', async () => {
    const trending = await renderMobilePanelAsync('u1', 'tok', 'trending');
    expect(trending).toContain('今日热榜');
    expect(trending).toContain('hot/repo');
    expect(trending).not.toContain('迁移中');

    const favorites = await renderMobilePanelAsync('u1', 'tok', 'favorites');
    expect(favorites).toContain('我的收藏');
    expect(favorites).toContain('fav/repo');
    expect(favorites).not.toContain('迁移中');

    const account = await renderMobilePanelAsync('u1', 'tok', 'account');
    expect(account).toContain('已订阅');
    expect(account).toContain('每日条数');
    expect(account).not.toContain('view=history'); // 不跳旧面板
  });

  it('OG 图走像素化端点，展示去 owner 但链接完整', async () => {
    hoisted.claims = new Set(['o/r']);
    hoisted.archives = [{ date: '2026-12-02', candidates: [CAND] }];
    const html = await renderMobilePanelAsync('u1', 'tok', 'opportunity');
    expect(html).toContain('/api/og-pixel?repo=o%2Fr');
    expect(html).toContain('<div class="title">r</div>');
    expect(html).toContain('href="https://github.com/o/r"');
  });

  it('非法 tab 回落到机会', () => {
    const html = renderMobilePanel('u1', 'tok', 'evil<script>', '');
    expect(html).toContain('class="tab on"');
    expect(html).not.toContain('evil<script>');
  });
});
