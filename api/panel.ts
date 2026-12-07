import { waitUntil } from '@vercel/functions';
import { and, desc, eq, ilike, inArray, or, sql } from 'drizzle-orm';
import {
  MAX_OPPORTUNITY_COUNT,
  normalizePreferences,
  normalizePushTime,
  PUSH_TIME_RE,
} from '../src/agent/preferences.js';
import {
  forgetAll,
  forgetFacts,
  PROFILE_MAX_FACT_CHARS,
  PROFILE_MAX_FACTS,
  readProfile,
  rememberFact,
} from '../src/agent/profile.js';
import { signSetKeyToken, verifySetKeyToken } from '../src/agent/setkey-token.js';
import { mobileDocument } from '../src/panel/mobile-shell.js';
import { ensureRepoMeta, FAVORITES_PAGE_SIZE } from '../src/panel/mobile-data.js';
import { mergePreferences } from '../src/agent/subscription-store.js';
import { shanghaiToday } from '../src/agent/time.js';
import {
  addTrackedRepo,
  listTracked,
  removeTracked,
} from '../src/agent/tracking-service.js';
import { readWeekStats, type WeeklyStats } from '../src/agent/weekly-review.js';
import { db } from '../src/db/client.js';
import { BRAND, GITHUB_MARK_SVG } from '../src/brand.js';
import { favorites, kvCache, repos, subscribers, trendingEntries } from '../src/db/schema.js';
import { resolveBaseUrl } from '../src/email/tokens.js';
import { parseRepoRef } from '../src/github/repo-ref.js';
import {
  favoriteRepo,
  loadBindingAuth,
  unfavoriteRepo,
  clearGithubBinding,
  importGithubStars,
  type BindingAuth,
} from '../src/github/stars.js';
import { readDailySnapshotCache, type DigestSnapshotItem } from '../src/agent/digest-snapshot.js';
import { DIRECTIONS } from '../src/agent/directions.js';
import { clearUserLlm } from '../src/agent/user-llm.js';
import { loadUserSignals } from '../src/agent/taste.js';
import { readLatestOpportunityPool } from '../src/opportunities/pool.js';
import { rankOpportunities } from '../src/opportunities/rank.js';
import {
  hideOpportunity,
  readHiddenOpportunities,
} from '../src/opportunities/store.js';
import { renderOpportunityCards } from '../src/panel/opportunity-view.js';
import { buildAuthorizeUrl } from '../src/github/oauth.js';
import { readBodyFields, readBodyFieldsAll } from '../src/http/body.js';
import {
  escapeHtml,
  renderPage,
  sendHtml,
  type HtmlResponse,
} from '../src/http/html.js';
import {
  PANEL_CARD_BG,
  PANEL_CARD_BORDER,
  PANEL_PAGE_BG,
  PANEL_STYLES,
} from '../src/panel/styles.js';
import { POINTER_SCRIPT } from '../src/ui/pointer.js';
import { APP_FOOTER, APP_TEXT } from '../src/ui/tokens.js';
import { renderRobotMascot, ROBOT_ATTRIBUTION, ROBOT_SCRIPT, type RobotMood, type RobotProp } from '../src/panel/robot.js';
import {
  bumpPanelDirty,
  panelCacheScope,
  readPanelDirty,
  readPanelHtml,
  writePanelHtml,
} from '../src/panel/cache.js';
import { weatherForPanel } from '../src/panel/weather.js';
import { AUTO_CITY, cityBySlug, WEATHER_CITIES } from '../src/weather/cities.js';
import type { Weather } from '../src/weather/service.js';
import { bumpPanelVersion, getPanelVersion } from '../src/panel/version.js';
import { signPanelToken, verifyPanelToken } from '../src/panel/token.js';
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
 * H5 控制面板：聊天里做不了、做起来别扭的事才放这里——订阅暂停/恢复、
 * 跟踪管理、历史简报、收藏与搜索、记忆增删、模型入口。
 *
 * 数据纪律：所有写操作与聊天命令共用同一套服务层（mergePreferences、
 * tracking-service、stars 的 favoriteRepo/unfavoriteRepo、profile 的
 * rememberFact/forgetFacts），面板只是换了个输入方式，不另写一套业务规则。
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

/** 站内链接：统一走 URLSearchParams，token 与 view 不会把 `&` 拼错。 */
function href(token: string, params: Record<string, string> = {}): string {
  const qs = new URLSearchParams();
  if (token !== '') qs.set('t', token);
  for (const [key, value] of Object.entries(params)) qs.set(key, value);
  return `?${qs.toString()}`;
}

/** 带路径的站内链接：GitHub 授权回调要用绝对路径才能跳回面板。 */
function panelPath(token: string, params: Record<string, string> = {}): string {
  return `/api/panel${href(token, params)}`;
}

function shiftDate(date: string, days: number): string {
  const [year, month, day] = date.split('-').map(Number);
  const base = new Date(Date.UTC(year, month - 1, day));
  base.setUTCDate(base.getUTCDate() + days);
  return base.toISOString().slice(0, 10);
}

const NAV_ITEMS: Array<{ view: string; label: string }> = [
  { view: 'overview', label: '总览' },
  { view: 'opportunities', label: '机会' },
  { view: 'tracking', label: '跟踪' },
  { view: 'history', label: '历史' },
  { view: 'favorites', label: '收藏' },
  { view: 'memory', label: '记忆' },
  { view: 'settings', label: '设置' },
];

function nav(token: string, current: string): string {
  const items = NAV_ITEMS.map(
    (item) =>
      `<a href="${href(token, { view: item.view })}"${
        item.view === current ? ' aria-current="page"' : ''
      }>${escapeHtml(item.label)}</a>`,
  ).join('');
  return `<nav class="panel-nav" aria-label="面板导航">${items}</nav>`;
}

function card(title: string, body: string): string {
  return `<section class="p-card"><h2 class="p-card-title">${escapeHtml(title)}</h2>${body}</section>`;
}

function empty(text: string): string {
  return `<div class="p-empty">${escapeHtml(text)}</div>`;
}

/**
 * 今日洞察：从当日快照缓存里算一句真话（不调模型、不猜）。
 * 没有任何快照时返回空串，机器人气泡退回默认文案。
 */
function dailyInsight(items: DigestSnapshotItem[], poolSize = 0): string {
  if (items.length === 0) return '';
  const fresh = items.filter((item) => item.isNew).length;
  const top = [...items].sort((a, b) => b.starsDelta - a.starsDelta)[0];
  const languages = new Map<string, number>();
  for (const item of items) {
    if (item.language) {
      languages.set(item.language, (languages.get(item.language) ?? 0) + 1);
    }
  }
  const topLanguage = [...languages.entries()].sort((a, b) => b[1] - a[1])[0]?.[0];
  const parts =
    poolSize > items.length
      ? [
          `候选 ${poolSize} 个，按你的偏好筛出 ${items.length} 个`,
          `${fresh} 个新上榜`,
        ]
      : [`今天 ${items.length} 个项目，${fresh} 个新上榜`];
  parts.push(`涨得最快 ${top.fullName}（+${top.starsDelta}）`);
  if (topLanguage) parts.push(`主力语言 ${topLanguage}`);
  return parts.join('；');
}

/**
 * 视图头：标题 + 一句状态 + 角落机器人。
 * 除总览（hero 自带机器人）外，每个视图都用它，保证每个功能里都有那张脸。
 */
