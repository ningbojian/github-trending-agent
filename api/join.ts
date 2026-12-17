import { emailConfigured } from '../src/email/send.js';
import { readBodyFields } from '../src/http/body.js';
import { productionBaseUrl } from '../src/http/base-url.js';
import { escapeHtml, sendHtml, type HtmlResponse } from '../src/http/html.js';
import { renderMessagePage } from '../src/panel/pixel-page.js';
import { BRAND_AVATAR_PNG_BASE64, brandAvatarUrl } from '../src/panel/brand-avatar.js';
import {
  renderLandingPage,
  renderVerifyPage,
  type LandingEntry,
} from '../src/panel/landing-view.js';
import type { ShareMeta } from '../src/panel/share-meta.js';
import {
  approvalMessage,
  approvalThrottleRemaining,
  beginApproval,
  cancelApproval,
  markApprovalSent,
  readApprovalState,
  verifyApprovalCode,
} from '../src/panel/approval.js';
import {
  addPanelBinding,
  describeDevice,
  generateSid,
  hashPanelSecret,
  PANEL_DEVICE_TTL_MS,
  PANEL_PENDING_COOKIE,
  PANEL_PENDING_COOKIE_MAX_AGE,
  panelPendingCookie,
  panelSessionCookie,
  panelTokenHash,
  readCookie,
  rememberPanelDevice,
  validSid,
} from '../src/panel/session.js';
import { verifyPanelToken } from '../src/panel/token.js';
import { getPanelVersion } from '../src/panel/version.js';
import { isWeComAccepting } from '../src/wecom/capacity.js';
import { getJoinQrUrl } from '../src/wecom/join-qr.js';

/**
 * 触达入口落地页（GET /api/join）。
 * 顺序原则：先企微（成员 + 微信插件），邮箱入口始终可见；名额已满时邮箱升为推荐。
 *
 * 同一个 URL 也是面板新设备的入口：
 * - 带有效 `?t=` 且没有 `verify=1`：渲染公开加入页，并额外显示「我是链接主人，
 *   验证这台设备」入口（好友误点分享链接时看到的是加入页，不会触发验证码）；
 * - 带有效 `?t=` 且 `verify=1`：渲染验证码页（GET 只展示，POST 手动发送/校验）；
 * - 没有 token / token 失效：渲染普通加入内容。
 *
 * 视觉：统一走 src/panel/pixel-page.ts 的像素页壳与 .p-* 原语，不再写内联样式；
 * 两张卡都是扁平 .p-card，避免「白卡套白卡」。
 */

/**
 * 加入企业二维码不落静态文件：企微的加入码只有 7 天有效，
 * 由 getJoinQrUrl 按天刷新；取不到时页面自动降级为文字说明。
 * 微信插件码没有稳定的公开接口，默认不显示，配置了 env 才展示。
 */

type QueryValue = string | string[] | undefined;
type HeaderValue = string | string[] | undefined;

export interface JoinRequest {
  method?: string;
  headers?: Record<string, HeaderValue>;
  query?: Record<string, QueryValue>;
  body?: unknown;
}

export interface JoinPageOptions {
  accepting: boolean;
  emailReady: boolean;
  joinQrUrl?: string;
  pluginQrUrl?: string;
  appName: string;
  /** 站点根地址（无尾斜杠）；用于分享卡片的绝对 URL 与图片。 */
  shareBaseUrl?: string;
  /** 有效面板 token 的验证入口；只有私人面板链接的新设备才会带上。 */
  verifyHref?: string;
}

function headerValue(
  headers: Record<string, HeaderValue> | undefined,
  name: string,
): string {
  const value = headers?.[name];
  return Array.isArray(value) ? (value[0] ?? '') : (value ?? '');
}

function queryValue(req: JoinRequest, name: string): string {
  const value = req.query?.[name];
  return Array.isArray(value) ? (value[0] ?? '') : (value ?? '');
}

