import { BRAND } from '../brand.js';
import { escapeHtml } from '../http/html.js';
import { pixelIcon } from './pixel-icons.js';
import { shareMetaTags, type ShareMeta } from './share-meta.js';

/**
 * 入口落地页（/api/join、/api/subscribe）的像素风格渲染。
 *
 * 和 H5 面板同一套视觉语言（浅色底 + 硬边框 + 像素图标），但动效收敛：
 * 只保留卡片淡入、小人上浮、箭头 hover——没有呼吸按钮。
 * 原因：入口页是转化漏斗，呼吸像催促；淡入和上浮是欢迎，性质不同。
 *
 * 内容元素全部保留（二维码、步骤、名额状态、表单），只换壳。
 */

const CSS = `
  :root{color-scheme:light;--page:#FAFAF9;--card:#fff;--ink:#1a1c2c;--muted:#6b6b78;--blue:#2563eb;}
  *{box-sizing:border-box;}
  body{margin:0;background:#e4e4e2;font-family:-apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei",sans-serif;color:var(--ink);line-height:1.7;}
  .wrap{max-width:420px;margin:0 auto;background:var(--page);border-left:3px solid var(--ink);border-right:3px solid var(--ink);min-height:100vh;padding-bottom:30px;}
  .hero{padding:28px 20px 20px;text-align:center;}
  .hero .logo{font-size:32px;font-weight:800;letter-spacing:3px;display:inline-block;border-bottom:4px solid var(--ink);padding-bottom:4px;}
  .hero .buddy{margin:14px auto 10px;width:64px;height:64px;border:2px solid var(--ink);box-shadow:4px 4px 0 var(--ink);background:#fff;display:flex;align-items:center;justify-content:center;image-rendering:pixelated;animation:floatIn .6s cubic-bezier(.34,1.56,.64,1) both;}
  .hero h1{font-size:18px;margin:6px 0 8px;}
  .hero p{font-size:13px;color:var(--muted);margin:0;}
  @keyframes floatIn{from{opacity:0;transform:translateY(12px) scale(.9)}to{opacity:1;transform:translateY(0) scale(1)}}
  .lead{margin:0 16px 16px;padding:12px;background:#fff;border:2px solid var(--ink);font-size:13px;}
  .banner{margin:0 16px 14px;padding:10px 12px;background:#FEE2E2;border:2px solid var(--ink);font-size:12px;}
  .owner-verify{margin:0 16px 14px;padding:12px;background:#fff;border:2px solid var(--ink);box-shadow:3px 3px 0 var(--ink);font-size:12px;}
  .owner-verify-title{font-size:13px;font-weight:700;margin-bottom:4px;}
  .owner-verify-note{color:var(--muted);line-height:1.55;margin-bottom:8px;}
  .owner-verify .go{display:inline-block;padding:6px 10px;background:#fff;color:var(--ink);font-size:12px;font-weight:600;text-decoration:none;border:2px solid var(--ink);box-shadow:2px 2px 0 var(--ink);}
  .cards{padding:0 16px;}
  .entry{background:var(--card);border:2px solid var(--ink);box-shadow:4px 4px 0 var(--ink);padding:16px;margin-bottom:14px;display:flex;gap:12px;align-items:flex-start;animation:cardIn .4s cubic-bezier(.22,1,.36,1) both;}
  .entry:nth-child(1){animation-delay:.05s;}
  .entry:nth-child(2){animation-delay:.15s;}
  @keyframes cardIn{from{opacity:0;transform:translateY(10px)}to{opacity:1;transform:translateY(0)}}
  .entry.recommend{background:#EEF2FF;}
  .entry .ico{flex:none;width:44px;height:44px;border:2px solid var(--ink);display:flex;align-items:center;justify-content:center;image-rendering:pixelated;}
  .entry h2{font-size:15px;margin:0 0 8px;}
  .entry ul{margin:0 0 4px;padding-left:16px;font-size:12px;color:var(--muted);}
  .entry ul li{margin-bottom:3px;}
  .entry .meta{font-size:12px;color:var(--muted);}
  .entry .meta div{margin-bottom:3px;}
  .entry .note{font-size:11px;color:var(--muted);margin-top:10px;}
  .entry .go{display:inline-block;margin-top:12px;padding:8px 14px;background:var(--ink);color:#fff;font-size:12px;text-decoration:none;border:2px solid var(--ink);}
  .entry .go .arrow{display:inline-block;transition:transform .2s ease;}
  .entry:hover .go .arrow{transform:translateX(4px);}
  .qr-grid{display:flex;gap:10px;margin-top:12px;}
  .qr{text-align:center;}
  .qr img{width:120px;height:120px;border:2px solid var(--ink);}
  .qr-caption{font-size:11px;color:var(--muted);margin-top:4px;}
  .form-card{margin:0 16px;background:var(--card);border:2px solid var(--ink);box-shadow:4px 4px 0 var(--ink);padding:18px;animation:cardIn .4s cubic-bezier(.22,1,.36,1) both;}
  .form-card label{display:block;font-size:13px;font-weight:600;margin-bottom:6px;}
  .form-card input{width:100%;padding:11px;border:2px solid var(--ink);font-size:14px;background:#fff;font-family:inherit;box-sizing:border-box;}
  .form-card button{width:100%;margin-top:14px;padding:12px;background:var(--ink);color:#fff;border:2px solid var(--ink);font-size:14px;font-weight:600;font-family:inherit;cursor:pointer;}
  .form-card button:focus{outline:3px solid var(--blue);outline-offset:2px;}
  .form-card .hint{font-size:11px;color:var(--muted);margin-top:12px;line-height:1.6;}
  .form-card .hint a{color:var(--blue);}
  .form-card .form-title{font-size:15px;font-weight:700;margin-bottom:10px;}
  .form-card .err{margin:0 0 10px;padding:8px 10px;background:#FEE2E2;border:2px solid var(--ink);font-size:12px;}
  .form-card .ok{margin:0 0 10px;padding:8px 10px;background:#EEF2FF;border:2px solid var(--ink);font-size:12px;}
  .form-card button.ghost{background:#fff;color:var(--ink);margin-top:8px;}
  .form-card button:disabled{opacity:.55;cursor:default;}
  .form-card .code-input{letter-spacing:6px;text-align:center;font-size:22px;font-weight:700;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;}
  .foot{text-align:center;font-size:11px;color:var(--muted);margin:18px 16px 0;}
`;