function viewHead(
  title: string,
  say: string,
  weather: Weather | null,
  mood: RobotMood = 'idle',
  prop: RobotProp | null = null,
  tip = '',
  action?: { href: string; label: string },
): string {
  return `<section class="p-card p-view-head">
    <div class="p-view-head-main">
      <div class="p-hero-label">${escapeHtml(title)}</div>
      <div class="p-view-say">${escapeHtml(say)}</div>
    </div>
    ${renderRobotMascot(weather, new Date(), { mood, prop, say: tip, action })}
  </section>`;
}

function banner(notice?: string, error?: string): string {
  if (error) {
    return `<div class="p-banner err">${escapeHtml(error)}</div>`;
  }
  if (notice) {
    return `<div class="p-banner ok">${escapeHtml(notice)}</div>`;
  }
  return '';
}

function page(title: string, token: string, view: string, body: string): string {
  return renderPage({
    title,
    // 机器人脚本每个视图都要有：没有它，两颗贴纸会堆在同一个中心点上，
    // 既不能拖也没有轨道——除总览外全是「叠起来」的静态版。
    body: `<div class="panel">${nav(token, view)}${body}</div><script>${POINTER_SCRIPT}</script><script>${ROBOT_SCRIPT}</script>`,
    subtitle: '控制面板',
    styles: PANEL_STYLES,
    pageBg: PANEL_PAGE_BG,
    cardBg: PANEL_CARD_BG,
    cardBorder: PANEL_CARD_BORDER,
    textColor: APP_TEXT,
    footerColor: APP_FOOTER,
    cardPadding: '16px',
    headerClass: 'panel-header',
    shellClass: 'panel-shell',
    shellRadius: '20px',
  });
}

function statusBadge(hasRow: boolean, active: boolean): string {
  if (!hasRow) return '<span class="p-badge off">尚未订阅</span>';
  return active
    ? '<span class="p-badge ok">推送中</span>'
    : '<span class="p-badge off">已暂停</span>';
}

interface ArchiveItem {
  fullName: string;
  stars: number;
  starsDelta: number;
  summary: string | null;
  url: string;
}

interface Archive {
  date: string;
  message: string | null;
  items: ArchiveItem[];
}

async function readArchives(days: number): Promise<Archive[]> {
  const today = shanghaiToday(new Date());
  const keys = Array.from({ length: days }, (_, index) =>
    `archive:v1:${shiftDate(today, -index)}`,
  );
  const rows = await db()
    .select()
    .from(kvCache)
    .where(inArray(kvCache.key, keys));
  return rows
    .map((row) => row.value as Partial<Archive> | null)
    .filter((value): value is Archive => Boolean(value) && typeof value?.date === 'string')
    .sort((a, b) => b.date.localeCompare(a.date));
}

async function readSubscriber(userid: string) {
  const rows = await db()
    .select()
    .from(subscribers)
    .where(eq(subscribers.wecomUserid, userid));
  return rows[0];
}

const DAY_MS = 24 * 60 * 60 * 1000;

/** 订阅天数按北京日历日算；created_at 缺失/坏值时按 0（今天）处理。 */
function subscribedDays(createdAt: unknown, now: Date): number {
  const date = createdAt instanceof Date ? createdAt : new Date(String(createdAt ?? ''));
  if (Number.isNaN(date.getTime())) return 0;
  const start = Date.parse(shanghaiToday(date));
  const today = Date.parse(shanghaiToday(now));
  return Math.max(0, Math.round((today - start) / DAY_MS));
}

/**
 * 本周个人卡：数字全部来自周复盘同一套统计（readWeekStats），
 * 不另算一套；没有数据时只说一句，不摆一排 0。
 */
function personalCard(
  sub: { createdAt?: unknown; preferences?: unknown } | undefined,
  week: WeeklyStats | null,
): string {
  if (sub === undefined) return '';

  const days = subscribedDays(sub.createdAt, new Date());
  const pushed = week?.pushed ?? 0;
  const favorited = week?.favorited ?? 0;
  const liked = week?.liked ?? 0;
  const disliked = week?.disliked ?? 0;
  const more = week?.more ?? [];
  const less = week?.less ?? [];

  if (days === 0 && pushed === 0 && favorited === 0) {
    const pushTime = normalizePreferences(sub.preferences ?? {}).pushTime;
    return card('本周', empty(`今天刚订阅。下一次简报在 ${pushTime}。`));
  }

  let taste: string;
  if (more.length > 0 || less.length > 0) {
    const parts: string[] = [];
    if (more.length > 0) {
      parts.push(`最近更常看 <b>${more.map(escapeHtml).join('、')}</b>`);
    }
    if (less.length > 0) {
      parts.push(`少看 <b>${less.map(escapeHtml).join('、')}</b>`);
    }
    taste = `<div class="p-taste">${parts.join('；')}</div>`;
  } else if (liked + disliked > 0) {
    taste = '<div class="p-taste">口味信号还不多，再回几次「感兴趣 / 不感兴趣」。</div>';
  } else {
    taste =
      '<div class="p-taste">还没有口味信号。在简报上回「感兴趣」或「不感兴趣」，我就知道该多推什么。</div>';
  }

  return card(
    '本周',
    `<div class="p-stats">
      <div class="p-stat"><strong>${pushed}</strong><span>条推送</span></div>
      <div class="p-stat"><strong>${favorited}</strong><span>个收藏</span></div>
      <div class="p-stat"><strong>${days + 1}</strong><span>订阅天数</span></div>
    </div>${taste}`,
  );
}

/** 暂停/恢复的按钮。没有订阅者行时不显示（恢复需要先发「订阅 …」建行）。 */
function subscriptionToggle(
  token: string,
  view: string,
  hasRow: boolean,
  active: boolean,
): string {
  if (!hasRow) return '';
  const action = active ? 'unsubscribe' : 'resubscribe';
  const label = active ? '暂停推送' : '恢复推送';
  const style = active ? 'p-btn ghost' : 'p-btn';
  // 暂停是不可撤销操作的入口（要手动恢复），二次确认一次。
  const confirmAttr = active
    ? ` onsubmit="return confirm('确定暂停每日推送吗？收藏、跟踪和设置都会保留，可以随时恢复。')"`
    : '';
  return `<form method="post" action="${href(token, { view })}"${confirmAttr}>
    <input type="hidden" name="action" value="${action}">
    <button class="${style}" type="submit">${label}</button>
  </form>`;
}

