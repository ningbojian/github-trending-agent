import { BRAND, BRAND_FAVICON, BRAND_ICON_SVG } from '../brand.js';
import { escapeHtml } from '../http/html.js';
/**
 * 公开附属页（邮箱设置、确认/退订回执、OAuth 回执、metrics/trace 看板）的
 * 像素皮页壳。
 *
 * 这些页面原先走深色玻璃页壳。为了让用户从邮件或 GitHub 回来时
 * 不会掉进另一套视觉，统一换成和 H5 面板/落地页同一族的浅色纸感：
 * 米白底、墨线硬边框、偏移阴影、方形按钮。
 *
 * 类名沿用原来的 `.p-*`（p-card / p-banner / p-table 等），改动只在样式层，
 * 端点的表单字段、selected/checked 回显与转义逻辑一律不动。
 */
const PIXEL_PAGE_STYLES = `
  :root{color-scheme:light;--page:#FAFAF9;--ink:#1a1c2c;--muted:#6b6b78;--red:#c0392b;--blue:#2563eb;--green:#3f7d3f;}
  *{box-sizing:border-box;}
  body{margin:0;background:#e4e4e2;color:var(--ink);line-height:1.7;-webkit-text-size-adjust:100%;
    font-family:-apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei",sans-serif;}
  .px-wrap{max-width:720px;margin:0 auto;background:var(--page);border-left:3px solid var(--ink);
    border-right:3px solid var(--ink);min-height:100vh;padding-bottom:26px;}
  .px-wrap.wide{max-width:900px;}
  .px-head{padding:15px 16px 12px;background:#f4f1ea;border-bottom:3px solid var(--ink);}
  .px-head-row{display:flex;align-items:center;gap:9px;}
  .px-mark{flex:none;width:28px;height:28px;border:2px solid var(--ink);background:#fff;
    display:flex;align-items:center;justify-content:center;overflow:hidden;}
  .px-mark svg{display:block;width:100%;height:100%;}
  .px-brand{display:inline-block;font-size:18px;font-weight:800;letter-spacing:2px;
    border-bottom:3px solid var(--ink);padding-bottom:1px;}
  .px-title{font-size:17px;font-weight:700;margin-top:9px;line-height:1.35;}
  .px-sub{font-size:12px;color:var(--muted);margin-top:2px;}
  .px-main{padding:14px;}
  .px-foot{text-align:center;font-size:11px;color:var(--muted);margin:20px 12px 0;}

  /* 卡片与提示条 */
  .p-card{background:#fff;border:2px solid var(--ink);box-shadow:4px 4px 0 var(--ink);
    padding:14px;margin:0 0 14px;}
  .p-card:last-child{margin-bottom:0;}
  .p-banner{padding:9px 11px;border:2px solid var(--ink);font-size:13px;line-height:1.6;
    margin:0 0 12px;background:#fff;}
  .p-banner.ok{background:#e7f3e4;color:#2f5d2f;}
  .p-banner.err{background:#fbeaea;color:var(--red);}
  .p-banner.warn{background:#fdf3d0;color:#7a4a16;}
  .p-banner.info{background:#eef2ff;color:#1d4ed8;}
  .p-meta{font-size:12px;color:var(--muted);}
  .p-hint{display:block;font-size:11px;color:var(--muted);margin-top:6px;line-height:1.6;}
  .p-section-title{font-size:14px;font-weight:700;margin:16px 0 8px;}
  .p-break{word-break:break-all;}
  .p-empty{padding:16px 12px;text-align:center;color:var(--muted);font-size:13px;
    border:2px dashed var(--muted);background:#fff;}

  /* 键值行 */
  .p-kv{margin:0 0 10px;}
  .p-kv div{display:flex;justify-content:space-between;gap:12px;padding:8px 0;
    border-bottom:1px dashed #ddd;font-size:14px;}
  .p-kv div:last-child{border-bottom:0;}
  .p-kv dt{color:var(--muted);}
  .p-kv dd{margin:0;font-weight:600;text-align:right;word-break:break-all;}

  /* 表单 */
  .p-field{display:block;margin:0 0 12px;}
  .p-field:last-child{margin-bottom:0;}
  .p-label{display:block;font-size:13px;font-weight:600;margin:0 0 6px;}
  .p-input,.p-select{width:100%;padding:10px 11px;font-size:16px;min-height:44px;
    border:2px solid var(--ink);background:#fff;color:var(--ink);font-family:inherit;
    border-radius:0;-webkit-appearance:none;outline:none;}
  .p-input::placeholder{color:var(--muted);}
  .p-input:focus,.p-select:focus{outline:3px solid var(--blue);outline-offset:1px;}
  .p-checks{display:flex;flex-wrap:wrap;gap:2px 14px;}
  .p-check{display:inline-flex;align-items:center;gap:6px;font-size:14px;min-height:40px;}
  .p-check input{width:18px;height:18px;accent-color:var(--ink);}
  .p-actions{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin-top:12px;}
  .p-actions form{margin:0;}

  /* 按钮：墨底主按钮 / 白底次按钮，按下位移 2px */
  .p-btn{display:inline-flex;align-items:center;justify-content:center;gap:6px;
    min-height:44px;padding:9px 14px;background:var(--ink);color:#fff;
    border:2px solid var(--ink);box-shadow:3px 3px 0 var(--ink);
    font:600 14px/1.4 inherit;text-decoration:none;cursor:pointer;
    -webkit-appearance:none;font-family:inherit;-webkit-tap-highlight-color:transparent;}
  .p-btn:active{transform:translate(2px,2px);box-shadow:1px 1px 0 var(--ink);}
  .p-btn.ghost{background:#fff;color:var(--ink);}
  .p-btn.block{width:100%;}
  .p-btn:disabled{opacity:.55;cursor:default;}
  .p-btn:focus-visible{outline:3px solid var(--blue);outline-offset:2px;}

  /* 数字瓦片：metrics 顶部 */
  .p-stat-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(130px,1fr));
    gap:8px;margin:0 0 14px;}
  .p-stat{background:#fff;border:2px solid var(--ink);box-shadow:2px 2px 0 var(--ink);
    padding:10px 8px;text-align:center;}
  .p-stat strong{display:block;font-size:20px;line-height:1.2;font-variant-numeric:tabular-nums;}
  .p-stat span{display:block;font-size:11px;color:var(--muted);margin-top:3px;}

  /* 数据表：只在卡片内部横向滚动 */
  .p-table-wrap{max-width:100%;overflow-x:auto;-webkit-overflow-scrolling:touch;
    margin:0 0 14px;background:#fff;border:2px solid var(--ink);box-shadow:3px 3px 0 var(--ink);}
  .p-table{width:100%;border-collapse:collapse;font-size:12px;}
  .p-table th{text-align:left;padding:6px 9px;background:#f4f1ea;color:var(--muted);
    font-weight:600;border-bottom:2px solid var(--ink);white-space:nowrap;}
  .p-table td{padding:5px 9px;white-space:nowrap;border-top:1px dashed #ddd;}
  .p-table tr:first-child td{border-top:0;}
  .p-table td.wrap{white-space:normal;word-break:break-all;color:var(--muted);min-width:160px;}
  .p-table td.num{text-align:right;color:var(--muted);font-variant-numeric:tabular-nums;}
  .p-table td.muted{color:var(--muted);}

  /* trace 折叠记录 */
  .p-disclosure{border:2px solid var(--ink);background:#fff;box-shadow:2px 2px 0 var(--ink);
    padding:0 10px;margin:0 0 8px;}
  .p-disclosure summary{cursor:pointer;font-size:12px;line-height:1.7;min-height:44px;padding:8px 0;}
  .p-disclosure[open]{padding-bottom:10px;}
  .p-status.ok{color:var(--green);font-weight:700;}
  .p-status.err{color:var(--red);font-weight:700;}

  /* 行内代码 */
  code{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;
    font-size:12px;background:#f4f1ea;border:1px solid #ddd;padding:0 3px;}
  @media (prefers-reduced-motion:reduce){.p-btn{transition:none;}}
`;
export interface PixelAppPageOptions {
  title: string;
  body: string;
  subtitle?: string;
  /** 页面专属的额外 CSS（可信静态字符串）。 */
  extraStyles?: string;
  /** 内部看板用更宽的版心。 */
  wide?: boolean;
}
/** 像素皮页面壳：公开表单、回执与内部看板共用。 */
export function renderAppPage(options: PixelAppPageOptions): string {
  return `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="theme-color" content="#FAFAF9">
<title>${escapeHtml(options.title)}</title>
<link rel="icon" href="${BRAND_FAVICON}">
<style>${PIXEL_PAGE_STYLES}${options.extraStyles ?? ''}</style></head>
<body><div class="px-wrap${options.wide ? ' wide' : ''}">
  <header class="px-head">
    <div class="px-head-row">
      <div class="px-mark">${BRAND_ICON_SVG}</div>
      <div class="px-brand">${BRAND.name.toUpperCase()}</div>
    </div>
    <div class="px-title">${escapeHtml(options.title)}</div>
    ${options.subtitle ? `<div class="px-sub">${escapeHtml(options.subtitle)}</div>` : ''}
  </header>
  <main class="px-main">${options.body}</main>
  <div class="px-foot">${BRAND.name} · 非 GitHub 官方产品</div>
</div></body></html>`;
}
export type MessageTone = 'ok' | 'err' | 'warn' | 'info';
export interface PixelMessagePageOptions {
  title: string;
  /** 纯文本，自动转义。 */
  message: string;
  tone?: MessageTone;
  /** 已由调用方转义的补充 HTML。 */
  extraHtml?: string;
  subtitle?: string;
}
/** 结果页/回执页：邮箱确认、退订、OAuth 等只有一句话的页面。 */
export function renderMessagePage(options: PixelMessagePageOptions): string {
  const tone: MessageTone = options.tone ?? 'info';
  const body = `<section class="p-card">
    <div class="p-banner ${tone}" role="status">${escapeHtml(options.message)}</div>
    ${options.extraHtml ?? ''}
  </section>`;
  return renderAppPage({
    title: options.title,
    body,
    subtitle: options.subtitle,
  });
}
