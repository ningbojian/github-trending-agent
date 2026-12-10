import { waitUntil } from '@vercel/functions';
import { and, eq, ilike, sql } from 'drizzle-orm';
import {
  MAX_OPPORTUNITY_COUNT,
  normalizePushTime,
  PUSH_TIME_RE,
} from '../src/agent/preferences.js';
import { verifySetKeyToken } from '../src/agent/setkey-token.js';
import { mobileDocument } from '../src/panel/mobile-shell.js';
import { ensureRepoMeta, FAVORITES_PAGE_SIZE } from '../src/panel/mobile-data.js';
import { mergePreferences } from '../src/agent/subscription-store.js';
import {
  LLM_DAILY_LIMIT_PREF_KEY,
  MAX_LLM_DAILY_LIMIT,
  MIN_LLM_DAILY_LIMIT,
  normalizeLlmDailyLimit,
} from '../src/agent/llm-budget.js';
import { shanghaiToday } from '../src/agent/time.js';
import { addTrackedRepo, removeTracked } from '../src/agent/tracking-service.js';
import { db } from '../src/db/client.js';
import { favorites, kvCache, repos } from '../src/db/schema.js';
import { resolveBaseUrl } from '../src/email/tokens.js';
import { parseRepoRef } from '../src/github/repo-ref.js';
import {
  favoriteRepo,
  loadBindingAuth,
  unfavoriteRepo,
} from '../src/github/stars.js';
import { DIRECTIONS } from '../src/agent/directions.js';
import { clearUserLlm } from '../src/agent/user-llm.js';
import { buildAuthorizeUrl } from '../src/github/oauth.js';
import { readBodyFields, readBodyFieldsAll } from '../src/http/body.js';
import {
  escapeHtml,
  sendHtml,
  type HtmlResponse,
} from '../src/http/html.js';
import { bumpPanelDirty } from '../src/panel/cache.js';
import { getPanelVersion } from '../src/panel/version.js';
import { verifyPanelToken } from '../src/panel/token.js';
import {
  generateSid,
  hashPanelSecret,
  PANEL_SESSION_COOKIE,
  panelTokenHash,
  readCookie,
  validSid,
} from '../src/panel/session.js';
import { readApprovalState } from '../src/panel/approval.js';
import { checkPanelAccess } from '../src/panel/access.js';
import {
  normalizeRepo,
  recordClick,
  renderJsRedirect,
  verifyClickToken,
} from '../src/panel/click.js';
/**
 * H5 控制面板：聊天里做不了、做起来别扭的事才放这里——订阅与推送设置、
 * 口味反馈、收藏、机会换一批/领取、AI Key 上限。
 *
 * 数据纪律：所有写操作与聊天命令共用同一套服务层（mergePreferences、
 * tracking-service、stars 的 favoriteRepo/unfavoriteRepo、机会的
 * shuffle/claim、llm-budget），面板只是换了个输入方式，不另写一套业务规则。
 *
 * 安全：所有动态内容经 escapeHtml；写操作只接受 POST + 签名 token；
 * token 带版本号，重置后旧链接立即失效。
 */

export interface PanelRequest {
  method?: string;
  query?: Record<string, string | string[] | undefined>;
  body?: unknown;
  headers?: Record<string, string | string[] | undefined>;
}

export type PanelResponse = HtmlResponse;

function queryParam(req: PanelRequest, name: string): string {
  const value = req.query?.[name];
  return Array.isArray(value) ? (value[0] ?? '') : (value ?? '');
}

/** 取 Cookie 头：Vercel/Node 可能给数组，大小写也不保证。 */
function cookieHeader(req: PanelRequest): string | undefined {
  if (!req.headers) return undefined;
  for (const key of Object.keys(req.headers)) {
    if (key.toLowerCase() !== 'cookie') continue;
    const raw = req.headers[key];
    return Array.isArray(raw) ? raw[0] : raw;
  }
  return undefined;
}

/** 面板自己的错误页：和 H5 同一套皮，不把用户甩回旧视觉。 */
function sendMobileNotice(
  res: PanelResponse,
  status: number,
  title: string,
  message: string,
): void {
  sendHtml(
    res,
    status,
    mobileDocument({
      title,
      body: `<div class="notice"><h1>${escapeHtml(title)}</h1><div>${escapeHtml(message)}</div></div>`,
    }),
  );
}

/**
 * 拿不到可用身份就回公开推广页。
 *
 * 转发出去的链接、过期链接、本人拒绝的请求，全都走这里——访客看不到任何
 * 个人数据，只会看到产品介绍；比一张「链接已失效」的错误页更像产品。
 */