async function renderOverview(
  userid: string,
  token: string,
  weather: Weather | null,
  notice?: string,
  error?: string,
): Promise<string> {
  const sub = await readSubscriber(userid);
  const prefs = normalizePreferences(sub?.preferences ?? {});
  const active = sub?.active ?? false;
  // 四个查询互不依赖：并行跑，别把 DB 往返叠成四个。
  const [tracked, archives, memoryCount, week, snapshot] = await Promise.all([
    listTracked(userid),
    readArchives(1),
    readProfile(userid)
      .then((profile) => profile?.facts.length ?? 0)
      .catch(() => 0),
    readWeekStats(userid).catch((err: unknown) => {
      console.error('panel weekly stats failed:', err);
      return null;
    }),
    readDailySnapshotCache().catch(() => null),
  ]);
  const insightItems = snapshot ? snapshot.items.slice(0, prefs.digestCount) : [];
  const insight = dailyInsight(insightItems, snapshot?.items.length ?? 0);
  const mood: RobotMood = notice ? 'happy' : error ? 'alert' : active ? 'idle' : 'sleepy';

  const cadence =
    prefs.intervalDays > 1
      ? `每 ${prefs.intervalDays} 天 · ${prefs.pushTime}`
      : `每天 ${prefs.pushTime}`;
  const chips = [...prefs.languages, ...prefs.keywords]
    .map((item) => `<span class="p-chip">${escapeHtml(item)}</span>`)
    .join('');

  const hero = `<section class="p-card p-hero-card">
    <div class="p-hero-head">
      <div class="p-hero-time">${escapeHtml(cadence)}</div>
      ${statusBadge(sub !== undefined, active)}
    </div>
    <div class="p-hero-sub">北京时间 · 热榜 ${prefs.digestCount} 条 · 机会 ${prefs.opportunityCount} 条</div>
    ${chips ? `<div class="p-chips">${chips}</div>` : ''}
    ${insight ? `<div class="p-taste">💡 ${escapeHtml(insight)}</div>` : ''}
    <div class="p-actions">
      <a class="p-btn" href="${href(token, { view: 'mobile' })}">新版面板 →</a>
      <a class="p-btn" href="${href(token, { view: 'settings' })}">调整设置</a>
      ${subscriptionToggle(token, 'overview', sub !== undefined, active)}
    </div>
    ${renderRobotMascot(weather, new Date(), { mood })}
  </section>`;

  const tiles = `<div class="p-grid">
    <a class="p-tile" href="${href(token, { view: 'tracking' })}">
      <div class="p-tile-num">${tracked.length}</div>
      <div class="p-tile-label">跟踪仓库</div>
      <div class="p-tile-hint">release 与 star 异动</div>
    </a>
    <a class="p-tile" href="${href(token, { view: 'favorites' })}">
      <div class="p-tile-num">★</div>
      <div class="p-tile-label">收藏</div>
      <div class="p-tile-hint">收藏、取消与搜索</div>
    </a>
    <a class="p-tile" href="${href(token, { view: 'history' })}">
      <div class="p-tile-num">${archives[0] ? archives[0].items.length : '—'}</div>
      <div class="p-tile-label">最近简报</div>
      <div class="p-tile-hint">${archives[0] ? escapeHtml(archives[0].date) : '还没有归档'}</div>
    </a>
    <a class="p-tile" href="${href(token, { view: 'memory' })}">
      <div class="p-tile-num">${memoryCount}</div>
      <div class="p-tile-label">记忆</div>
      <div class="p-tile-hint">你的背景与偏好</div>
    </a>
  </div>`;

  return page(
    '总览',
    token,
    'overview',
    `${banner(notice, error)}${hero}${personalCard(sub, week)}${tiles}
     <p class="p-foot">${escapeHtml(ROBOT_ATTRIBUTION)}</p>`,
  );
}

async function renderTracking(
  userid: string,
  token: string,
  weather: Weather | null,
  notice?: string,
  error?: string,
): Promise<string> {
  const tracked = await listTracked(userid);
  const rows = tracked.length
    ? `<ul class="p-list">${tracked
        .map(
          (row) => `<li class="p-row">
        <div class="p-row-main">
          <a href="https://github.com/${escapeHtml(row.identifier)}" target="_blank" rel="noopener">${escapeHtml(row.displayName)}</a>
          <div class="p-row-sub">${escapeHtml(row.identifier)}</div>
        </div>
        <form method="post" action="${href(token, { view: 'tracking' })}">
          <input type="hidden" name="action" value="untrack">
          <input type="hidden" name="identifier" value="${escapeHtml(row.identifier)}">
          <button class="p-btn danger" type="submit">取消</button>
        </form>
      </li>`,
        )
        .join('')}</ul>`
    : empty('还没跟踪任何仓库。加一个 owner/repo，有 release 或 star 加速时我会说一声。');

  return page(
    '跟踪管理',
    token,
    'tracking',
    `${banner(notice, error)}
     ${viewHead(
       '跟踪',
       tracked.length ? `${tracked.length} 个仓库 · 有变化我会说` : '还没跟踪仓库',
       weather,
       error ? 'alert' : notice ? 'happy' : 'idle',
       'search',
       '有 release 或 star 加速时，我会在这里说一声。',
       { href: href(token, { view: 'checkup' }), label: '给跟踪的仓库做体检' },
     )}
     ${card('跟踪中', rows)}
     ${card(
       '加一个',
       `<form method="post" action="${href(token, { view: 'tracking' })}">
          <input type="hidden" name="action" value="track">
          <label class="p-field">
            <span class="p-label">仓库</span>
            <input class="p-input" name="repo" placeholder="owner/repo 或 GitHub 链接" required>
            <span class="p-hint">最多 10 个；每天只报新 release、star 加速或归档。</span>
          </label>
          <button class="p-btn block" type="submit">添加跟踪</button>
        </form>`,
     )}`,
  );
}

function renderArchiveDetail(archive: Archive): string {
  const items = archive.items
    .map(
      (item, index) => `<div class="p-item">
        <div class="p-item-rank">${index + 1}</div>
        <div class="p-item-body">
          <a class="p-item-name" href="${escapeHtml(item.url)}">${escapeHtml(item.fullName)}</a>
          <div class="p-item-meta">★${item.stars} · +${item.starsDelta}</div>
          ${item.summary ? `<div class="p-item-summary">${escapeHtml(item.summary)}</div>` : ''}
        </div>
      </div>`,
    )
    .join('');
  return `<div class="p-prose">${escapeHtml(archive.message ?? '当天没有观察。')}</div>${items}`;
}

async function renderHistory(
  userid: string,
  token: string,
  date: string,
  weather: Weather | null,
): Promise<string> {
  void userid;
  const archives = await readArchives(14);
  if (date !== '') {
    const archive = archives.find((item) => item.date === date);
    if (archive === undefined) {
      return page(
        '历史简报',
        token,
        'history',
        `${card('没有这一天的归档', empty('换一天看看。'))}
         <p><a class="p-btn ghost" href="${href(token, { view: 'history' })}">← 返回列表</a></p>`,
      );
    }
    return page(
      '历史简报',
      token,
      'history',
      `${card(archive.date, renderArchiveDetail(archive))}
       <p><a class="p-btn ghost" href="${href(token, { view: 'history' })}">← 返回列表</a></p>`,
    );
  }

  const list = archives.length
    ? `<ul class="p-list">${archives
        .map(
          (archive) => `<li class="p-row">
          <a class="p-row-main p-row-link" href="${href(token, {
            view: 'history',
            date: archive.date,
          })}">
            <span class="p-row-title">${escapeHtml(archive.date)}</span>
            <span class="p-row-sub">${archive.items.length} 条 · ${archive.message ? '有观察' : '无观察'}</span>
          </a>
          <span class="p-row-arrow" aria-hidden="true">›</span>
        </li>`,
        )
        .join('')}</ul>`
    : empty('还没有归档。推送之后会出现在这里。');

  return page(
    '历史简报',
    token,
    'history',
    `${viewHead(
      '历史简报',
      archives.length ? `已归档 ${archives.length} 天` : '还没有归档',
      weather,
      'idle',
      'calendar',
      '每天 9 点后的简报会归档在这里，保留 14 天。',
      archives[0]
        ? { href: href(token, { view: 'history', date: archives[0].date }), label: '看最近一天的简报' }
        : undefined,
    )}${card('最近 14 天', list)}`,
  );
}

