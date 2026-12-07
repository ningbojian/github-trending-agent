import { emailConfigured } from '../src/email/send.js';
import { productionBaseUrl } from '../src/http/base-url.js';
import { escapeHtml, sendHtml, type HtmlResponse } from '../src/http/html.js';
import { renderAppPage, renderMessagePage } from '../src/ui/page.js';
import { renderLandingPage, type LandingEntry } from '../src/panel/landing-view.js';
import type { ShareMeta } from '../src/panel/share-meta.js';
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
  headers?: Record<string, string | string[] | undefined>;
}

export interface JoinPageOptions {
  accepting: boolean;
  emailReady: boolean;
  joinQrUrl?: string;
  pluginQrUrl?: string;
  appName: string;
  /** 站点根地址（无尾斜杠）；用于分享卡片的绝对 URL 与图片。 */
  shareBaseUrl?: string;
}

function headerValue(
  headers: Record<string, string | string[] | undefined> | undefined,
  name: string,
): string {
  const value = headers?.[name];
  return Array.isArray(value) ? (value[0] ?? '') : (value ?? '');
}

/**
 * 分享卡片需要绝对地址。env 是惰性校验的，单测/本地缺变量时访问会抛错，
 * 所以先兜住，再退到请求头；都取不到就只输出标题和描述（宁缺勿错）。
 */
function shareBaseUrl(req: JoinRequest): string | undefined {
  try {
    const configured = productionBaseUrl();
    if (configured) return configured.replace(/\/+$/, '');
  } catch {
    // 没有完整环境变量：继续看请求头。
  }
  const host =
    headerValue(req.headers, 'x-forwarded-host') || headerValue(req.headers, 'host');
  if (!host) return undefined;
  const proto =
    headerValue(req.headers, 'x-forwarded-proto').toLowerCase() === 'http' ? 'http' : 'https';
  return `${proto}://${host}`.replace(/\/+$/, '');
}

function wecomEntry(options: JoinPageOptions): LandingEntry {
  const items = [
    options.joinQrUrl
      ? '扫码加入企业，在微信里启用「企业微信插件」。'
      : '向管理员索要企业邀请链接，加入后启用「企业微信插件」。',
    `给「${escapeHtml(options.appName)}」发一句「你好」，立即收到今日简报。`,
  ];
  const meta = [
    '每天自动收到简报，直接在微信里提问、收藏并同步 GitHub。',
    '随时发「推送时间」调整收简报时间。',
    '全程在微信内完成，无需下载企业微信。',
    '置顶插件会话，像收好友消息一样收简报。',
  ];
  const qrCodes = [
    options.joinQrUrl ? { url: options.joinQrUrl, caption: '加入企业' } : null,
    options.pluginQrUrl ? { url: options.pluginQrUrl, caption: '微信插件' } : null,
  ].filter((x): x is { url: string; caption: string } => x !== null);
  return {
    title: '在微信里每天收简报、随时提问',
    icon: 'wecom',
    items: [...items, ...meta],
    recommended: options.accepting,
    qrCodes,
  };
}

function emailEntry(options: JoinPageOptions): LandingEntry {
  return {
    title: '只想收邮件？',
    icon: 'email',
    items: options.emailReady
      ? ['不用加入企业，任何邮箱都行', '每天一封，固定时间送达', '方便转发给同事']
      : ['邮箱订阅即将开放，敬请期待。'],
    button: options.emailReady ? { label: '用邮箱订阅', href: '/api/subscribe' } : undefined,
    recommended: options.emailReady && !options.accepting,
  };
}

/** 渲染落地页（纯函数，供测试）。 */
export function renderJoinPage(options: JoinPageOptions): string {
  const wecom = wecomEntry(options);
  const email = emailEntry(options);
  const base = options.shareBaseUrl?.replace(/\/+$/, '');
  // 分享卡片单独写一套：导航栏标题可以短，朋友圈/会话里的卡片得说清
  // 「这是什么、点开能得到什么」。图片用公开的 512 图标（微信要求 ≥300×300）。
  const share: ShareMeta = {
    title: 'Pulse · 每天一份中文 GitHub 热榜简报',
    description:
      '每天从 GitHub 热榜里挑几条值得看的项目，用中文写简介和「适合谁」。微信里直接收，也可以邮箱订阅。',
    url: base ? `${base}/api/join` : undefined,
    image: base ? `${base}/docs/assets/icon-512.png` : undefined,
  };
  return renderLandingPage({
    title: '订阅 Pulse 简报',
    lead: '每天一份 Pulse 简报（中文 GitHub 热榜 + 为你精选），两个入口任选其一。',
    banner: options.accepting ? undefined : '企微名额已满，暂不开放；邮箱订阅照常。',
    entries: options.accepting ? [wecom, email] : [email, wecom],
    share,
  });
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
    shareBaseUrl: shareBaseUrl(req),
  });
  // 公开页面，内容变化慢：让 Vercel CDN 缓存 60 秒，减少函数调用与 Neon 唤醒。
  res.setHeader('cache-control', 'public, s-maxage=60, stale-while-revalidate=300');
  sendHtml(res, 200, html);
}