function redirectToPromo(res: PanelResponse): void {
  res.status(302);
  res.setHeader('Location', '/api/join?from=panel');
  res.send('');
}

function sendJson(res: PanelResponse, status: number, value: unknown): void {
  res.status(status);
  res.setHeader('content-type', 'application/json; charset=utf-8');
  res.send(JSON.stringify(value));
}

/** 同一用户对同一仓库两次写操作的间隔下限：挡住连点，以及「收藏↔取消」交替刷。 */
const FAVORITE_COOLDOWN_MS = 10_000;

/**
 * 冷却锁：命中返回 true（这次请求不往下走）。
 *
 * 收藏一次要打两次外部接口（GitHub star + 元数据），连点就是成倍消耗额度。
 * 锁只写一行 kv、10 秒后自然过期，比每次去调 GitHub 便宜得多。
 */
async function favoriteCooldownHit(userid: string, fullName: string): Promise<boolean> {
  const key = `favcd:${userid}:${fullName.toLowerCase()}`;
  const now = Date.now();
  const [row] = await db()
    .select({ expiresAt: kvCache.expiresAt })
    .from(kvCache)
    .where(eq(kvCache.key, key))
    .limit(1);
  if (row && new Date(row.expiresAt).getTime() > now) return true;
  await db()
    .insert(kvCache)
    .values({
      key,
      value: { at: new Date(now).toISOString() },
      expiresAt: new Date(now + FAVORITE_COOLDOWN_MS),
    })
    .onConflictDoUpdate({
      target: kvCache.key,
      set: { expiresAt: sql`excluded.expires_at`, value: sql`excluded.value` },
    });
  return false;
}

/** 是否已经收藏且 GitHub 侧同步成功——是的话重复点「收藏」直接返回，一次外部请求都不发。 */
async function isFavoriteSynced(userid: string, fullName: string): Promise<boolean> {
  const [row] = await db()
    .select({ starred: favorites.starredOnGithub })
    .from(favorites)
    .where(and(eq(favorites.wecomUserid, userid), eq(favorites.fullName, fullName)))
    .limit(1);
  return row?.starred === true;
}

