import { emailConfigured } from '../src/email/send.js';
import { escapeHtml, sendHtml, type HtmlResponse } from '../src/http/html.js';
import { renderAppPage, renderMessagePage } from '../src/ui/page.js';
import { isWeComAccepting } from '../src/wecom/capacity.js';
import { getJoinQrUrl } from '../src/wecom/join-qr.js';

/**
 * 触达入口落地页（GET /api/join）。
 * 顺序原则：先企微（成员 + 微信插件），邮箱入口始终可见；名额已满时邮箱升为推荐。
 *
 * 视觉：统一走 src/ui/page.ts 的页壳与 .p-* 原语，不再写内联样式；
 * 两张卡都是扁平 .p-card，避免「白卡套白卡」。
 */

/**
 * 加入企业二维码不落静态文件：企微的加入码只有 7 天有效，
 * 由 getJoinQrUrl 按天刷新；取不到时页面自动降级为文字说明。
 * 微信插件码没有稳定的公开接口，默认不显示，配置了 env 才展示。
 */

export interface JoinRequest {
  method?: string;
}

export interface JoinPageOptions {
  accepting: boolean;
  emailReady: boolean;
  joinQrUrl?: string;
  pluginQrUrl?: string;
  appName: string;
}

function button(label: string, href: string | null): string {
  if (href === null) {
    return `<span class="p-btn off">${escapeHtml(label)}</span>`;
  }
  return `<a class="p-btn" href="${escapeHtml(href)}">${escapeHtml(label)}</a>`;
}

function badge(text: string): string {
  return `<span class="p-badge accent">${escapeHtml(text)}</span>`;
}

function card(
  title: string,
  body: string,
  options: { recommended?: boolean } = {},
): string {
  return `<section class="p-card${options.recommended ? ' recommended' : ''}">
    <div class="p-card-head">
      <h2 class="p-section-title">${escapeHtml(title)}</h2>
      ${options.recommended ? badge('推荐') : ''}
    </div>
    ${body}
  </section>`;
}

function wecomCard(options: JoinPageOptions): string {
  const steps = [
    options.joinQrUrl
      ? '扫码加入企业（是否审核取决于管理员设置）。'
      : '向管理员索要企业邀请链接，加入后继续下一步。',
    '在微信里按提示启用「企业微信插件」。',
    `在插件会话里给「${escapeHtml(options.appName)}」发一句「你好」，立即收到欢迎语和今日简报。`,
  ]
    .map(
      (step, index) =>
        `<li class="p-step"><span class="p-step-num">${index + 1}</span><span>${step}</span></li>`,
    )
    .join('');

  // 两张二维码并排时长得一样，必须配图注，否则用户不知道先扫哪张。
  const qrTile = (url: string, caption: string): string =>
    `<div class="p-qr">
      <img src="${escapeHtml(url)}" alt="${escapeHtml(caption)}二维码">
      <div class="p-qr-caption">${escapeHtml(caption)}</div>
    </div>`;

  const qr = [
    options.joinQrUrl ? qrTile(options.joinQrUrl, '加入企业') : '',
    options.pluginQrUrl ? qrTile(options.pluginQrUrl, '微信插件') : '',
  ].join('');

  return card(
    '在微信里每天收简报、随时提问',
    `<ul class="p-steps">${steps}</ul>
    ${qr ? `<div class="p-qr-grid">${qr}</div>` : ''}
    <div class="p-meta">
      <div>· 每天自动收到 Pulse 简报</div>
      <div>· 直接在微信里提问、收藏仓库并同步到 GitHub</div>
      <div>· 随时发「推送时间」调整收简报的时间</div>
      <div>· 全程在微信内完成，无需下载企业微信</div>
    </div>
    <div class="p-note">
      提示：把插件会话「置顶」，每天像看好友消息一样收简报。
      如果加入时提示名额已满或无法加入，可直接用邮箱订阅。
    </div>`,
    { recommended: options.accepting },
  );
}

function emailCard(options: JoinPageOptions): string {
  const body = options.emailReady
    ? `<div class="p-meta">
        <div>· 不用加入企业，任何邮箱都行</div>
        <div>· 每天一封，固定时间送达</div>
        <div>· 方便转发给同事</div>
      </div>
      <div class="p-actions">${button('用邮箱订阅', '/api/subscribe')}</div>`
    : '<p class="p-meta">邮箱订阅即将开放，敬请期待。</p>';
  return card('只想收邮件？', body, {
    recommended: options.emailReady && !options.accepting,
  });
}

/** 渲染落地页（纯函数，供测试）。 */
export function renderJoinPage(options: JoinPageOptions): string {
  const wecom = wecomCard(options);
  const email = emailCard(options);
  const cards = options.accepting ? `${wecom}${email}` : `${email}${wecom}`;
  const status = options.accepting
    ? ''
    : '<div class="p-banner warn">企微名额已满，暂不开放；邮箱订阅照常。</div>';

  const body = `<p class="p-lead">每天一份 Pulse 简报（中文 GitHub 热榜 + 为你精选），两个入口任选其一。</p>
  ${status}
  ${cards}`;

  return renderAppPage({ title: '订阅 Pulse 简报', body });
}

export default async function handler(
  req: JoinRequest,
  res: HtmlResponse,
): Promise<void> {
  const method = req.method ?? 'GET';
  if (method !== 'GET') {
    sendHtml(
      res,
      405,
      renderMessagePage({
        title: '请求方式不支持',
        message: '本页面仅支持 GET 请求。',
        tone: 'err',
      }),
    );
    return;
  }

  const accepting = await isWeComAccepting();
  const envJoinQr = process.env.WECOM_JOIN_QR_URL?.trim();
  const joinQrUrl =
    envJoinQr ||
    (await getJoinQrUrl(new Date(), process.env.WECOM_CONTACTS_SECRET?.trim())) ||
    undefined;
  const html = renderJoinPage({
    accepting,
    emailReady: emailConfigured(),
    joinQrUrl,
    // 插件码短链已失效且没有稳定接口：默认隐藏，有有效地址时再通过 env 打开。
    pluginQrUrl: process.env.WECOM_PLUGIN_QR_URL?.trim() || undefined,
    appName: process.env.WECOM_APP_NAME?.trim() || 'Pulse',
  });
  // 公开页面，内容变化慢：让 Vercel CDN 缓存 60 秒，减少函数调用与 Neon 唤醒。
  res.setHeader('cache-control', 'public, s-maxage=60, stale-while-revalidate=300');
  sendHtml(res, 200, html);
}
