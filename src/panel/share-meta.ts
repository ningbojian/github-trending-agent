import { BRAND } from '../brand.js';
import { escapeHtml } from '../http/html.js';

/**
 * 分享卡片元信息：微信/浏览器抓的是 title + description + 首图。
 * url/image 必须是绝对地址——微信不会替你补域名。
 */
export interface ShareMeta {
  title: string;
  description: string;
  /** 页面规范地址；缺省时不输出 og:url。 */
  url?: string;
  /** 绝对地址，且自然尺寸 ≥300×300，微信才肯当封面。 */
  image?: string;
}

/**
 * Open Graph / Twitter 卡片标签。
 *
 * 微信内置浏览器不保证读 og（朋友圈尤甚），所以需要封面的页面还要在正文里
 * 放一张真实 <img> 兜底；这些标签服务的是浏览器、其它 IM 和抓取后台。
 */
export function shareMetaTags(share?: ShareMeta): string {
  if (!share) return '';
  const lines = [
    `<meta name="description" content="${escapeHtml(share.description)}">`,
    '<meta property="og:type" content="website">',
    `<meta property="og:site_name" content="${escapeHtml(BRAND.name)}">`,
    `<meta property="og:title" content="${escapeHtml(share.title)}">`,
    `<meta property="og:description" content="${escapeHtml(share.description)}">`,
  ];
  if (share.url) {
    lines.push(`<meta property="og:url" content="${escapeHtml(share.url)}">`);
    lines.push(`<link rel="canonical" href="${escapeHtml(share.url)}">`);
  }
  if (share.image) {
    lines.push(`<meta property="og:image" content="${escapeHtml(share.image)}">`);
    lines.push('<meta name="twitter:card" content="summary">');
    lines.push(`<meta name="twitter:title" content="${escapeHtml(share.title)}">`);
    lines.push(`<meta name="twitter:description" content="${escapeHtml(share.description)}">`);
    lines.push(`<meta name="twitter:image" content="${escapeHtml(share.image)}">`);
  }
  return lines.join('\n    ');
}
