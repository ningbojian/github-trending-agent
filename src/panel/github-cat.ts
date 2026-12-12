import { BRAND } from '../brand.js';
import { escapeHtml } from '../http/html.js';

/**
 * GitHub 原版 mark 的 16×16 像素化——直接对官方矢量轮廓采样，未加眼睛/爪子/底色，
 * 保持原 mark 的干净剪影（它就是一只章鱼猫，点击跳仓库，语义天成）。
 *
 * 只用于页面末尾的「去看看仓库」小彩蛋：H5 四个 Tab 与邮件简报末尾。
 * H5 带游动像素点动画（CSS），邮件客户端剥离动画，退化为静态像素点。
 */

// 官方 GitHub mark 16×16 采样；D=深色像素，.=透明（无方块底）
const MARK: readonly string[] = [
  '.....DDDDDD.....',
  '...DDDDDDDDDD...',
  '..DDDDDDDDDDDD..',
  '.DDD.DDDDDD.DDD.',
  '.DDD........DDD.',
  'DDDD........DDDD',
  'DDD..........DDD',
  'DDD..........DDD',
  'DDD..........DDD',
  'DDD..........DDD',
  'DDDD........DDDD',
  '.DDDDD....DDDDD.',
  '.DD.DD....DDDDD.',
  '..DD......DDDD..',
  '...DDD....DDD...',
  '................',
];

/** 像素化 GitHub mark 的 SVG（无底色方块，深色像素直接画在页面底色上）。 */
export function githubCatSvg(size: number, color = '#1a1c2c'): string {
  let rects = '';
  for (let y = 0; y < MARK.length; y += 1) {
    for (let x = 0; x < MARK[y]!.length; x += 1) {
      if (MARK[y]![x] !== 'D') continue;
      rects += `<rect x="${x}" y="${y}" width="1" height="1" fill="${color}"/>`;
    }
  }
  return `<svg viewBox="0 0 16 16" width="${size}" height="${size}" shape-rendering="crispEdges" xmlns="http://www.w3.org/2000/svg" aria-hidden="true">${rects}</svg>`;
}

/**
 * H5 用：末尾页脚（仅像素猫，点击跳仓库）。
 * 故意走直链、不记行为——它是仓库入口，不是兴趣信号，
 * 记进 repo_clicks 会污染行为画像（让本项目出现在「已看过」里）。
 */
export function githubCatFooterH5(lang: 'zh' | 'en' = 'zh'): string {
  const label = lang === 'en' ? 'GitHub repository' : 'GitHub 仓库';
  return `<div class="ghcat-foot"><a href="${escapeHtml(BRAND.repoUrl)}" target="_self" aria-label="${label}">
    ${githubCatSvg(12)}
  </a></div>`;
}

/** H5 用：末尾页脚的 CSS（12px 微点缀，凑近才看清的彩蛋）。 */
export const GHCAT_CSS = `
  .ghcat-foot{display:flex;justify-content:center;padding:16px 0 20px;border-top:1px solid #e5e5e5;}
  .ghcat-foot a{display:inline-block;line-height:0;image-rendering:pixelated;}
`;

/** 邮件用：末尾页脚（仅静态像素猫，内联样式），点击跳仓库。16px = 1:1 像素网格，12px 会被缩放糊掉。 */
export function githubCatFooterEmail(muted: string): string {
  return `<tr><td align="center" style="padding:14px 20px 8px;border-top:1px solid ${muted};">
    <a href="${escapeHtml(BRAND.repoUrl)}" target="_self" aria-label="GitHub 仓库" style="display:inline-block;line-height:0;">
      ${githubCatSvg(16)}
    </a>
  </td></tr>`;
}
