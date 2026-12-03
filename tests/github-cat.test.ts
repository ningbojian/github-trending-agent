import { describe, expect, it } from 'vitest';
import { githubCatSvg, githubCatFooterH5, githubCatFooterEmail } from '../src/panel/github-cat.js';
import { BRAND } from '../src/brand.js';

describe('GitHub 原版 mark 像素化', () => {
  const svg = githubCatSvg(32);

  it('是 16x16 点阵、无底色方块（原版 mark 采样，未变形）', () => {
    expect(svg).toContain('viewBox="0 0 16 16"');
    expect(svg).not.toContain('<rect width="16" height="16"'); // 无背景块
  });

  it('用深色像素，可换色', () => {
    expect(svg).toContain('fill="#1a1c2c"');
    expect(githubCatSvg(32, '#fff')).toContain('fill="#fff"');
  });

  it('H5 页脚：12px 微型猫，直链跳仓库、不记行为（同页跳转防微信拦截）', () => {
    const html = githubCatFooterH5();
    expect(html).toContain(`href="${BRAND.repoUrl}"`);
    expect(html).not.toContain('view=go'); // 猫不记行为，不污染画像
    expect(html).not.toContain('target="_blank"');
    expect(html).toContain('width="12" height="12"');
  });

  it('邮件页脚：静态像素猫、无动画、内联样式，点击跳仓库', () => {
    const html = githubCatFooterEmail('#eee');
    expect(html).toContain(`href="${BRAND.repoUrl}"`);
    expect(html).toContain('<svg');
    expect(html).not.toMatch(/animation|@keyframes/);
  });
});