function document(
  title: string,
  body: string,
  css: string = CSS,
  share?: ShareMeta,
): string {
  // 微信朋友圈的封面抓取更认正文首图：有分享图时把像素小人换成真实图片
  // （自然 512×512，这里只缩显示尺寸），不用 display:none 藏——藏起来的图会被忽略。
  const buddy = share?.image
    ? `<img class="buddy" src="${escapeHtml(share.image)}" alt="${escapeHtml(BRAND.name)}">`
    : `<div class="buddy">${pixelIcon('person', 48)}</div>`;
  return `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>${escapeHtml(title)}</title>
    ${shareMetaTags(share)}<style>${css}</style></head>
    <body><div class="wrap">
      <div class="hero">
        <div class="logo">${BRAND.name.toUpperCase()}</div>
        ${buddy}
        <h1>${escapeHtml(title)}</h1>
      </div>
      ${body}
      <div class="foot">${BRAND.name} · 非 GitHub 官方产品</div>
    </div></body></html>`;
}

export interface LandingEntry {
  title: string;
  icon: 'wecom' | 'email';
  items: string[];
  note?: string;
  button?: { label: string; href: string };
  recommended?: boolean;
  qrCodes?: Array<{ url: string; caption: string }>;
}

/** 落地页（企微 / 邮箱两入口）。 */
export function renderLandingPage(options: {
  title: string;
  lead: string;
  banner?: string;
  entries: LandingEntry[];
  /** 分享卡片元信息；不传则不输出 OG 标签（单测/本地）。 */
  share?: ShareMeta;
  /** 有效私人面板链接的主人验证入口；只有链接跳转过来的 Join 页才传。 */
  verifyHref?: string;
}): string {
  const cards = options.entries
    .map((e) => {
      const qr = e.qrCodes?.length
        ? `<div class="qr-grid">${e.qrCodes
            .map(
              (q) => `<div class="qr"><img src="${escapeHtml(q.url)}" alt="${escapeHtml(q.caption)}二维码"><div class="qr-caption">${escapeHtml(q.caption)}</div></div>`,
            )
            .join('')}</div>`
        : '';
      const btn = e.button
        ? `<a class="go" href="${escapeHtml(e.button.href)}">${escapeHtml(e.button.label)} <span class="arrow">→</span></a>`
        : '';
      return `<div class="entry${e.recommended ? ' recommend' : ''}">
        <div class="ico">${pixelIcon(e.icon, 32)}</div>
        <div>
          <h2>${e.recommended ? '<span style="font-size:10px;background:#eef2ff;border:1px solid var(--ink);padding:1px 4px;margin-right:6px;">推荐</span>' : ''}${escapeHtml(e.title)}</h2>
          ${e.items.length ? `<ul>${e.items.map((i) => `<li>${i}</li>`).join('')}</ul>` : ''}
          ${qr}
          ${e.note ? `<div class="note">${escapeHtml(e.note)}</div>` : ''}
          ${btn}
        </div>
      </div>`;
    })
    .join('');
  const ownerVerify = options.verifyHref
    ? `<div class="owner-verify">
        <div class="owner-verify-title">这是私人面板链接</div>
        <div class="owner-verify-note">如果你是这个链接的主人，换设备后点下面验证这台设备。只是来订阅简报的话，直接用下面的加入方式，不需要验证。</div>
        <a class="go" href="${escapeHtml(options.verifyHref)}">我是链接主人，验证这台设备 <span class="arrow">→</span></a>
      </div>`
    : '';
  const body = `<p class="lead">${escapeHtml(options.lead)}</p>
    ${options.banner ? `<div class="banner">${escapeHtml(options.banner)}</div>` : ''}
    ${ownerVerify}
    <div class="cards">${cards}</div>`;
  return document(options.title, body, CSS, options.share);
}