/** 取 Cookie 头：Vercel/Node 可能给数组，大小写也不保证。 */
function cookieHeader(req: JoinRequest): string | undefined {
  if (!req.headers) return undefined;
  for (const key of Object.keys(req.headers)) {
    if (key.toLowerCase() !== 'cookie') continue;
    const raw = req.headers[key];
    return Array.isArray(raw) ? raw[0] : raw;
  }
  return undefined;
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
  // 「这是什么、点开能得到什么」。图片用白底像素小人（微信要求 ≥300×300）。
  const share: ShareMeta = {
    title: 'Pulse · 每天一份中文 GitHub 热榜简报',
    description:
      '每天从 GitHub 热榜里挑几条值得看的项目，用中文写简介和「适合谁」。微信里直接收，也可以邮箱订阅。',
    url: base ? `${base}/api/join` : undefined,
    image: brandAvatarUrl(base),
  };
  return renderLandingPage({
    title: '订阅 Pulse 简报',
    lead: '每天一份 Pulse 简报（中文 GitHub 热榜 + 为你精选），两个入口任选其一。',
    banner: options.accepting ? undefined : '企微名额已满，暂不开放；邮箱订阅照常。',
    entries: options.accepting ? [wecom, email] : [email, wecom],
    share,
    verifyHref: options.verifyHref,
  });
}

async function renderJoinFromRequest(
  req: JoinRequest,
  options: { verifyHref?: string } = {},
): Promise<string> {
  const accepting = await isWeComAccepting();
  const envJoinQr = process.env.WECOM_JOIN_QR_URL?.trim();
  const joinQrUrl =
    envJoinQr ||
    (await getJoinQrUrl(new Date(), process.env.WECOM_CONTACTS_SECRET?.trim())) ||
    undefined;
  return renderJoinPage({
    accepting,
    emailReady: emailConfigured(),
    joinQrUrl,
    // 插件码短链已失效且没有稳定接口：默认隐藏，有有效地址时再通过 env 打开。
    pluginQrUrl: process.env.WECOM_PLUGIN_QR_URL?.trim() || undefined,
    appName: process.env.WECOM_APP_NAME?.trim() || 'Pulse',
    shareBaseUrl: shareBaseUrl(req),
    verifyHref: options.verifyHref,
  });
}

async function sendJoin(
  req: JoinRequest,
  res: HtmlResponse,
  options: { verifyHref?: string } = {},
): Promise<void> {
  const html = await renderJoinFromRequest(req, options);
  if (options.verifyHref) {
    // URL 带有效私人 token 且页面含主人专属验证入口：不能进公共缓存，
    // 也别把带 token 的地址通过 Referer 带给第三方。
    res.setHeader('cache-control', 'private, no-store');
    res.setHeader('referrer-policy', 'no-referrer');
  } else {
    // 公开页面，内容变化慢：让 Vercel CDN 缓存 60 秒，减少函数调用与 Neon 唤醒。
    res.setHeader('cache-control', 'public, s-maxage=60, stale-while-revalidate=300');
  }
  sendHtml(res, 200, html);
}

function sendVerify(
  res: HtmlResponse,
  options: {
    token: string;
    sent: boolean;
    error?: string;
    cooldownSec?: number;
  },
): void {
  // 验证页带 token 和一次性状态：不缓存、不把 URL 通过 Referer 带给第三方。
  res.setHeader('cache-control', 'private, no-store');
  res.setHeader('referrer-policy', 'no-referrer');
  res.setHeader('x-frame-options', 'DENY');
  res.setHeader('content-security-policy', "frame-ancestors 'none'");
  sendHtml(res, 200, renderVerifyPage(options));
}

function redirectToPanel(res: HtmlResponse, token: string): void {
  res.status(302);
  res.setHeader('Location', `/api/panel?t=${encodeURIComponent(token)}`);
  res.send('');
}

/**
 * 处理 /api/join?t=… 的验证码流程。
 * 返回 false 表示 token 无效/版本过期，调用方应回落到普通加入页。
 */