/** 仓库体检：从收藏/跟踪里挑一个仓库，出一屏数据卡（只读库，不调外部 API）。 */
async function renderCheckup(
  userid: string,
  token: string,
  weather: Weather | null,
  index: number,
): Promise<string> {
  const [favRows, tracked] = await Promise.all([
    db()
      .select()
      .from(favorites)
      .where(eq(favorites.wecomUserid, userid))
      .orderBy(desc(favorites.createdAt))
      .limit(5),
    listTracked(userid),
  ]);
  const candidates = [
    ...favRows.map((row) => row.fullName),
    ...tracked.map((row) => row.identifier),
  ];
  const head = (say: string, mood: RobotMood = 'idle', tip = ''): string =>
    viewHead('仓库体检', say, weather, mood, 'search', tip);

  if (candidates.length === 0) {
    return page(
      '仓库体检',
      token,
      'checkup',
      `${head('还没有可体检的仓库', 'alert', '先收藏或跟踪一个仓库，再回来。')}
       ${card('怎么做', empty('收藏或跟踪一个仓库后，这里会给你一张体检卡。'))}`,
    );
  }

  const pick = candidates[Math.abs(index) % candidates.length]!;
  const [repoRows, entryRows] = await Promise.all([
    db().select().from(repos).where(eq(repos.fullName, pick)).limit(1),
    db()
      .select()
      .from(trendingEntries)
      .where(eq(trendingEntries.fullName, pick))
      .orderBy(desc(trendingEntries.date))
      .limit(1),
  ]);
  const repo = repoRows[0];
  const entry = entryRows[0];

  const next = `<div class="p-actions">
    <a class="p-btn ghost" href="${href(token, { view: 'checkup', i: String(index + 1) })}">换一个</a>
    <a class="p-btn ghost" href="${href(token, { view: 'favorites' })}">回收藏</a>
  </div>`;

  if (repo === undefined) {
    return page(
      '仓库体检',
      token,
      'checkup',
      `${head('这个仓库还没入库', 'alert')}
       ${card(pick, empty('刚收藏的仓库可能还没抓取到；明天再看。'))}${next}`,
    );
  }

  const verdict =
    repo.stars >= 50000
      ? '大热门，生态成熟，适合直接采用'
      : repo.stars >= 10000
        ? '成熟项目，社区活跃，可以放心依赖'
        : repo.stars >= 1000
          ? '稳步成长，值得关注，注意维护频率'
          : '早期项目，采用前先看提交活跃度';
  const trend = entry
    ? `最近一次在榜 ${entry.date}，+${entry.starsDelta} 星${entry.isNew ? '（新上榜）' : ''}`
    : '最近没有上榜记录';

  const body = `<div class="p-kv">
    <div><dt>仓库</dt><dd>${escapeHtml(repo.fullName)}</dd></div>
    <div><dt>语言</dt><dd>${escapeHtml(repo.language ?? '未知')}</dd></div>
    <div><dt>星标</dt><dd>${escapeHtml(String(repo.stars))}</dd></div>
    <div><dt>榜单</dt><dd>${escapeHtml(trend)}</dd></div>
    <div><dt>结论</dt><dd>${escapeHtml(verdict)}</dd></div>
  </div>`;

  return page(
    '仓库体检',
    token,
    'checkup',
    `${head(verdict, 'happy', '这是从你收藏/跟踪里挑的一个仓库。')}
     ${card(pick, body)}${next}`,
  );
}

/** 收藏写失败时的统一中文文案（与聊天命令同一套语义）。 */
function favoriteError(kind: 'unbound' | 'expired'): string {
  return kind === 'unbound'
    ? '还没绑定 GitHub。点上面的「绑定 GitHub」授权一次即可。'
    : 'GitHub 授权已过期，点上面的「重新绑定」即可。';
}

/**
 * GitHub 绑定卡：面板里直接发起授权，不再要求用户回微信发「绑定」。
 * 只在未绑定/失效时生成一次性链接（写一条 10 分钟的 state）；已绑定只显示账号。
 */
async function githubBindingCard(
  userid: string,
  token: string,
  auth: BindingAuth,
): Promise<string> {
  if (auth.kind === 'ok') {
    return card(
      'GitHub 账号',
      `<div class="p-row-sub p-mb">已绑定 ${escapeHtml(auth.login ?? '（已授权）')}</div>
       <div class="p-actions">
         <form method="post" action="${href(token, { view: 'favorites' })}">
           <input type="hidden" name="action" value="sync-stars">
           <button class="p-btn ghost sm" type="submit">从 GitHub 同步收藏</button>
         </form>
         <form method="post" action="${href(token, { view: 'settings' })}">
           <input type="hidden" name="action" value="unbind-github">
           <button class="p-btn danger" type="submit">解除绑定</button>
         </form>
       </div>`,
    );
  }
  const label = auth.kind === 'unbound' ? '绑定 GitHub' : '重新绑定';
  const hint =
    auth.kind === 'unbound'
      ? '绑定后可以在面板里直接收藏，并同步到你的 GitHub star。'
      : 'GitHub 授权已过期，重新绑定即可恢复收藏。';
  try {
    const url = await buildAuthorizeUrl(userid, {
      returnPath: panelPath(token, { view: 'favorites' }),
    });
    return card(
      'GitHub 账号',
      `<div class="p-row-sub p-mb">${hint}</div>
       <a class="p-btn" href="${escapeHtml(url)}">${label}</a>`,
    );
  } catch (err) {
    // 授权链接生成失败（缺 GITHUB_CLIENT_ID、DB 异常）不该让整页 500。
    console.error('panel bind url failed:', err);
    return card(
      'GitHub 账号',
      `<div class="p-row-sub">${hint}暂时无法生成授权链接，请回微信发「绑定」。</div>`,
    );
  }
}

async function applyFavoriteAction(
  userid: string,
  action: 'favorite' | 'unfavorite',
  rawFullName: string,
): Promise<{ notice?: string; error?: string }> {
  const ref = parseRepoRef(rawFullName);
  if (ref === null) {
    return { error: '这个仓库名不对，应该是 owner/repo。' };
  }
  const fullName = `${ref.owner}/${ref.name}`;
  const auth = await loadBindingAuth(userid);
  if (auth.kind !== 'ok') {
    return { error: favoriteError(auth.kind) };
  }

  if (action === 'favorite') {
    const result = await favoriteRepo(userid, auth.token, fullName);
    if (result === 'auth_failed') {
      return { error: favoriteError('expired') };
    }
    if (result === 'sync_failed') {
      return { notice: `记下了：${fullName}。GitHub 没同步上，以后不会再推它。` };
    }
    return { notice: `收好了：${fullName}。GitHub 上也 star 了。` };
  }

  const result = await unfavoriteRepo(userid, auth.token, fullName);
  if (result === 'auth_failed') {
    return { error: favoriteError('expired') };
  }
  if (result === 'failed') {
    return { error: '没取消成功，稍后再试。' };
  }
  return { notice: `取消了：${fullName}。GitHub 上的 star 也撤了。` };
}