export default async function handler(
  req: PanelRequest,
  res: PanelResponse,
): Promise<void> {
  const method = req.method ?? 'GET';
  if (method !== 'GET' && method !== 'POST') {
    sendMobileNotice(res, 405, '请求方式不对', '面板只接受 GET / POST。');
    return;
  }

  // 面板是给自己看的，不需要被任何页面嵌套：否则第三方页面可以把「解除绑定」
  // 伪装成一个按钮，骗用户在 iframe 里点。DENY 比 SAMEORIGIN 更省事——
  // 我们自己也没有用 iframe 嵌它。
  res.setHeader('x-frame-options', 'DENY');
  res.setHeader('content-security-policy', "frame-ancestors 'none'");
  // 面板每一页都带个人数据：不许 CDN/浏览器缓存，也不许把 URL 通过 Referer
  // 带去第三方（token 在 query 里，Referer 一漏就等于把链接给了对方）。
  res.setHeader('cache-control', 'private, no-store');
  res.setHeader('referrer-policy', 'no-referrer');

  // 卡片配图像素化：/api/panel?view=og-pixel&repo=owner/repo&s=<签名>
  // 合并在 panel.ts 里而非独立端点——Hobby 套餐 12 个函数已满，不能新增。
  //
  // 取的是「主人头像」而不是 GitHub OG 卡片：OG 图是为 1200×630 分享卡设计的，
  // 降到 20×20 只剩一块底色 + 糊掉的字，用户看到的就是红色方块或仓库名截图。
  // 头像本身是 logo，缩到像素尺度还认得出。头像也拿不到就画 identicon——
  // 同一仓库永远同一张，比裂图诚实。
  //
  // 必须带签名：这个端点拿不到面板 token，不签就是一个「任意 owner/repo 都替你去
  // GitHub 拉图」的公开代理，能被拿去刷额度、枚举账号头像。签名只由我们的页面生成，
  // 且不含时间——同一仓库 URL 恒定，CDN 才能缓存满 7 天。
  if (queryParam(req, 'view') === 'og-pixel') {
    const rawRepo = req.query?.repo;
    const repo = normalizeRepo(typeof rawRepo === 'string' ? rawRepo : '');
    if (repo === null) {
      res.status(400);
      res.send('invalid repo');
      return;
    }
    const { verifyPixelRepo } = await import('../src/panel/pixel-sign.js');
    if (!verifyPixelRepo(repo, queryParam(req, 's'))) {
      res.status(403);
      res.setHeader('content-type', 'text/plain; charset=utf-8');
      res.send('bad signature');
      return;
    }
    const owner = repo.split('/')[0] ?? '';
    res.setHeader('cache-control', 'public, max-age=604800, s-maxage=604800');
    try {
      const upstream = await fetch(`https://github.com/${owner}.png?size=120`, {
        signal: AbortSignal.timeout(6000),
        headers: { 'user-agent': 'ghtrending-agent/1.0' },
      });
      if (!upstream.ok) throw new Error(`avatar ${upstream.status}`);
      const input = Buffer.from(await upstream.arrayBuffer());
      const { pixelate } = await import('../src/panel/og-pixel.js');
      const png = await pixelate(input);
      res.setHeader('content-type', 'image/png');
      res.status(200);
      res.send(png);
    } catch (err) {
      console.warn('[repo-pixel] avatar failed:', err instanceof Error ? err.message : err);
      try {
        const { identiconPng } = await import('../src/panel/og-pixel.js');
        const png = await identiconPng(repo);
        res.setHeader('content-type', 'image/png');
        res.status(200);
        res.send(png);
      } catch {
        // 连 sharp 都不可用：给 1×1 透明图，卡片留空框但不破版
        const { FALLBACK_PNG } = await import('../src/panel/og-pixel.js');
        res.setHeader('content-type', 'image/png');
        res.status(200);
        res.send(FALLBACK_PNG);
      }
    }
    return;
  }

  // 推送短链：用户从企微卡片点进仓库时走这里。用独立的 click token（绑定 repo），
  // 不走下面的 panel token 校验——两者用途与有效期不同。async 写点击，不阻塞跳转。
  if (queryParam(req, 'view') === 'go') {
    const clickToken = queryParam(req, 't');
    const to = queryParam(req, 'to');
    const parsedClick = verifyClickToken(clickToken);
    const repo = normalizeRepo(to);
    // 两道闸：token 必须是真签发的（内含 repo 且绑定 user）；URL 里的 to 必须和
    // token 里的 repo 一致且形状合法——两者缺一不可，杜绝开放重定向与伪造点击。
    if (parsedClick === null || repo === null || parsedClick.repo !== repo) {
      res.status(400);
      res.setHeader('content-type', 'text/plain; charset=utf-8');
      res.send('invalid link');
      return;
    }
    const ua = Array.isArray(req.headers?.['user-agent'])
      ? (req.headers['user-agent'][0] ?? '')
      : (req.headers?.['user-agent'] ?? '');
    waitUntil(
      recordClick({ userid: parsedClick.userid, repo, ua }).catch((err) => {
        console.error('recordClick failed:', err);
      }),
    );
    // 目标域名写死 github.com + 归一化 repo；绝不拼接未经校验的输入。
    // A/B：mode=js 走 200 + meta refresh + JS 跳转（微信备案页后更宽容？），
    // 默认仍是 302。两种模式共用同一套验签与点击记录，只有跳转方式不同。
    const target = `https://github.com/${repo}`;
    if (queryParam(req, 'mode') === 'js') {
      res.status(200);
      res.setHeader('content-type', 'text/html; charset=utf-8');
      res.send(renderJsRedirect(target, repo));
      return;
    }
    res.status(302);
    res.setHeader('Location', target);
    res.send('');
    return;
  }

  const token = queryParam(req, 't');
  const parsed = verifyPanelToken(token);
  const view = queryParam(req, 'view') || 'overview';

  // 等待确认页的轮询端点：只按 token + 本机 Cookie 查自己的请求状态。
  // 放在版本校验之前——token 过期时也要回 JSON，别让轮询吃到 302/HTML。
  if (view === 'approval-status') {
    if (parsed === null) {
      sendJson(res, 200, { status: 'expired' });
      return;
    }
    const presented = readCookie(cookieHeader(req), PANEL_SESSION_COOKIE);
    if (!validSid(presented)) {
      sendJson(res, 200, { status: 'none' });
      return;
    }
    try {
      const status = await readApprovalState(
        panelTokenHash(token),
        hashPanelSecret(presented),
      );
      sendJson(res, 200, { status });
    } catch (err) {
      console.warn(
        '[panel] approval-status failed:',
        err instanceof Error ? err.message : err,
      );
      sendJson(res, 503, { status: 'error' });
    }
    return;
  }

  // 拿不到签名 token 就没有任何可用身份：回公开推广页，不显示错误页。
  if (parsed === null) {
    redirectToPromo(res);
    return;
  }
  const currentVersion = await getPanelVersion(parsed.userid);
  if (currentVersion !== parsed.version) {
    redirectToPromo(res);
    return;
  }

  const userid = parsed.userid;
  const presentedSid = readCookie(cookieHeader(req), PANEL_SESSION_COOKIE);
  const hasSidCookie = validSid(presentedSid);
  const sid = hasSidCookie ? presentedSid : generateSid();

  // 设备准入：已绑定 / 已确认的设备直接放行；新设备去验证码页；
  // 转发链接的访客、抓取器、被拒绝的请求一律回推广页——零个人数据。
  const access = await checkPanelAccess({
    token,
    userid,
    expiresAt: parsed.expiresAt,
    sid,
    headers: req.headers,
  });
  if (access.kind === 'promo') {
    redirectToPromo(res);
    return;
  }
  if (access.kind === 'full') {
    sendMobileNotice(res, 409, '设备数量已满', '一个面板链接最多绑定 8 台设备。');
    return;
  }
  if (access.kind === 'unavailable') {
    sendMobileNotice(res, 503, '暂时验证不了这条链接', '服务出了点问题，过几秒再试一次。');
    return;
  }
  if (access.kind === 'waiting') {
    // 验证码页和加入页共用一个 URL：/api/join?t=… 有有效 token 时显示验证码表单，
    // token 无效时显示普通加入页。验证码、sid Cookie 与校验全部在那边完成
    // （见 api/join.ts）——面板这里只做跳转，避免两处各发一条消息。
    res.status(302);
    res.setHeader(
      'Location',
      `/api/join?t=${encodeURIComponent(token)}&verify=1`,
    );
    res.send('');
    return;
  }
  // 放行：总是续期 90 天设备 Cookie。
  res.setHeader('set-cookie', access.setCookie);

  // 旧面板已下线：GET 一律 301 到 H5 对应 Tab。
  // 企微里发出去的链接、用户收藏的书签都还指着这些 view，落进那套桌面布局
  // 会让人以为打开了另一个产品。POST 也一并送回 H5——旧动作代码已删除，
  // 留在原路径只会 404；303 让人落到对应 Tab，重新点一次按钮即可。
  const LEGACY_TABS: Record<string, string> = {
    overview: 'opportunity',
    opportunities: 'opportunity',
    history: 'trending',
    favorites: 'favorites',
    memory: 'account',
    settings: 'account',
    tracking: 'account',
    checkup: 'account',
  };
  const legacyTab = LEGACY_TABS[view];
  if (method === 'GET' && legacyTab !== undefined) {
    res.status(301);
    res.setHeader(
      'Location',
      `/api/panel?view=mobile&tab=${legacyTab}&t=${encodeURIComponent(token)}`,
    );
    res.send('');
    return;
  }

  // 「配置模型」：留在 H5 外壳里，不再跳回那套老页面。
  // 凭证仍是一次性 set-key token（k），面板 token（t）只负责返回链接——
  // 两个 token 各管各的，不因为「能看面板」就获得「能写 Key」的权限。
  if (view === 'mobile-setkey') {
    const setKeyToken = queryParam(req, 'k');
    const { mobileDocument } = await import('../src/panel/mobile-shell.js');
    const back = `/api/panel?view=mobile&tab=account&t=${encodeURIComponent(token)}`;
    if (verifySetKeyToken(setKeyToken) === null) {
      sendHtml(
        res,
        400,
        mobileDocument({
          title: '链接已失效',
          back: { href: back, label: '← 返回我的' },
          body: '<div class="notice"><h1>这个链接过期了</h1>回面板重新点一次「配置 / 更换我的 AI Key」，会给你一张新的。</div>',
        }),
      );
      return;
    }
    const { setKeyView } = await import('../src/panel/mobile-view.js');
    res.status(200);
    res.setHeader('content-type', 'text/html; charset=utf-8');
    res.send(setKeyView(setKeyToken, token, queryParam(req, 'p')));
    return;
  }

  // 移动端面板：独立样式 + 机会时间流，不复用旧面板缓存/主题。
  if (view === 'mobile') {
    // 顶金币领机会：POST 领取（幂等），只接受服务端锁定的项目名。
    // 重放请求/重复领取返回 ok:false，不重复计数——防用户刷机会。
    if (method === 'POST' && queryParam(req, 'action') === 'claim') {
      const fields = readBodyFields(req.body);
      const fullName = fields.repo?.trim() ?? '';
      const lock = fields.lock?.trim() ?? '';
      const { claimOpportunity, verifyLock } = await import('../src/panel/opportunity-claim.js');
      // 只认服务端签发的锁定凭证：改项目名/换日期/伪造 lock 一律 400
      const ok =
        /^[\w.-]+\/[\w.-]+$/.test(fullName) && verifyLock(userid, fullName, lock);
      if (!ok) {
        res.status(400);
        res.setHeader('content-type', 'application/json; charset=utf-8');
        res.send(JSON.stringify({ ok: false }));
        return;
      }
      const result = await claimOpportunity(userid, fullName);
      if (result === 'failed') {
        // 写库失败不能回 ok：前端会据此重试；回了 ok 却没落库，
        // 下一次渲染奖品又会被藏起来——用户看到的就是「领了个寂寞」。
        res.status(503);
        res.setHeader('content-type', 'application/json; charset=utf-8');
        res.send(JSON.stringify({ ok: false }));
        return;
      }
      // 领完立刻回成长状态：前端拿它把金币收起、成长条展开（同一次请求内完成切换，
      // 不用刷新——刷新会黑一下，那一下正好把升级动画吃掉）。
      const { readGrowth } = await import('../src/panel/growth.js');
      const growth = await readGrowth(userid);
      res.status(200);
      res.setHeader('content-type', 'application/json; charset=utf-8');
      res.send(JSON.stringify({ ok: true, fresh: result === 'fresh', growth }));
      return;
    }

    // 「我的」页交互：H5 内直接改设置/记忆/订阅，不跳旧面板。
    // 复用与旧面板相同的服务层函数，返回 JSON 供前端就地提示。
    const action = queryParam(req, 'action');
    if (method === 'POST' && action !== '' && action !== 'claim') {
      const fields = readBodyFields(req.body);
      const fieldsAll = readBodyFieldsAll(req.body);
      const json = (
        status: number,
        ok: boolean,
        message: string,
        extra?: Record<string, unknown>,
      ): void => {
        res.status(status);
        res.setHeader('content-type', 'application/json; charset=utf-8');
        res.send(JSON.stringify({ ok, message, ...extra }));
      };
      try {
        if (action === 'save-prefs') {
          const pushTime = (fields.pushTime ?? '').trim();
          const digestCount = Number(fields.digestCount);
          const opportunityCount = Number(fields.opportunityCount ?? 3);
          const validation =
            !PUSH_TIME_RE.test(pushTime) || normalizePushTime(pushTime) !== pushTime
              ? '推送时间只能选整点或半点（09:00–23:30）'
              : !Number.isInteger(digestCount) || digestCount < 1 || digestCount > 8
                ? '热榜条数需为 1–8 的整数'
                : !Number.isInteger(opportunityCount) ||
                    opportunityCount < 0 ||
                    opportunityCount > MAX_OPPORTUNITY_COUNT
                  ? `机会条数需为 0–${MAX_OPPORTUNITY_COUNT} 的整数`
                  : null;
          if (validation !== null) { json(400, false, validation); return; }
          const intervalDays = Number(fields.intervalDays ?? 1);
          if (!Number.isInteger(intervalDays) || intervalDays < 1 || intervalDays > 30) {
            json(400, false, '间隔需为 1–30 的整数'); return;
          }
          const splitList = (s: string): string[] =>
            s.split(/[,，]/).map((v) => v.trim()).filter((v) => v !== '');
          // 新版表单带 topicsPresent 标记：即使一个方向都没选，也按「清空」提交；
          // 旧版表单没有这个字段，仍然只在 topics 真的提交时覆盖，避免改推送时间把口味清空。
          const topicsSubmitted = fieldsAll.topics;
          const topicsPatch =
            fields.topicsPresent === '1'
              ? { topics: (topicsSubmitted ?? []).map(String) }
              : topicsSubmitted === undefined
                ? {}
                : { topics: topicsSubmitted.map(String) };
          await mergePreferences(userid, {
            pushTime,
            digestCount,
            opportunityCount,
            intervalDays,
            ...topicsPatch,
            languages: splitList(fields.languages ?? ''),
            keywords: splitList(fields.keywords ?? ''),
          });
          await bumpPanelDirty(userid);
          json(200, true, '改好了：推送时间与条数已生效；热榜筛选即时生效，机会明天按新口味生成。');
          return;
        }
        if (action === 'reset-taste') {
          // 只清口味，不乱动推送时间/条数：重置口味不等于恢复出厂设置。
          // 手动三件套和红心窗口一起清；收藏不动（收藏是内容，不是口味设置）。
          await mergePreferences(userid, { topics: [], keywords: [], languages: [] });
          const { clearFeedback } = await import('../src/agent/taste.js');
          await clearFeedback(userid);
          await bumpPanelDirty(userid);
          json(200, true, '口味清空了，收藏和推送设置都还在。热榜已恢复不限；明天的机会按热门来。');
          return;
        }
        if (action === 'save-topics') {
          // 新用户首屏的方向快选：只接受 DIRECTIONS 的 key，未知值直接丢弃，
          // 不把脏词写进 preferences（方向决定明天的联想候选，写错比不写更糟）。
          const known = new Set(DIRECTIONS.map((direction) => direction.key));
          const submitted = (fieldsAll.topics ?? []).flatMap((value) =>
            String(value).split(/[,，]/),
          );
          const topics = [...new Set(submitted.map((value) => value.trim()).filter((value) => known.has(value)))];
          await mergePreferences(userid, { topics });
          await bumpPanelDirty(userid);
          json(
            200,
            true,
            topics.length > 0
              ? '方向记下了，明天的机会按这些方向找。'
              : '没选方向，之后按热门推。',
          );
          return;
        }
        if (action === 'add-tracked') {
          const result = await addTrackedRepo(userid, fields.identifier ?? '');
          json(
            result.ok ? 200 : 400,
            result.ok,
            result.ok ? `追踪上了：${result.displayName}。` : `没加上：${result.reason}。`,
          );
          if (result.ok) await bumpPanelDirty(userid);
          return;
        }
        if (action === 'remove-tracked') {
          await removeTracked(userid, fields.identifier ?? '');
          await bumpPanelDirty(userid);
          json(200, true, '不再追踪了。');
          return;
        }
        if (action === 'unsubscribe' || action === 'resubscribe') {
          await mergePreferences(userid, {}, { active: action === 'resubscribe' });
          await bumpPanelDirty(userid);
          json(200, true, action === 'resubscribe' ? '已恢复订阅。' : '已暂停，收藏和跟踪都还在。');
          return;
        }
        // 口味反馈：从归档候选拿 language/topics；旧归档缺字段时回查 repos 兜底。
        // like / dislike / clear 共用一条路：clear 是「再点一次同一个心」的撤销。
        if (action === 'like' || action === 'dislike' || action === 'clear') {
          const repo = (fields.repo ?? '').trim().toLowerCase();
          if (repo === '') { json(400, false, '没指定仓库。'); return; }
          const { readAssociationArchives } = await import('../src/agent/association-archive.js');
          const { setRepoFeedback } = await import('../src/agent/taste.js');
          const archives = await readAssociationArchives(userid, 7).catch(() => []);
          const hit = archives.flatMap((a) => a.candidates).find((c) => c.fullName.toLowerCase() === repo);
          let language = hit?.language ?? null;
          let topics = hit?.topics ?? [];
          // 旧归档没有 language/topics：回查 repos 一次，保证反馈仍有信号
          if (language === null && topics.length === 0) {
            const rows = await db()
              .select({ language: repos.language, topics: repos.topics })
              .from(repos)
              .where(ilike(repos.fullName, repo))
              .limit(1);
            language = rows[0]?.language ?? null;
            topics = rows[0]?.topics ?? [];
          }
          try {
            const kind = action === 'clear' ? null : action;
            await setRepoFeedback(userid, repo, kind, { fullName: repo, language, topics });
            // 反馈对热榜是即时排序信号（零成本，发送时重排）；机会（联想）走当天
            // 缓存、次日重新生成。回执把这个差别说清楚，别让用户以为热榜也没变。
            json(
              200,
              true,
              action === 'clear'
                ? '撤销了，这类恢复推荐（热榜即时调整，机会明天生效）。'
                : action === 'like'
                  ? '记住了，这类多推（热榜即时调整，机会明天生效）。'
                  : '记住了，这类少推（热榜即时调整，机会明天生效）。',
            );
          } catch (err) {
            console.error('[mobile feedback] failed:', err instanceof Error ? err.message : err);
            json(500, false, '没记住，稍后再试。');
          }
          return;
        }
        if (action === 'shuffle') {
          // 换一批：重跑一次联想，排掉「已经展示过 / 已经领过」的。
          // 记账放在「真的换到东西」之后：空结果不消耗每日次数；
          // 2 秒冷却只挡手抖连点，真正的成本上限是每天 3 次。
          const { readShuffleGate, takeShuffle } = await import('../src/panel/opportunity-shuffle.js');
          const gate = await readShuffleGate(userid);
          if (!gate.ok) {
            json(
              429,
              false,
              gate.reason === 'limit'
                ? '今天换够了（每天 3 次）。回微信发一句「机会」还能再找一批。'
                : `刚换过，${gate.waitSec} 秒后再试。`,
            );
            return;
          }
          const { readAssociationArchives } = await import('../src/agent/association-archive.js');
          const { readRecentClaims } = await import('../src/panel/opportunity-claim.js');
          const { buildAssociations } = await import('../src/agent/association.js');
          const [archives, claimed] = await Promise.all([
            readAssociationArchives(userid).catch(() => []),
            readRecentClaims(userid).catch(() => new Set<string>()),
          ]);
          const exclude = [
            ...archives.flatMap((a) => a.candidates.map((c) => c.fullName)),
            ...claimed,
          ];
          const todayArchive = archives.find((a) => a.date === shanghaiToday())?.candidates;
          const picked = await buildAssociations(userid, {
            limit: 3,
            exclude,
            // 面板按钮最怕「转圈等模型」：换一批只走规则层 + 只读简介缓存，
            // 语义重排和摘要生成都留给微信里的「机会」/每日推送。
            skipLlm: true,
            // 归档已经在上面的 Promise.all 里读过，别再读一遍；
            // 今天的候选也一并传下去，省 writeAssociationArchive 的 readDay。
            priorArchives: archives,
            todayArchive,
          }).catch((err) => {
            console.error('[mobile shuffle] failed:', err instanceof Error ? err.message : err);
            return [];
          });
          if (picked.length === 0) {
            json(200, false, '没找到新的了——回微信发一句「机会」，我按你最近的口味再挖一批。');
            return;
          }
          const after = await takeShuffle(userid);
          json(200, true, `换了 ${picked.length} 个新的，今天还能换 ${after.left} 次。`);
          return;
        }
        if (action === 'favorite' || action === 'unfavorite') {
          const raw = (fields.repo ?? '').trim();
          const ref = parseRepoRef(raw);
          if (ref === null) { json(400, false, '这个仓库名不对，应该是 owner/repo。'); return; }
          const fullName = `${ref.owner}/${ref.name}`;
          const auth = await loadBindingAuth(userid);
          if (auth.kind !== 'ok') {
            // 未绑定不是「让他自己去别处绑」：直接把授权链接带回去，前端当场跳转。
            // returnPath 指回当前这一页，授权完落在原地，而不是把用户丢回机会页。
            const tab = queryParam(req, 'tab');
            const back = `/api/panel?view=mobile&tab=${encodeURIComponent(
              tab === 'trending' || tab === 'favorites' ? tab : 'opportunity',
            )}&t=${encodeURIComponent(token)}`;
            const bindUrl = await buildAuthorizeUrl(userid, { returnPath: back }).catch(() => null);
            json(
              400,
              false,
              bindUrl === null
                ? '收藏要先绑定 GitHub。回微信发「绑定 GitHub」即可。'
                : '收藏要先绑定 GitHub，正在跳转授权…',
              bindUrl === null ? undefined : { needBind: true, url: bindUrl },
            );
            return;
          }
          if (await favoriteCooldownHit(userid, fullName)) {
            json(429, false, '点太快了，缓两秒再试。');
            return;
          }
          if (action === 'favorite') {
            // 已经同步过的重复收藏：纯读库返回，一次外部请求都不发。
            if (await isFavoriteSynced(userid, fullName)) {
              json(200, true, `已经收藏过了：${fullName}。`);
              return;
            }
            // 元数据抓取不阻塞回复：收藏成功是用户要的结果，描述晚几百毫秒落库无妨。
            waitUntil(ensureRepoMeta(fullName).catch(() => undefined));
            const result = await favoriteRepo(userid, auth.token, fullName);
            json(
              result === 'auth_failed' ? 400 : 200,
              result !== 'auth_failed',
              result === 'auth_failed' ? 'GitHub 授权过期，请重新绑定。'
                : result === 'sync_failed' ? `记下了：${fullName}。GitHub 没同步上，以后不会再推它。`
                : `收好了：${fullName}。GitHub 上也 star 了。`,
            );
          } else {
            const result = await unfavoriteRepo(userid, auth.token, fullName);
            if (result === 'failed') {
              json(400, false, '没取消成功，稍后再试。');
            } else {
              // 收藏页要就地把这张卡摘掉，摘完得知道还剩几张、总共还有几页——
              // 否则「这一页空了」到底是该显示空态还是该退一页，前端只能靠刷新去问。
              // 数不出来就不给这两个数（前端会退回自己减一），别用 0 冒充「全空了」。
              let counts: { remaining: number; pages: number } | null = null;
              try {
                const left = await db()
                  .select({ n: sql<number>`count(*)::int` })
                  .from(favorites)
                  .where(eq(favorites.wecomUserid, userid));
                const remaining = Number(left[0]?.n ?? 0);
                counts = {
                  remaining,
                  pages: Math.max(1, Math.ceil(remaining / FAVORITES_PAGE_SIZE)),
                };
              } catch {
                counts = null;
              }
              json(200, true, `取消收藏：${fullName}。`, counts ?? undefined);
            }
          }
          await bumpPanelDirty(userid);
          return;
        }
        if (action === 'save-llm-limit') {
          // 只改上限，不动 Key：用户不必为了调次数重新输入一遍 Key。
          const raw = Number(fields.dailyLimit);
          if (
            !Number.isInteger(raw) ||
            raw < MIN_LLM_DAILY_LIMIT ||
            raw > MAX_LLM_DAILY_LIMIT
          ) {
            json(
              400,
              false,
              `上限需为 ${MIN_LLM_DAILY_LIMIT}–${MAX_LLM_DAILY_LIMIT} 的整数`,
            );
            return;
          }
          await mergePreferences(userid, {
            [LLM_DAILY_LIMIT_PREF_KEY]: normalizeLlmDailyLimit(raw),
          });
          json(200, true, `每日互动上限已设为 ${raw} 次。只限花费，不防 Key 泄露。`);
          return;
        }
        if (action === 'clear-llm') {
          await clearUserLlm(userid);
          json(200, true, '已删除你的 AI Key，互动回到默认模式。');
          return;
        }
        if (action === 'tarot-flip') {
          // 翻牌只记账，不重抽：同一位重复点是幂等的，刷新后仍从 KV 读回。
          // 返回牌面 HTML 与阅读块，前端就地换面，不整页刷新。
          const slot = Number(fields.slot);
          const { flipTarotCard, TAROT_SLOTS } = await import('../src/tarot/draw.js');
          const result = await flipTarotCard(userid, slot);
          if (result === null) {
            json(400, false, '没有这张牌。');
            return;
          }
          const { TAROT_BY_ID } = await import('../src/tarot/deck.js');
          const { tarotFaceHtml, tarotReadingHtml } = await import(
            '../src/panel/tarot-view.js'
          );
          const card = result.day.cards[slot];
          const meta = TAROT_BY_ID.get(card.id);
          const flipped = result.day.flipped.length;
          const collected = result.collection.ids.length;
          const note =
            flipped < TAROT_SLOTS
              ? `翻开就收进「我的」 · 今天还有 ${TAROT_SLOTS - flipped} 张`
              : collected >= 22
                ? '今天三张都翻开了 · 22 张已集齐'
                : `今天三张都翻开了 · 已解锁 ${collected} / 22`;
          json(200, true, '', {
            slot,
            card: {
              id: card.id,
              numeral: meta?.numeral ?? '',
              name: meta?.name ?? '',
              reversed: card.reversed,
              question: card.question,
              good: card.good,
              bad: card.bad,
            },
            faceHtml: tarotFaceHtml(card),
            html: tarotReadingHtml(slot, card, true),
            note,
            fresh: result.fresh,
            collected,
          });
          return;
        }
        json(400, false, '不支持的操作。');
      } catch (err) {
        console.error('[mobile action] failed:', err instanceof Error ? err.message : err);
        json(500, false, '操作失败，稍后再试。');
      }
      return;
    }

    const { renderMobilePanelAsync } = await import('../src/panel/mobile-view.js');
    const page = Number(queryParam(req, 'page'));
    const html = await renderMobilePanelAsync(
      userid,
      token,
      queryParam(req, 'tab'),
      resolveBaseUrl(req.headers),
      Number.isFinite(page) && page >= 1 ? Math.trunc(page) : 1,
    );
    res.status(200);
    res.setHeader('content-type', 'text/html; charset=utf-8');
    res.send(html);
    return;
  }

  // 旧桌面面板已删除：POST 落到旧 view 时，把人送回对应 H5 Tab。
  res.status(303);
  res.setHeader(
    'Location',
    `/api/panel?view=mobile&tab=${legacyTab ?? 'opportunity'}&t=${encodeURIComponent(token)}`,
  );
  res.send('');
}