async function handleVerify(
  req: JoinRequest,
  res: HtmlResponse,
  token: string,
  method: string,
): Promise<boolean> {
  const parsed = verifyPanelToken(token);
  if (!parsed) return false;
  const currentVersion = await getPanelVersion(parsed.userid).catch(() => null);
  if (currentVersion !== parsed.version) return false;

  const now = Date.now();
  const presented = readCookie(cookieHeader(req), PANEL_PENDING_COOKIE);
  const hasSid = validSid(presented);
  const sid = hasSid ? presented : generateSid();
  const sidHash = hashPanelSecret(sid);
  const tokenHash = panelTokenHash(token);
  const fields = method === 'POST' ? readBodyFields(req.body) : {};
  const action = (fields.action ?? '').trim();
  const deviceMaxAge = Math.floor(PANEL_DEVICE_TTL_MS / 1000);

  // 新铸的 sid 必须立刻交给浏览器：pending 按 sid 存，下一次 POST 才找得到
  // 自己的验证码。这一步放在所有分支之前，任何一页渲染都不会丢身份。
  if (!hasSid) {
    res.setHeader('set-cookie', panelPendingCookie(sid, PANEL_PENDING_COOKIE_MAX_AGE));
  }

  const allowDevice = async (): Promise<boolean> => {
    const added = await addPanelBinding(token, sidHash, parsed.expiresAt);
    if (!added) {
      sendVerify(res, {
        token,
        sent: true,
        error: '设备数量已满：一个面板链接最多绑定 8 台设备。',
      });
      return true;
    }
    await rememberPanelDevice(parsed.userid, sidHash, now);
    res.setHeader('set-cookie', panelSessionCookie(sid, deviceMaxAge));
    redirectToPanel(res, token);
    return true;
  };

  /** 发一条新验证码：只在用户主动点「发送/重新发送验证码」时调用。 */
  const sendCode = async (): Promise<boolean> => {
    const cooldownMs = await approvalThrottleRemaining(parsed.userid, now).catch(() => 0);
    if (cooldownMs > 0) {
      sendVerify(res, {
        token,
        sent: true,
        error: `刚发过一条，${Math.ceil(cooldownMs / 1000)} 秒后再试。`,
        cooldownSec: cooldownMs / 1000,
      });
      return true;
    }
    const platform = describeDevice(req.headers);
    let approval = await beginApproval({
      userid: parsed.userid,
      tokenHash,
      sidHash,
      platform,
      now,
    });
    // 上一次被拒绝/作废：先清掉，再发一条新的。
    if (approval.kind === 'denied') {
      await cancelApproval(tokenHash, sidHash);
      approval = await beginApproval({
        userid: parsed.userid,
        tokenHash,
        sidHash,
        platform,
        now,
      });
    }
    if (approval.kind === 'approved') return allowDevice();
    if (approval.kind === 'throttled') {
      sendVerify(res, {
        token,
        sent: true,
        error: '刚发过一条，等一分钟再试。',
        cooldownSec: 60,
      });
      return true;
    }
    if (approval.kind === 'denied') {
      sendVerify(res, {
        token,
        sent: false,
        error: '这条验证已失效，点下面重新获取。',
      });
      return true;
    }
    try {
      const { sendWeComText } = await import('../src/shared/wecom-api.js');
      await sendWeComText(parsed.userid, approvalMessage(approval.code, platform));
      await markApprovalSent(parsed.userid, now);
    } catch {
      await cancelApproval(tokenHash, sidHash);
      sendVerify(res, {
        token,
        sent: false,
        error: '验证码发送失败，稍后再试。',
      });
      return true;
    }
    sendVerify(res, { token, sent: true });
    return true;
  };

  // POST 显式要求的动作先处理；GET 只读状态（唯一例外见下）。
  if (action === 'resend') return sendCode();

  // GET 只展示验证页并读本机状态，绝不自动发验证码：好友误点分享链接
  // 不该给主人发消息。必须主动点「发送验证码」（POST action=resend）才外发。
  if (method === 'GET') {
    const state = hasSid
      ? await readApprovalState(tokenHash, sidHash, now).catch(() => 'expired')
      : 'expired';
    if (state === 'approved') return allowDevice();
    sendVerify(res, { token, sent: state === 'pending' });
    return true;
  }

  // 默认动作：校验用户输入的 6 位验证码。
  if (!hasSid) {
    sendVerify(res, {
      token,
      sent: false,
      error: '这台设备的验证会话过期了，请重新获取验证码。',
    });
    return true;
  }
  const code = (fields.code ?? '').trim();
  if (!/^\d{6}$/.test(code)) {
    sendVerify(res, {
      token,
      sent: true,
      error: '请输入 6 位数字验证码。',
    });
    return true;
  }
  const result = await verifyApprovalCode(tokenHash, sidHash, code, now);
  if (result.kind === 'approved') return allowDevice();
  if (result.kind === 'wrong') {
    sendVerify(res, {
      token,
      sent: true,
      error: `验证码不对，还可以试 ${result.remaining} 次。`,
    });
    return true;
  }
  if (result.kind === 'too_many') {
    sendVerify(res, {
      token,
      sent: false,
      error: '错误次数太多，这条验证码已作废。点下面重新获取。',
    });
    return true;
  }
  if (result.kind === 'denied') {
    sendVerify(res, {
      token,
      sent: false,
      error: '这条验证已失效，点下面重新获取。',
    });
    return true;
  }
  sendVerify(res, {
    token,
    sent: false,
    error: '验证码过期了，点下面重新获取。',
  });
  return true;
}