async function renderFavorites(
  userid: string,
  token: string,
  query: string,
  weather: Weather | null,
  notice?: string,
  error?: string,
): Promise<string> {
  const [favRows, binding] = await Promise.all([
    db()
      .select()
      .from(favorites)
      .where(eq(favorites.wecomUserid, userid)),
    loadBindingAuth(userid),
  ]);
  // 新收藏的排前面；createdAt 可能是 Date（PG timestamp 序列化）。
  const sorted = [...favRows].sort(
    (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime(),
  );
  const owned = new Set(sorted.map((row) => row.fullName.toLowerCase()));
  // 未绑定 GitHub 时收藏写不进来：机器人举牌子提示，而不是等用户点「取消」才发现。
  const mood: RobotMood = error
    ? 'alert'
    : notice
      ? 'happy'
      : binding.kind === 'ok'
        ? 'idle'
        : 'alert';

  const favList = sorted.length
    ? `<ul class="p-list">${sorted
        .map(
          (row) => `<li class="p-row">
          <div class="p-row-main">
            <a href="https://github.com/${escapeHtml(row.fullName)}" target="_blank" rel="noopener">${escapeHtml(row.fullName)}</a>
            <div class="p-row-sub">${row.starredOnGithub ? '已同步到 GitHub' : '仅本地收藏'}</div>
          </div>
          <form method="post" action="${href(token, { view: 'favorites' })}">
            <input type="hidden" name="action" value="unfavorite">
            <input type="hidden" name="fullName" value="${escapeHtml(row.fullName)}">
            <button class="p-btn danger" type="submit">取消</button>
          </form>
        </li>`,
        )
        .join('')}</ul>`
    : empty('这里还空着。搜一个仓库，点「收藏」；或者在简报里回「收藏 1」。');

  let searchHtml = '';
  if (query.trim() !== '') {
    const pattern = `%${query.trim()}%`;
    const results = await db()
      .select({
        fullName: repos.fullName,
        description: repos.description,
        stars: repos.stars,
      })
      .from(repos)
      .where(or(ilike(repos.fullName, pattern), ilike(repos.description, pattern)))
      .orderBy(desc(repos.stars))
      .limit(10);
    // 收藏后回到同一个搜索页，而不是把用户刚搜的结果清掉。
    const favoriteAction = href(token, {
      view: 'favorites',
      q: query,
    });
    searchHtml = results.length
      ? `<ul class="p-list">${results
          .map((row) => {
            const action = owned.has(row.fullName.toLowerCase())
              ? '<span class="p-badge ok">已收藏</span>'
              : `<form method="post" action="${favoriteAction}">
                  <input type="hidden" name="action" value="favorite">
                  <input type="hidden" name="fullName" value="${escapeHtml(row.fullName)}">
                  <button class="p-btn ghost sm" type="submit">收藏</button>
                </form>`;
            return `<li class="p-row">
              <div class="p-row-main">
                <a href="https://github.com/${escapeHtml(row.fullName)}" target="_blank" rel="noopener">${escapeHtml(row.fullName)}</a>
                <div class="p-row-sub">★${row.stars}${row.description ? ` · ${escapeHtml(row.description.slice(0, 70))}` : ''}</div>
              </div>
              ${action}
            </li>`;
          })
          .join('')}</ul>`
      : empty('没搜到。换个仓库名或关键词试试。');
  }

  return page(
    '收藏与搜索',
    token,
    'favorites',
    `${banner(notice, error)}
     ${viewHead(
       '收藏与搜索',
       binding.kind === 'ok' ? `${sorted.length} 个收藏` : '还没绑定 GitHub',
       weather,
       mood,
       'star',
       binding.kind === 'ok'
         ? '点「收藏」会同时 star 到你的 GitHub。'
         : '先绑定 GitHub，我才能帮你收藏。',
       { href: href(token, { view: 'checkup' }), label: '给一个仓库做体检' },
     )}
     ${await githubBindingCard(userid, token, binding)}
     ${card('我的收藏', favList)}
     <div class="p-actions">
       <a class="p-btn ghost" href="${href(token, { view: 'checkup' })}">给一个仓库做体检</a>
     </div>
     ${card(
       '搜一个仓库',
       `<form method="get" action="">
          <input type="hidden" name="t" value="${escapeHtml(token)}">
          <input type="hidden" name="view" value="favorites">
          <input class="p-input" name="q" value="${escapeHtml(query)}" placeholder="仓库名或关键词">
          <button class="p-btn block p-mt" type="submit">搜索</button>
        </form>
        ${searchHtml}`,
     )}`,
  );
}

async function renderMemory(
  userid: string,
  token: string,
  weather: Weather | null,
  notice?: string,
  error?: string,
): Promise<string> {
  const profile = await readProfile(userid);
  const facts = profile?.facts ?? [];
  const list = facts.length
    ? `<ul class="p-list">${facts
        .map(
          (fact, index) => `<li class="p-row">
          <span class="p-row-num">${index + 1}</span>
          <div class="p-row-main">${escapeHtml(fact)}</div>
          <form method="post" action="${href(token, { view: 'memory' })}">
            <input type="hidden" name="action" value="forget">
            <input type="hidden" name="term" value="${escapeHtml(fact)}">
            <button class="p-btn danger" type="submit">删除</button>
          </form>
        </li>`,
        )
        .join('')}</ul>`
    : empty('还没写过记忆。写一句你在做什么，我回答时会照着你的语境来。');

  return page(
    '我的记忆',
    token,
    'memory',
    `${banner(notice, error)}
     ${viewHead(
       '我的记忆',
       facts.length ? `${facts.length} 条记忆` : '还没记下任何背景',
       weather,
       error ? 'alert' : notice ? 'happy' : 'idle',
       'note',
       '这些背景只用来改进措辞，不会决定推什么。',
     )}
     ${card(`我的记忆（${facts.length}/${PROFILE_MAX_FACTS}）`, list)}
     ${card(
       '记一句',
       `<form method="post" action="${href(token, { view: 'memory' })}">
          <input type="hidden" name="action" value="remember">
          <label class="p-field">
            <span class="p-label">一句话背景</span>
            <input class="p-input" name="fact" placeholder="例如：我主要做 Agent 开发" required>
            <span class="p-hint">最多 ${PROFILE_MAX_FACTS} 条，每条 ${PROFILE_MAX_FACT_CHARS} 字；180 天未使用自动过期。</span>
          </label>
          <button class="p-btn block" type="submit">记住</button>
        </form>`,
     )}
     ${
       facts.length > 0
         ? card(
             '清空',
             `<form method="post" action="${href(token, { view: 'memory' })}">
                <input type="hidden" name="action" value="forget-all">
                <button class="p-btn danger" type="submit">清空全部记忆</button>
              </form>`,
           )
         : ''
     }`,
  );
}

/** 模型入口：一次点击进 set-key 表单页（15 分钟一次性 token）。 */
function modelEntryLink(userid: string): string {
  return `/api/set-key?t=${encodeURIComponent(signSetKeyToken(userid))}`;
}

/** 推送时间下拉：只给整点 / 半点（09:00–23:30），和定时器的 30 分钟粒度对齐。 */
function pushTimeOptions(current: string): string {
  const options: string[] = [];
  for (let minutes = 9 * 60; minutes <= 23 * 60 + 30; minutes += 30) {
    const value = `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(
      minutes % 60,
    ).padStart(2, '0')}`;
    options.push(
      `<option value="${value}"${value === current ? ' selected' : ''}>${value}</option>`,
    );
  }
  return options.join('');
}

async function renderSettings(
  userid: string,
  token: string,
  weather: Weather | null,
  notice?: string,
  error?: string,
): Promise<string> {
  const [sub, binding] = await Promise.all([
    readSubscriber(userid),
    loadBindingAuth(userid),
  ]);
  const llmModel = (sub as { llmModel?: string | null } | undefined)?.llmModel ?? null;
  const prefs = normalizePreferences(sub?.preferences ?? {});
  const languages = Array.isArray((sub?.preferences as { languages?: unknown })?.languages)
    ? (sub?.preferences as { languages: string[] }).languages.join(', ')
    : '';
  const keywords = Array.isArray((sub?.preferences as { keywords?: unknown })?.keywords)
    ? (sub?.preferences as { keywords: string[] }).keywords.join(', ')
    : '';
  const rawTopics = (sub?.preferences as { topics?: unknown } | undefined)?.topics;
  const selectedTopics = Array.isArray(rawTopics) ? rawTopics.map(String) : [];
  const topicChecks = DIRECTIONS.map(
    (direction) =>
      `<label class="p-check"><input type="checkbox" name="topics" value="${escapeHtml(direction.key)}"${
        selectedTopics.includes(direction.key) ? ' checked' : ''
      }> ${escapeHtml(direction.label)}</label>`,
  ).join('');
  const active = sub?.active ?? false;
  const rawWeatherCity = (
    sub?.preferences as { weatherCity?: unknown } | undefined
  )?.weatherCity;
  const weatherCity =
    typeof rawWeatherCity === 'string' ? rawWeatherCity : AUTO_CITY;
  const cityOptions = [
    `<option value="${AUTO_CITY}"${weatherCity === AUTO_CITY ? ' selected' : ''}>自动（按网络位置）</option>`,
    ...WEATHER_CITIES.map(
      (city) =>
        `<option value="${city.slug}"${weatherCity === city.slug ? ' selected' : ''}>${escapeHtml(city.name)}</option>`,
    ),
  ].join('');

  const status = `<div class="p-hero-top">
      <div>
        <div class="p-hero-label">推送状态</div>
        <div class="p-hero-time sm">${escapeHtml(prefs.pushTime)} · ${
          prefs.intervalDays > 1 ? `每 ${prefs.intervalDays} 天` : '每天'
        }</div>
        <div class="p-hero-sub">北京时间 · 热榜 ${prefs.digestCount} 条 · 机会 ${prefs.opportunityCount} 条</div>
      </div>
      ${statusBadge(sub !== undefined, active)}
    </div>
    <div class="p-actions">${subscriptionToggle(token, 'settings', sub !== undefined, active)}</div>`;

  return page(
    '订阅设置',
    token,
    'settings',
    `${banner(notice, error)}
     ${viewHead(
       '订阅设置',
       `${prefs.pushTime} · ${prefs.intervalDays > 1 ? `每 ${prefs.intervalDays} 天` : '每天'} · 热榜 ${prefs.digestCount} 条 · 机会 ${prefs.opportunityCount} 条`,
       weather,
       error ? 'alert' : notice ? 'happy' : 'idle',
       'gear',
       '改完记得点「保存设置」。',
     )}
     ${card('状态', status)}
     ${await githubBindingCard(userid, token, binding)}
     <form method="post" action="${href(token, { view: 'settings' })}">
      ${card(
        '推送',
        `<label class="p-field">
           <span class="p-label">推送时间（北京时间，整点 / 半点）</span>
           <select class="p-select" name="pushTime">${pushTimeOptions(prefs.pushTime)}</select>
         </label>
         <label class="p-field">
           <span class="p-label">热榜条数（1–8）</span>
           <input class="p-input" name="digestCount" value="${String(prefs.digestCount)}" inputmode="numeric">
         </label>
         <label class="p-field">
           <span class="p-label">机会条数（0–3，0 = 不推）</span>
           <input class="p-input" name="opportunityCount" value="${String(prefs.opportunityCount)}" inputmode="numeric">
           <span class="p-hint">企微一条消息最多 8 条：机会 + 热榜 + 1 个面板入口；热榜实际条数 = min(你选的, 7 − 机会)。</span>
         </label>
         <label class="p-field">
           <span class="p-label">推送间隔（1–30 天）</span>
           <input class="p-input" name="intervalDays" value="${String(prefs.intervalDays)}" inputmode="numeric">
         </label>`,
      )}
      ${card(
        '偏好',
        `<div class="p-hint p-mb">机会（联想仓库）明天按新口味生成；今天已生成的不重算，避免临推送前现算变慢。热榜的方向 / 语言 / 关键词筛选即时生效，推送时间与条数也即时生效。</div>
         <div class="p-field">
           <span class="p-label">关注方向（可多选，不选 = 全部）</span>
           <div class="p-checks">${topicChecks}</div>
         </div>
         <label class="p-field">
           <span class="p-label">语言（逗号分隔，留空为全部）</span>
           <input class="p-input" name="languages" value="${escapeHtml(languages)}" placeholder="python, rust">
         </label>
         <label class="p-field">
           <span class="p-label">关键词（逗号分隔，留空为不限制）</span>
           <input class="p-input" name="keywords" value="${escapeHtml(keywords)}" placeholder="ai, agent">
         </label>
         <label class="p-field">
           <span class="p-label">天气城市</span>
           <select class="p-select" name="weatherCity">${cityOptions}</select>
           <span class="p-hint">自动只到城市级；不准时手动选一个。</span>
         </label>`,
      )}
      ${card('保存', '<button class="p-btn block" type="submit">保存设置</button>')}
     </form>
     ${card(
       'AI Key',
       llmModel
         ? `<div class="p-row-sub p-mb">已配置：${escapeHtml(llmModel)}。互动使用你自己的额度；Key 加密存储，可随时删除。</div>
            <div class="p-actions">
              <a class="p-btn ghost" href="${escapeHtml(modelEntryLink(userid))}">更换</a>
              <form method="post" action="${href(token, { view: 'settings' })}">
                <input type="hidden" name="action" value="clear-llm">
                <button class="p-btn danger" type="submit">删除我的 AI Key</button>
              </form>
            </div>`
         : `<div class="p-row-sub p-mb">互动里的中文简介可以用你自己的 AI Key，不占用运营方额度。</div>
            <a class="p-btn ghost" href="${escapeHtml(modelEntryLink(userid))}">配置我的 AI Key</a>`,
     )}
     ${card(
       '面板链接',
       `<div class="p-row-sub p-mb">链接可被转发，重置后旧链接立即失效。</div>
        <form method="post" action="${href(token, { view: 'settings' })}">
          <input type="hidden" name="action" value="reset">
          <button class="p-btn danger" type="submit">重置面板链接</button>
        </form>`,
     )}
     ${card(
       '关于',
       `<div class="p-row-sub p-mb">${BRAND.name} · 非 GitHub 官方产品</div>
        <a class="p-repo-btn" href="${escapeHtml(BRAND.repoUrl)}" target="_blank" rel="noopener" aria-label="GitHub 仓库" title="GitHub 仓库"><span class="p-repo-btn-glyph">${GITHUB_MARK_SVG}</span></a>`,
     )}`,
  );
}

function splitList(value: string): string[] {
  return value
    .split(/[,，、\s]+/)
    .map((item) => item.trim().toLowerCase())
    .filter(Boolean);
}

interface ActionOutcome {
  notice?: string;
  error?: string;
}

/** 机会视图：读共享池 + 本地信号，面板里最多展示 6 条机会。 */
async function renderOpportunities(
  userid: string,
  token: string,
  weather: Weather | null,
  notice?: string,
  error?: string,
): Promise<string> {
  const now = new Date();
  const [pool, sub, taste, hidden] = await Promise.all([
    readLatestOpportunityPool(now),
    readSubscriber(userid),
    loadUserSignals(userid, now),
    readHiddenOpportunities(userid),
  ]);
  if (!pool) {
    return page(
      '机会',
      token,
      'opportunities',
      `${banner(notice, error)}
       ${viewHead(
         '机会',
         '今天的机会池还没准备好',
         weather,
         'sleepy',
         'search',
         '每天构建一次共享池；晚点再回来看看。',
         { href: href(token, { view: 'overview' }), label: '返回总览' },
       )}
       ${empty('机会池还没准备好。')}`,
    );
  }

  const prefs = normalizePreferences(sub?.preferences ?? {});
  const items = rankOpportunities(
    pool.items,
    {
      languages: prefs.languages,
      topics: prefs.topics,
      keywords: prefs.keywords,
      languageBoost: taste.languageBoost,
      topicBoost: taste.topicBoost,
      favoriteRepos: taste.starred,
      trackedRepos: new Set(),
      hidden,
      shown: new Set(),
    },
    { limit: 6, contribute: 4, research: 2 },
  );
  const cards = renderOpportunityCards(items, token);

  return page(
    '机会',
    token,
    'opportunities',
    `${banner(notice, error)}
     ${viewHead(
       '机会',
       items.length > 0
         ? `${items.length} 条机会`
         : '今天没有通过质量门槛的机会',
       weather,
       error ? 'alert' : notice ? 'happy' : 'idle',
       'search',
       '每天一次共享池；隐藏/追踪/收藏都会即时生效。',
       { href: href(token, { view: 'overview' }), label: '返回总览' },
     )}
     ${cards || empty('今天没有通过质量门槛的机会，明天再看。')}`,
  );
}

/** 面板里的所有写操作：与聊天命令共用服务层，这里只做输入校验与文案映射。 */
async function applyAction(
  userid: string,
  view: string,
  fields: Record<string, string>,
): Promise<ActionOutcome> {
  // 账号/凭据的生命周期动作：任何视图都能触发，优先级最高。
  if (fields.action === 'clear-llm') {
    await clearUserLlm(userid);
    return { notice: '已删除你的 AI Key，互动回到规则模式。' };
  }
  if (fields.action === 'unbind-github') {
    await clearGithubBinding(userid);
    return { notice: '已解除 GitHub 绑定。收藏仍保留在本地。' };
  }
  if (fields.action === 'sync-stars') {
    const auth = await loadBindingAuth(userid);
    if (auth.kind !== 'ok') {
      return { error: '先绑定 GitHub，再从 GitHub 同步。' };
    }
    const imported = await importGithubStars(userid, auth.token, auth.login ?? '');
    return imported > 0
      ? { notice: `从 GitHub 同步了 ${imported} 个收藏。` }
      : { error: '没有同步到收藏（可能是 star 列表为空或 GitHub 暂时不可用）。' };
  }

  if (view === 'tracking') {
    if (fields.action === 'track') {
      const result = await addTrackedRepo(userid, fields.repo ?? '');
      if (result.ok) {
        return {
          notice: `跟上了：${result.displayName}（★${result.stars}）。有 release 或 star 加速时我会说一声。`,
        };
      }
      return {
        error:
          result.reason === 'usage'
            ? '用法：owner/repo 或 GitHub 链接'
            : result.reason === 'limit'
              ? '最多 10 个。先取消一个。'
              : '这个仓库暂时读不到，等下再试。',
      };
    }
    if (fields.action === 'untrack') {
      await removeTracked(userid, fields.identifier ?? '');
      return { notice: '不跟了。' };
    }
  }

  if (view === 'favorites' && (fields.action === 'favorite' || fields.action === 'unfavorite')) {
    return applyFavoriteAction(
      userid,
      fields.action,
      fields.fullName ?? '',
    );
  }

  if (view === 'memory') {
    if (fields.action === 'remember') {
      const status = await rememberFact(userid, fields.fact ?? '');
      if (status === 'added') return { notice: '记住了。' };
      if (status === 'duplicate') return { notice: '这条已经记过了。' };
      if (status === 'full') {
        return { error: `记忆满了（${PROFILE_MAX_FACTS} 条）。先删一条。` };
      }
      return { error: '没写进去，稍后再试。' };
    }
    if (fields.action === 'forget') {
      const term = (fields.term ?? '').trim();
      if (term === '') return { error: '要删哪一条？' };
      const removed = await forgetFacts(userid, term);
      return removed.length > 0
        ? { notice: `删了：${removed.join('；')}` }
        : { error: '没找到匹配的记忆。' };
    }
    if (fields.action === 'forget-all') {
      const ok = await forgetAll(userid);
      return ok ? { notice: '清空了。' } : { error: '没清掉，稍后再试。' };
    }
  }

  if (view === 'overview' || view === 'settings') {
    if (fields.action === 'unsubscribe') {
      await mergePreferences(userid, {}, { active: false });
      return { notice: '先安静几天。收藏和跟踪都还在。' };
    }
    if (fields.action === 'resubscribe') {
      await mergePreferences(userid, {}, { active: true });
      // 推送时间可能刚改过（暂停期间也能改），提示必须跟着用户设置走，不能写死 9 点。
      const sub = await readSubscriber(userid);
      const { pushTime } = normalizePreferences(sub?.preferences ?? {});
      return { notice: `好，已恢复推送。下次 ${pushTime} 见。` };
    }
  }

  if (view === 'opportunities') {
    if (fields.action === 'opp-hide') {
      const id = (fields.id ?? '').trim();
      if (id === '') return { error: '参数缺失。' };
      await hideOpportunity(userid, id);
      return { notice: '已隐藏，之后不会再出现。' };
    }
    if (fields.action === 'opp-track') {
      const result = await addTrackedRepo(userid, fields.repo ?? '');
      if (result.ok) {
        return { notice: `跟上了：${result.displayName}。` };
      }
      return {
        error:
          result.reason === 'usage'
            ? '用法：owner/repo'
            : result.reason === 'limit'
              ? '最多 10 个。先取消一个。'
              : '这个仓库暂时读不到，等下再试。',
      };
    }
    if (fields.action === 'opp-favorite') {
      return applyFavoriteAction(userid, 'favorite', fields.fullName ?? '');
    }
  }

  return {};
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

/**
 * 新设备等待本人确认的页面。
 *
 * 不渲染任何个人数据；只显示一个服务端生成的编号和设备描述。页面每 5 秒
 * 轮询一次状态，确认后整页重载进入面板，被拒绝/过期则回推广页。
 * 轮询 10 分钟自动停（和 pending 的 TTL 一致），避免永远挂着。
 */
function waitingPage(token: string, code: string, platform: string): string {
  const endpoint = `/api/panel?view=approval-status&t=${encodeURIComponent(token)}`;
  const script = `<script>
(function(){
  var timer=setInterval(function(){
    fetch('${endpoint}',{cache:'no-store'})
      .then(function(r){return r.json();})
      .then(function(d){
        var st=document.getElementById('wait-status');
        if(d.status==='approved'){
          clearInterval(timer);
          if(st) st.textContent='已通过，正在进入…';
          setTimeout(function(){location.reload();},300);
        }else if(d.status==='denied'||d.status==='expired'){
          clearInterval(timer);
          if(st) st.textContent='确认已过期';
          setTimeout(function(){location.replace('/api/join?from=panel');},500);
        }
      })
      .catch(function(){});
  },5000);
  setTimeout(function(){clearInterval(timer);},600000);
})();
</script>`;
  return mobileDocument({
    title: '等待面板主人确认',
    body: [
      '<div class="notice">',
      '<h1>等待面板主人确认</h1>',
      `<div>已向面板主人的微信发送确认消息（编号 <b>${escapeHtml(code)}</b>）。</div>`,
      `<div class="form-note">设备：${escapeHtml(platform)}。面板主人回复「允许 ${escapeHtml(code)}」后，这台设备会直接进入。</div>`,
      '<div class="form-note" id="wait-status">等待确认…</div>',
      '<a class="wide link" href="/api/join?from=panel">这不是我的面板？了解 Pulse →</a>',
      '</div>',
    ].join(''),
    script,
  });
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

  // 设备准入：已绑定 / 已确认的设备直接放行；新设备发起本人确认；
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
  if (access.kind === 'throttled') {
    sendMobileNotice(res, 429, '请求太频繁', '刚发过一条确认消息，等一分钟再刷新。');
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
    // 只有新铸的 sid 才写预会话 Cookie。已有 Cookie 的访客（比如自己也用面板的人
    // 打开别人的转发链接）不能被 10 分钟的 Max-Age 缩短原本 90 天的设备凭证。
    if (!hasSidCookie) res.setHeader('set-cookie', access.setCookie);
    sendHtml(res, 200, waitingPage(token, access.code, access.platform));
    return;
  }
  // 放行：总是续期 90 天设备 Cookie。
  res.setHeader('set-cookie', access.setCookie);

  // 旧面板已下线：GET 一律 301 到 H5 对应 Tab。
  // 企微里发出去的链接、用户收藏的书签都还指着这些 view，落进那套桌面布局
  // 会让人以为打开了另一个产品。POST 不跳——旧页面里的表单可能还在别人手上，
  // 让它按老路径把动作做完，比半路 301 丢参数安全。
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
          // 移动端表单没有「关注方向」字段。这里若无条件传 topics: []
          // 用户改一次推送时间就把口味清空了，所以只在字段真的提交上来时覆盖。
          const topicsSubmitted = fieldsAll.topics;
          await mergePreferences(userid, {
            pushTime,
            digestCount,
            opportunityCount,
            intervalDays,
            ...(topicsSubmitted === undefined
              ? {}
              : { topics: topicsSubmitted.map(String) }),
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
        if (action === 'clear-llm') {
          await clearUserLlm(userid);
          json(200, true, '已删除你的 AI Key，互动回到默认模式。');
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

  // 30 秒短缓存：同一页面连点/返回直接回 HTML，连天气和 DB 都不用碰。
  // 带查询参数的视图（搜索 q、历史 date）不缓存。
  const noQuery =
    queryParam(req, 'q') === '' &&
    queryParam(req, 'date') === '' &&
    queryParam(req, 'i') === '';
  const cacheable = method === 'GET' && noQuery;
  // 缓存里嵌着本轮 token 的站内链接，token 又是按设备绑定的——
  // 同一用户的两台设备必须各用各的缓存，否则会拿到对方 token 的链接。
  const cacheScope = panelCacheScope(token);
  const dirty = cacheable ? await readPanelDirty(userid) : '';
  if (cacheable) {
    const hit = await readPanelHtml(userid, parsed.version, cacheScope, view, dirty);
    if (hit !== null) {
      res.setHeader('x-panel-cache', 'hit');
      sendHtml(res, 200, hit);
      return;
    }
  }

  // 每次请求只取一次天气（服务层按城市缓存 3 小时），所有视图共用。
  const weather = await weatherForPanel(userid, req.headers);
  const fields = method === 'POST' ? readBodyFields(req.body) : {};
  const fieldsAll = method === 'POST' ? readBodyFieldsAll(req.body) : {};
  let notice: string | undefined;
  let error: string | undefined;

  const sendView = async (html: string): Promise<void> => {
    if (cacheable) {
      await writePanelHtml(userid, parsed.version, cacheScope, view, dirty, html);
    }
    res.setHeader('x-panel-cache', cacheable ? 'miss' : 'off');
    sendHtml(res, 200, html);
  };

  if (method === 'POST' && view === 'settings' && fields.action === 'reset') {
    const version = await bumpPanelVersion(userid);
    const newToken = signPanelToken(userid, version);
    const link = `${resolveBaseUrl(req.headers)}/api/panel?t=${encodeURIComponent(newToken)}`;
    sendHtml(
      res,
      200,
      page(
        '链接已重置',
        newToken,
        'overview',
        card(
          '新链接好了，旧的已经失效',
          `<div class="p-row-sub p-break"><a href="${escapeHtml(link)}">${escapeHtml(link)}</a></div>`,
        ),
      ),
    );
    return;
  }

  if (method === 'POST' && view === 'settings' && fields.action === undefined) {
    const pushTime = (fields.pushTime ?? '').trim();
    const digestCount = Number(fields.digestCount);
    const opportunityCount = Number(fields.opportunityCount);
    const intervalDays = Number(fields.intervalDays);
    const validation =
      !PUSH_TIME_RE.test(pushTime) || normalizePushTime(pushTime) !== pushTime
        ? '推送时间只能选整点或半点（09:00–23:30）'
        : !Number.isInteger(digestCount) || digestCount < 1 || digestCount > 8
          ? '热榜条数需为 1–8 的整数'
          : !Number.isInteger(opportunityCount) ||
              opportunityCount < 0 ||
              opportunityCount > MAX_OPPORTUNITY_COUNT
            ? `机会条数需为 0–${MAX_OPPORTUNITY_COUNT} 的整数`
            : !Number.isInteger(intervalDays) || intervalDays < 1 || intervalDays > 30
              ? '间隔需为 1–30 的整数'
              : null;
    if (validation !== null) {
      sendHtml(res, 400, await renderSettings(userid, token, null, undefined, validation));
      return;
    }
    const weatherCityRaw = (fields.weatherCity ?? AUTO_CITY).trim();
    const weatherCity =
      cityBySlug(weatherCityRaw) === null ? AUTO_CITY : weatherCityRaw;
    await mergePreferences(userid, {
      pushTime,
      digestCount,
      opportunityCount,
      intervalDays,
      topics: (fieldsAll.topics ?? []).map(String),
      languages: splitList(fields.languages ?? ''),
      keywords: splitList(fields.keywords ?? ''),
      weatherCity,
    });
    notice = '改好了：推送时间与条数已生效；热榜筛选即时生效，机会明天按新口味生成。';
  } else if (method === 'POST') {
    const outcome = await applyAction(userid, view, fields);    notice = outcome.notice;
    error = outcome.error;
  }

  // 写操作后立刻让所有缓存页面失效（键里带 dirty，下一次 GET 必回源）。
  if (method === 'POST') await bumpPanelDirty(userid);

  // 所有视图共用同一个天气结果（服务层 3 小时缓存），不再退化成云。
  if (view === 'tracking') {
    await sendView(await renderTracking(userid, token, weather, notice, error));
    return;
  }
  if (view === 'history') {
    await sendView(await renderHistory(userid, token, queryParam(req, 'date'), weather));
    return;
  }
  if (view === 'favorites') {
    await sendView(await renderFavorites(userid, token, queryParam(req, 'q'), weather, notice, error));
    return;
  }
  if (view === 'memory') {
    await sendView(await renderMemory(userid, token, weather, notice, error));
    return;
  }
  if (view === 'checkup') {
    const index = Number(queryParam(req, 'i'));
    await sendView(await renderCheckup(userid, token, weather, Number.isFinite(index) ? index : 0));
    return;
  }
  if (view === 'opportunities') {
    await sendView(await renderOpportunities(userid, token, weather, notice, error));
    return;
  }
  if (view === 'settings') {
    await sendView(await renderSettings(userid, token, weather, notice, error));
    return;
  }
  await sendView(await renderOverview(userid, token, weather, notice, error));
}