/**
 * 面板设备验证页（/api/join?t=…）。
 *
 * 和加入页共用一个 URL：有有效 token 时显示验证码表单，没有 token 时
 * 同一个 handler 渲染普通加入页。验证码只发到本人企微，页面上不显示码。
 */
export function renderVerifyPage(options: {
  token: string;
  /** 是否已经发过一条验证码（决定按钮文案是「发送」还是「重新发送」）。 */
  sent: boolean;
  error?: string;
  /** 重发冷却剩余秒数；>0 时按钮禁用。 */
  cooldownSec?: number;
}): string {
  const action = `/api/join?t=${encodeURIComponent(options.token)}`;
  const cooldown = options.cooldownSec ?? 0;
  const status = options.error
    ? `<div class="err">${escapeHtml(options.error)}</div>`
    : options.sent
      ? '<div class="ok">验证码已发到你的企业微信，3 分钟内有效。</div>'
      : '<div class="hint">还没发送验证码，点下面的按钮获取。</div>';
  const body = `<div class="form-card">
    <div class="form-title">输入验证码</div>
    ${status}
    <form method="post" action="${escapeHtml(action)}">
      <input type="hidden" name="action" value="verify">
      <label for="code">6 位验证码</label>
      <input class="code-input" id="code" name="code" type="text" inputmode="numeric"
        pattern="[0-9]{6}" maxlength="6" autocomplete="one-time-code" required autofocus>
      <button type="submit">进入面板</button>
    </form>
    <form method="post" action="${escapeHtml(action)}">
      <input type="hidden" name="action" value="resend">
      <button class="ghost" type="submit"${cooldown > 0 ? ' disabled' : ''}>${
        cooldown > 0
          ? `${Math.ceil(cooldown)} 秒后可重发`
          : options.sent
            ? '重新发送验证码'
            : '发送验证码'
      }</button>
    </form>
    <div class="hint">验证码只发给你本人，别转发。没收到就看企业微信里「${BRAND.name}」的会话。</div>
    <div class="hint">不是链接主人？<a href="/api/join">去公开加入页订阅 Pulse →</a></div>
  </div>`;
  // 表单页无动效——专注输入。
  const formCss = CSS.replace(/animation:[^;]+;/g, '').replace(/@keyframes[^}]+}/g, '');
  return document('输入验证码', body, formCss);
}

/** 邮箱订阅表单页（无动效，专注输入）。 */
export function renderSubscribeForm(options: {
  lead: string;
  email?: string;
  hint: string;
}): string {
  const body = `<form method="post" action="/api/subscribe">
    <div class="form-card">
      <label for="email">邮箱地址</label>
      <input id="email" name="email" type="email" required autocomplete="email" value="${escapeHtml(options.email ?? '')}">
      <button type="submit">发送确认邮件 →</button>
      <div class="hint">${escapeHtml(options.hint)}</div>
    </div>
  </form>
  <p class="lead" style="margin-top:16px">${escapeHtml(options.lead)}</p>`;
  // 表单页无动效——专注输入。只取落地页 CSS 里表单相关部分，不带 keyframes。
  const formCss = CSS
    .replace(/animation:[^;]+;/g, '')
    .replace(/@keyframes[^}]+}/g, '');
  return document('用邮箱订阅', body, formCss);
}