/** token 签名与版本都有效时，才在 Join 页上展示主人专属的验证入口。 */
async function isUsablePanelToken(token: string): Promise<boolean> {
  const parsed = verifyPanelToken(token);
  if (!parsed) return false;
  const currentVersion = await getPanelVersion(parsed.userid).catch(() => null);
  return currentVersion === parsed.version;
}

/** 分享封面：PNG 编在函数里，不再依赖线上不存在的 /docs/assets 静态目录。 */
function sendAvatar(res: HtmlResponse, headOnly = false): void {
  const png = Buffer.from(BRAND_AVATAR_PNG_BASE64, 'base64');
  res.setHeader('content-type', 'image/png');
  res.setHeader('content-length', String(png.length));
  res.setHeader('cache-control', 'public, max-age=31536000, immutable');
  res.send(headOnly ? '' : png);
}

export default async function handler(
  req: JoinRequest,
  res: HtmlResponse,
): Promise<void> {
  const method = req.method ?? 'GET';
  // 微信抓 og:image 时是普通 GET；放在 token 校验之前，公开、可缓存。
  // 有些抓取器先发 HEAD 探尺寸，也一并支持。
  if (
    (method === 'GET' || method === 'HEAD') &&
    queryValue(req, 'asset') === 'avatar'
  ) {
    sendAvatar(res, method === 'HEAD');
    return;
  }
  if (method !== 'GET' && method !== 'POST') {
    sendHtml(
      res,
      405,
      renderMessagePage({
        title: '请求方式不支持',
        message: '本页面仅支持 GET / POST 请求。',
        tone: 'err',
      }),
    );
    return;
  }

  const token = queryValue(req, 't');
  if (token !== '') {
    const wantsVerify = method === 'POST' || queryValue(req, 'verify') === '1';
    if (wantsVerify) {
      try {
        if (await handleVerify(req, res, token, method)) return;
      } catch (err) {
        console.warn(
          '[join] verify failed:',
          err instanceof Error ? err.message : err,
        );
        if (method === 'POST') {
          sendHtml(
            res,
            503,
            renderMessagePage({
              title: '暂时验证不了',
              message: '服务出了点问题，过几秒再试一次。',
              tone: 'err',
            }),
          );
          return;
        }
      }
    } else if (await isUsablePanelToken(token)) {
      // 新设备/好友点开私人面板链接：默认展示公开加入页（好友可正常加入），
      // 只在页面上留「我是链接主人，验证这台设备」入口；不自动发验证码。
      await sendJoin(req, res, {
        verifyHref: `/api/join?t=${encodeURIComponent(token)}&verify=1`,
      });
      return;
    }
  }

  // 没有 token / token 失效：同一个 URL 回落成普通加入页。
  if (method === 'POST' && token === '') {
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
  await sendJoin(req, res);
}
