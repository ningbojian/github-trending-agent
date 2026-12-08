import { describe, expect, it } from 'vitest';
import { renderLandingPage, renderSubscribeForm } from '../src/panel/landing-view.js';

describe('入口落地页（像素风）', () => {
  const page = renderLandingPage({
    title: '订阅 Pulse 简报',
    lead: '两个入口任选其一',
    entries: [
      { title: '微信入口', icon: 'wecom', items: ['第一步'], recommended: true,
        button: { label: '扫码加入', href: '/join' } },
      { title: '邮箱入口', icon: 'email', items: ['备用'], note: '灰色提示' },
    ],
  });

  it('含淡入 + 上浮动效，但没有呼吸（入口页不催促）', () => {
    expect(page).toContain('@keyframes cardIn');
    expect(page).toContain('@keyframes floatIn');
    expect(page).not.toContain('breathe');
  });

  it('像素图标用真 SVG 矩阵，不是 emoji', () => {
    expect(page).toContain('shape-rendering="crispEdges"');
    expect((page.match(/<rect /g) ?? []).length).toBeGreaterThan(20);
  });

  it('推荐标记只出现在推荐卡，箭头可 hover', () => {
    expect(page.split('推荐').length - 1).toBe(1);
    expect(page).toContain('class="arrow"');
    expect(page).toContain('transform:translateX(4px)');
  });

  it('二维码、表单入口等内容完整', () => {
    expect(page).toContain('href="/join"');
    expect(page).toContain('灰色提示');
  });
  it('分享元信息齐全，并在正文放真实首图（微信封面兜底）', () => {
    const shared = renderLandingPage({
      title: '订阅 Pulse 简报',
      lead: '说明',
      entries: [{ title: '微信入口', icon: 'wecom', items: [] }],
      share: {
        title: 'Pulse · 分享标题',
        description: '分享描述',
        url: 'https://ghtrending.cyou/api/join',
        image: 'https://ghtrending.cyou/docs/assets/h5-person-avatar-white-640.png',
      },
    });
    expect(shared).toContain('<meta name="description" content="分享描述">');
    expect(shared).toContain('<meta property="og:title" content="Pulse · 分享标题">');
    expect(shared).toContain(
      '<meta property="og:image" content="https://ghtrending.cyou/docs/assets/h5-person-avatar-white-640.png">',
    );
    // 微信内置浏览器可能忽略 og：正文首图才是朋友圈封面的兜底
    expect(shared).toContain(
      '<img class="buddy" src="https://ghtrending.cyou/docs/assets/h5-person-avatar-white-640.png"',
    );
  });
  it('没有分享信息时不输出 og，避免单测/本地写出假地址', () => {
    expect(page).not.toContain('property="og:');
    expect(page).not.toContain('<img class="buddy"');
  });
});

describe('订阅表单页', () => {
  it('有 form 标签和 email 输入，但无动效（专注输入）', () => {
    const html = renderSubscribeForm({ lead: '说明', hint: '提示', email: 'a@b.com' });
    expect(html).toContain('<form method="post" action="/api/subscribe">');
    expect(html).toContain('value="a@b.com"');
    expect(html).not.toContain('@keyframes');
  });
});
