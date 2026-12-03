import { describe, expect, it, vi } from 'vitest';

const hoisted = vi.hoisted(() => ({
  archives: [] as Array<{ date: string; candidates: Array<Record<string, unknown>> }>,
}));

vi.mock('../src/agent/association-archive', () => ({
  readAssociationArchives: vi.fn(async () => hoisted.archives),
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

describe('移动端面板（v11 定稿）', () => {
  it('4 个 Tab，当前 Tab 高亮', () => {
    const html = renderMobilePanel('u1', 'tok', 'opportunity', '');
    expect(html).toContain('机会');
    expect(html).toContain('热榜');
    expect(html).toContain('收藏');
    expect(html).toContain('我的');
    expect(html).toContain('tab=opportunity');
    expect(html).toContain('class="tab on"');
  });

  it('Tab 是底部工具栏格子（星露谷式），选中格凸起点亮', () => {
    const html = renderMobilePanel('u1', 'tok', 'opportunity', '');
    expect(html).toContain('position:fixed;bottom:0');
    expect(html).toContain('.tab.on{background:#f4f1ea'); // 选中格亮底
    expect(html).toContain('-4px 4px 0 var(--ink)'); // 硬边凸起投影
    expect(html).toContain('shape-rendering="crispEdges"'); // 像素图标
  });

  it('每个 Tab 页面末尾都有可点击的 GitHub 像素猫', () => {
    for (const tab of ['opportunity', 'trending', 'favorites', 'account']) {
      const html = renderMobilePanel('u1', 'tok', tab, '');
      expect(html).toContain('ghcat-foot');
      expect(html).toContain('https://github.com/ningbojian/github-trending-agent');
    }
  });

  it('机会页按日期分组，今天的标签是「今天」', async () => {
    hoisted.archives = [
      { date: new Date().toISOString().slice(0, 10), candidates: [CAND] },
      { date: '2026-12-02', candidates: [CAND] },
    ];
    const html = await renderMobilePanelAsync('u1', 'tok', 'opportunity');
    expect(html).toContain('今天');
    expect(html).toContain('2026-12-02');
    expect(html).toContain('o/r');
  });

  it('无归档时给明确提示 + 接星星彩蛋，不白屏', async () => {
    hoisted.archives = [];
    const html = await renderMobilePanelAsync('u1', 'tok', 'opportunity');
    expect(html).toContain('还没有机会记录');
    expect(html).toContain('egg-stage');
    expect(html).toContain('接住 5 颗星星');
  });

  it('OG 图走像素化端点', async () => {
    hoisted.archives = [{ date: '2026-12-02', candidates: [CAND] }];
    const html = await renderMobilePanelAsync('u1', 'tok', 'opportunity');
    expect(html).toContain('/api/og-pixel?repo=o%2Fr');
  });

  it('展示去掉 owner，但卡片链接仍是完整名', async () => {
    hoisted.archives = [{ date: '2026-12-02', candidates: [CAND] }];
    const html = await renderMobilePanelAsync('u1', 'tok', 'opportunity');
    expect(html).toContain('<div class="title">r</div>'); // 只显示 repo
    expect(html).toContain('href="https://github.com/o/r"'); // 链接完整
  });

  it('同名时保留 owner', async () => {
    hoisted.archives = [{
      date: '2026-12-02',
      candidates: [
        { ...CAND, fullName: 'foo/agent' },
        { ...CAND, fullName: 'bar/agent', htmlUrl: 'https://github.com/bar/agent' },
      ],
    }];
    const html = await renderMobilePanelAsync('u1', 'tok', 'opportunity');
    expect(html).toContain('<div class="title">foo/agent</div>');
    expect(html).toContain('<div class="title">bar/agent</div>');
  });

  it('我的 Tab 保留旧面板入口（渐进迁移）', () => {
    const html = renderMobilePanel('u1', 'tok', 'account', '');
    expect(html).toContain('历史简报');
    expect(html).toContain('view=history');
    expect(html).toContain('设置');
  });

  it('非法 tab 回落到机会', () => {
    const html = renderMobilePanel('u1', 'tok', 'evil<script>', '');
    expect(html).toContain('class="tab on"');
    expect(html).not.toContain('evil<script>');
  });
});
