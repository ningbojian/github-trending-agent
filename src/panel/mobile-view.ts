import { waitUntil } from '@vercel/functions';
import { readAssociationArchives, ASSOCIATION_ARCHIVE_DAYS } from '../agent/association-archive.js';
import { DIRECTIONS } from '../agent/directions.js';
import { normalizePreferences } from '../agent/preferences.js';
import { readSubscription } from '../agent/subscription-store.js';
import { shanghaiToday } from '../agent/time.js';
import { PRESETS, TIER_LABELS, TIER_LABELS_EN, type LlmPreset } from '../agent/user-llm.js';
import { escapeHtml } from '../http/html.js';
import { buildAuthorizeUrl } from '../github/oauth.js';
import { loadBindingAuth } from '../github/stars.js';
import { displayRepoName } from '../shared/repo-display.js';
import { shortStars } from '../shared/news.js';
import { cleanStoryDescription, htmlToText } from '../shared/html-text.js';
import {
  associationRuleReason,
  associationRuleReasonEn,
  isGenericAssociationReason,
  splitAssociationCard,
} from '../shared/association-card.js';
import { looksChinese } from '../agent/repo-summary.js';
import { pixelIcon, plantIcon } from './pixel-icons.js';
import { signPixelRepo } from './pixel-sign.js';
import { githubCatFooterH5 } from './github-cat.js';
import { readSentDigests, type SentDigest } from '../agent/sent-digest.js';
import { readShuffleGate } from './opportunity-shuffle.js';
import { buildClickLink } from './click.js';
import { ensureDailyDraw, readTarotCollection } from '../tarot/draw.js';
import { readGrowth } from './growth.js';
import {
  tarotBlock,
  tarotCollectionBlock,
  tarotJoinQr,
  tarotScript,
} from './tarot-view.js';
import {
  favoriteNames,
  ensureRepoMeta,
  enrichSentDigests,
  backfillFavoriteMeta,
  mobileAccount,
  mobileArchiveSummaries,
  mobileFavorites,
  mobileFeedback,
  mobileObservation,
  mobileTrending,
  mobileWeeklyReads,
  translateArchiveSummaries,
  TRENDING_PAGE_SIZE,
  type MobileObservation,
  type MobileReadingItem,
  type MobileRepo,
} from './mobile-data.js';
import { mobileDocument } from './mobile-shell.js';
import { DIRECTION_LABELS_EN, tx, type UiLang } from './lang.js';
import type { ShareMeta } from './share-meta.js';
import { brandAvatarPath, brandAvatarUrl } from './brand-avatar.js';
import type { FeedbackKind } from '../agent/taste.js';

/**
 * 移动端面板：机会/热榜/收藏/我的 四 Tab，浅色像素语言。
 *
 * 机会页顶部是今日塔罗：每天三张、翻开收进「我的」集卡；下面是机会卡。
 *
 * 条数有两套逻辑，刻意分开：
 * - 推送：企业微信一条 news 最多 8 篇，digestCount 封顶 8（见 preferences.ts）；
 * - 页面：不封顶。默认先露 3 / 10 条，剩下的「展开」看，不让 8 这个数字限制阅读。
 */

/** 机会页每天先露几张卡，剩下的折叠。 */
const OPP_HEAD = 3;

function tabs(current: string, token: string, lang: UiLang): string {
  const items: Array<[string, string, string]> = [
    ['opportunity', tx(lang, '机会', 'For you'), 'gem'],
    ['trending', tx(lang, '热榜', 'Trending'), 'fire'],
    ['favorites', tx(lang, '收藏', 'Saved'), 'starFill'],
    ['account', tx(lang, '我的', 'Me'), 'person'],
  ];
  return `<div class="tabs">${items
    .map(([key, label, icon]) => {
      const url = `/api/panel?view=mobile&tab=${key}&t=${encodeURIComponent(token)}`;
      return `<a class="tab ${current === key ? 'on' : ''}" href="${escapeHtml(url)}">${pixelIcon(icon)}<span class="txt">${label}</span></a>`;
    })
    .join('')}</div>`;
}

interface CardCtx {
  userid: string;
  token: string;
  baseUrl: string;
  /** 当前界面语言；卡片里的按钮、理由、空态都靠它取词。 */
  lang: UiLang;
  /** 已收藏的 fullName（小写），决定按钮显示「收藏」还是「取消收藏」。 */
  favorited: Set<string>;
  /** 机会卡红心状态：仓库名小写 → like/dislike（只认单仓库反馈）。 */
  feedback: Map<string, FeedbackKind>;
}

interface CardOpts {
  /**
   * 「为什么推给你」：机会卡是推荐理由，热榜卡是上榜事实。
   * 放在仓库名和简介之间，替代原来的语言/主题标签。
   */
  reason?: string;
  /** 口味反馈按钮：只有机会页有。 */
  feedback?: boolean;
  /** 不感兴趣时是否允许收起；默认 true。 */
  collapsible?: boolean;
  /** 星数已确认（包括真实的 0 星）：收藏页补拉成功后连 ★ 0 也显示。 */
  showZeroStars?: boolean;
}

/**
 * 收藏按钮：两种状态（已收藏 / 未收藏）的图标和文案**一起**渲进 DOM，靠 `.on` 切。
 *
 * 早先只渲当前状态，点完由前端改 `textContent`——文字翻回「收藏」了，星星还是实心黄星，
 * 按钮自己在说两件事。现在前端只翻 class，图标和文字永远同进同退，也不用再拼字符串。
 */
function favButton(faved: boolean, lang: UiLang): string {
  return `<button type="submit" class="pix-btn${faved ? ' on' : ''}">
      <span class="fav-yes">${pixelIcon('starFill', 12)}<span>${tx(lang, '取消收藏', 'Unsave')}</span></span>
      <span class="fav-no">${pixelIcon('star', 12)}<span>${tx(lang, '收藏', 'Save')}</span></span>
    </button>`;
}

/**
 * 心形按钮：静止态是空心，点下去才点亮。
 *
 * 图标是状态不是动作说明：感兴趣 → 红实心，不感兴趣 → 灰裂心；
 * 文案不动（「感兴趣 / 不感兴趣」），避免点亮时按钮宽度跳一下。
 * 两套图标都渲进 DOM，前端只翻 `.on`——和收藏按钮同一套做法。
 */
function heartButton(kind: FeedbackKind, active: boolean, lang: UiLang): string {
  const label =
    kind === 'like' ? tx(lang, '感兴趣', 'Interested') : tx(lang, '不感兴趣', 'Not for me');
  const onIcon = kind === 'like' ? 'heartFill' : 'heartBroken';
  return `<button type="submit" class="pix-btn heart-btn ${kind}-btn${active ? ' on' : ''}">
      <span class="heart-on">${pixelIcon(onIcon, 12)}<span>${escapeHtml(label)}</span></span>
      <span class="heart-off">${pixelIcon('heart', 12)}<span>${escapeHtml(label)}</span></span>
    </button>`;
}

const CJK_CHAR = /[㐀-䶿一-鿿豈-﫿]/;

/**
 * 英文界面只取第一条真的不含中文的文本：GitHub 原描述本身是中文时宁可留空
 * （卡片退回仓库名当标题），也不能把中文混进英文页。
 */
function englishText(...candidates: Array<string | null | undefined>): string {
  for (const candidate of candidates) {
    const text = candidate?.trim() ?? '';
    if (text !== '' && !CJK_CHAR.test(text)) return text;
  }
  return '';
}

/**
 * 卡片信息层级（方案 B）：仓库名缩进首行元信息，中文简介升为标题。
 *
 * 名字仍然是身份锚点（搜索、记忆、收藏指令都靠它），但不再独占一行；
 * 两行简介的卡片从 134px 降到 115px，且所有卡片高度一致。
 * 没有简介时退回「名字当标题」——否则卡片只剩一行 12px 小字，认不出来。
 */
function repoCard(
  repo: MobileRepo,
  allNames: string[],
  ctx: CardCtx,
  opts: CardOpts = {},
): string {
  // 配图取「主人头像」像素化：OG 卡片降采样后只剩一块底色和糊掉的字。
  // s= 是服务端签名，端点没 token 可校验，只能靠它挡住「任意仓库名都替你拉图」。
  // v= 是缓存击穿用的版本号：改了像素化参数一定要 +1，否则 CDN 会把旧图留 7 天。
  const ogUrl = `/api/panel?view=og-pixel&repo=${encodeURIComponent(repo.fullName)}&s=${signPixelRepo(repo.fullName)}&v=4`;
  const shown = displayRepoName(repo.fullName, allNames);
  // 卡片点击走短链：记 repo_clicks，行为画像才有信号（直接跳 GitHub 等于白点）
  const clickUrl = buildClickLink(ctx.baseUrl, ctx.userid, repo.fullName);
  const faved = ctx.favorited.has(repo.fullName.toLowerCase());
  // 红心只表示「点过没有」，不表示这个仓库本身好不好；收起也只是一种视觉状态。
  const kind = opts.feedback ? (ctx.feedback.get(repo.fullName.toLowerCase()) ?? null) : null;
  const collapsible = opts.collapsible !== false;
  // 公开页/邮件/面板详情优先用两句推荐；旧快照没有 long 时回退 28 字 summary。
  // 英文界面用 GitHub 原文，任何候选里只要含中文就跳过，绝不把中文当英文显示。
  const description =
    ctx.lang === 'en'
      ? englishText(repo.descriptionEn, repo.longDescriptionEn, repo.description)
      : repo.longDescription?.trim() || repo.description?.trim() || '';
  // 「适合谁」是模型生成的中文短句，没有英文版；英文界面整行不显示，
  // 而不是把中文硬塞进去。
  const fit = ctx.lang === 'en' ? '' : repo.fitFor?.trim() ?? '';
  // 右上角不再挂语言/主题标签：语言对「为什么推给我」没有解释力，
  // 主题又太粗。改成一行理由/上榜事实，用户一眼知道这条跟自己有什么关系。
  const reasonLine =
    opts.reason !== undefined && opts.reason.trim() !== ''
      ? `<div class="reason-line">${escapeHtml(opts.reason.trim())}</div>`
      : '';
  // 首行：仓库名（身份） + 星标（热度）。
  // 名字 flex:1 + 省略号：长名字不会把星标挤出去，完整名在 title 属性里。
  const name = description !== ''
    ? `<span class="repo-name" title="${escapeHtml(repo.fullName)}">${escapeHtml(shown)}</span>`
    : '';
  const headline = description !== ''
    ? `<div class="headline">${escapeHtml(description)}</div>`
    : `<div class="headline">${escapeHtml(shown)}</div>`;
  // 「适合谁」比语言标签更贴决策前一秒的问题；单独一行，不挤进 topline，
  // 否则窄屏下名字、语言、适合谁三样一起抢宽度，全都会被截断。
  const fitLine = fit !== ''
    ? `<div class="fit-line"><span class="tag fit">${tx(ctx.lang, '适合：', 'Good for: ')}${escapeHtml(fit)}</span></div>`
    : '';
  const starMeta =
    repo.stars > 0 || opts.showZeroStars === true
      ? `<div class="meta"><span>★ ${repo.stars.toLocaleString()}</span></div>`
      : '';
  const topline = `<div class="topline">${name}${starMeta}</div>`;
  // 收起态：只留一行「已收起 · 展开」，仓库名还在，用户知道藏的是谁。
  // 整行是按钮，点一下就地展开——不撤反馈信号，也不发请求。
  const stub = opts.feedback
    ? `<button type="button" class="card-stub" aria-label="${tx(ctx.lang, '展开已收起的卡片', 'Expand collapsed card')}">
        ${pixelIcon('heartBroken', 12)}
        <span class="stub-name">${escapeHtml(shown)}</span>
        <span class="stub-note">${tx(ctx.lang, '已收起', 'Collapsed')}</span>
        <span class="stub-expand">${tx(ctx.lang, '展开', 'Expand')}</span>
      </button>`
    : '';
  return `<div class="card${kind === 'dislike' && collapsible ? ' is-collapsed' : ''}" data-feedback="${kind ?? ''}" data-collapsible="${collapsible ? 'true' : 'false'}">
    ${stub}
    <div class="card-full">
      <a class="card-main" href="${escapeHtml(clickUrl)}" target="_self">
        <div class="body">
          ${topline}
          ${reasonLine}
          ${headline}
          ${fitLine}
        </div>
        <img class="anchor" src="${ogUrl}" alt="" width="60" height="60" loading="lazy" decoding="async">
      </a>
      <div class="card-actions">
        <form class="fav-form" data-repo="${escapeHtml(repo.fullName)}" data-action="${faved ? 'unfavorite' : 'favorite'}">
          ${favButton(faved, ctx.lang)}
        </form>
        ${opts.feedback
          ? `<form class="fav-form" data-repo="${escapeHtml(repo.fullName)}" data-action="like">
          ${heartButton('like', kind === 'like', ctx.lang)}
        </form>
        <form class="fav-form" data-repo="${escapeHtml(repo.fullName)}" data-action="dislike">
          ${heartButton('dislike', kind === 'dislike', ctx.lang)}
        </form>`
          : ''}
      </div>
    </div>
  </div>`;
}

/** 前面的照常显示，其余折进一个可展开块（不用二次请求，纯前端展开）。 */
function folded(cards: string[], head: number, foldId: string, lang: UiLang): string {
  if (cards.length <= head) return cards.join('');
  const rest = cards.slice(head).join('');
  return `${cards.slice(0, head).join('')}
    <div class="fold" id="${foldId}">${rest}</div>
    <button type="button" class="more-btn" data-fold="${foldId}" data-rest="${cards.length - head}">${tx(
      lang,
      `展开其余 ${cards.length - head} 个 ↓`,
      `Show ${cards.length - head} more ↓`,
    )}</button>`;
}

/** 机会页：顶部塔罗 + 今日机会（可折叠）+ 按日期往下堆的归档。 */
async function opportunityView(userid: string, token: string, ctx: CardCtx): Promise<string> {
  // 窗口和归档 TTL (14 天) 对齐：读 7 天等于白丢一半历史机会。
  const archives = await readAssociationArchives(userid, ASSOCIATION_ARCHIVE_DAYS);
  // 每日塔罗：确定性抽牌，读档优先；读不到也会现抽一副，不挡页面。
  const [tarotDay, tarotCol] = await Promise.all([
    ensureDailyDraw(userid),
    readTarotCollection(userid),
  ]);
  const allNames = archives.flatMap((a) => a.candidates.map((c) => c.fullName));
  const today = shanghaiToday();
  const allCandidates = archives.flatMap((archive) =>
    archive.candidates.map((candidate) => ({ ...candidate, date: archive.date })),
  );

  // ---- 中文简介 ---------------------------------------------------------
  // 新归档在构建联想时已带 summaryZh；旧归档只读一次 `repo-zh` 缓存。
  // 都没有时用中文占位（绝不把英文原文当中文显示），并在后台补翻。
  const backfill = await mobileArchiveSummaries([
    ...new Set(allCandidates.map((c) => c.fullName)),
  ]);
  const rawDescriptionOf = (description: string | null): string =>
    splitAssociationCard(description).cardDescription ?? '';
  const zhFor = (candidate: {
    fullName: string;
    description: string | null;
    summaryZh?: string;
    matchedTheme: string;
  }): string => {
    const own = (candidate.summaryZh ?? '').trim();
    if (own !== '' && looksChinese(own)) return own;
    const cached = (backfill.get(candidate.fullName.toLowerCase()) ?? '').trim();
    if (cached !== '' && looksChinese(cached)) return cached;
    const raw = rawDescriptionOf(candidate.description);
    if (raw === '' || !looksChinese(raw)) return '';
    return raw;
  };
  // 英文界面只用归档里的 GitHub 原文（由 descriptionEn 传入）；原文本身是中文时
  // 由 repoCard 的英文过滤器丢弃，退回仓库名当标题，不把中文混进英文页。
  const descriptionFor = (candidate: {
    fullName: string;
    description: string | null;
    summaryZh?: string;
    matchedTheme: string;
  }): string => (ctx.lang === 'en' ? '' : zhFor(candidate));
  // 「为什么推给你」：模型写的具体理由优先；旧规则层的「与你的关注「X」相关」
  // 所有卡片一个样，读到就按候选自己的语言/话题/星数重算。
  const reasonFor = (candidate: {
    fullName: string;
    description: string | null;
    matchedTheme: string;
    language?: string | null;
    topics?: string[];
    stars?: number;
  }): string => {
    const raw = splitAssociationCard(candidate.description).reason?.trim() ?? '';
    if (ctx.lang === 'zh') {
      if (raw !== '' && looksChinese(raw) && !isGenericAssociationReason(raw)) {
        return `推荐理由：${raw}`;
      }
      return `推荐理由：${associationRuleReason(candidate)}`;
    }
    if (raw !== '' && !CJK_CHAR.test(raw) && !isGenericAssociationReason(raw)) {
      return `Why: ${raw}`;
    }
    return `Why: ${associationRuleReasonEn(candidate)}`;
  };
  // 旧归档缺中文：后台补翻（本次渲染不等它）。先顾今天，再顾历史，最多 20 条。
  const needsTranslation = allCandidates
    .filter((c) => {
      if ((c.summaryZh ?? '').trim() !== '') return false;
      if ((backfill.get(c.fullName.toLowerCase()) ?? '').trim() !== '') return false;
      const raw = rawDescriptionOf(c.description);
      return raw === '' || !looksChinese(raw);
    })
    .sort((a, b) => Number(b.date === today) - Number(a.date === today))
    .slice(0, 20)
    .map((c) => ({ fullName: c.fullName, description: c.description, topics: c.topics }));
  if (ctx.lang === 'zh' && needsTranslation.length > 0) {
    try {
      waitUntil(translateArchiveSummaries(needsTranslation));
    } catch {
      // 非 Vercel 环境（测试、本地脚本）没有 waitUntil，忽略
    }
  }

  // 跨天去重：旧逻辑没有跨天排除，同一仓库可能被归档进多天。页面从上往下读，
  // 只保留最新那天的那一张，否则用户会看到「今天和昨天推了同一个」。
  const rendered = new Set<string>();
  const todayBlocks: string[] = [];
  const historyBlocks: string[] = [];
  archives.forEach((archive, index) => {
    const cards: string[] = [];
    for (const c of archive.candidates) {
      const key = c.fullName.toLowerCase();
      if (rendered.has(key)) continue;
      rendered.add(key);
      // 归档里的 description 可能带「推荐理由｜」前缀；正文只放仓库描述，
      // 理由单独占一行——这比原来的主题标签更能解释「为什么推给我」。
      cards.push(
        repoCard(
          {
            fullName: c.fullName,
            description: descriptionFor(c),
            descriptionEn: rawDescriptionOf(c.description),
            stars: c.stars,
            htmlUrl: c.htmlUrl,
            language: c.language ?? null,
          },
          allNames,
          ctx,
          { reason: reasonFor(c), feedback: true },
        ),
      );
    }
    if (cards.length === 0) return;
    const dateLabel =
      archive.date === today
        ? tx(
            ctx.lang,
            `今天 · ${cards.length} 个机会`,
            `Today · ${cards.length} ${cards.length === 1 ? 'pick' : 'picks'}`,
          )
        : archive.date;
    const group = `<div class="daylabel">${escapeHtml(dateLabel)}</div>
      <div class="list">${folded(cards, OPP_HEAD, `opp-fold-${index}`, ctx.lang)}</div>`;
    if (archive.date === today) todayBlocks.push(group);
    else historyBlocks.push(group);
  });

  // 「换一批」放在当日机会之后、历史机会之前：它换的是今天这一批，
  // 不是历史。按钮被冷却挡住时也把原因写出来。
  let shuffle = '';
  if (archives.length > 0) {
    const gate = await readShuffleGate(userid);
    const note =
      gate.left === 0
        ? tx(ctx.lang, '今天换够了，明天再来', 'That’s all for today — come back tomorrow')
        : tx(
            ctx.lang,
            `从没见过的里再找一批 · 今天还能换 ${gate.left} 次`,
            `Find a fresh batch · ${gate.left} left today`,
          );
    shuffle = `<button type="button" class="shuffle-btn" data-shuffle="1"${
      gate.left === 0 ? ' disabled' : ''
    }>${tx(ctx.lang, '换一批 ↻', 'Shuffle ↻')}</button>
      <div class="shuffle-note">${escapeHtml(note)}</div>`;
  }

  let body = `${todayBlocks.join('')}${shuffle}${historyBlocks.join('')}`;

  if (body === '') {
    // 新用户首屏：空态里直接给真实内容和偏好采集，而不是让他自己找路。
    const [trending, reads] = await Promise.all([mobileTrending(), mobileWeeklyReads()]);
    const sub = await readSubscription(userid).catch(() => null);
    const topics = normalizePreferences(sub?.preferences ?? {}).topics ?? [];
    body = onboardingBlock(ctx, token, trending.items.slice(0, 3), reads, topics);
  }
  // 塔罗在机会列表之前：每天进来先翻牌，但整块只有约 290px，
  // 机会列表依旧是这一页的主体。
  const tarot = tarotBlock({
    day: tarotDay,
    qr: tarotJoinQr(ctx.baseUrl),
    collected: tarotCol.ids.length,
    lang: ctx.lang,
  });
  return tarot + body + tarotScript(token, ctx.lang);
}

/**
 * 往期简报：默认收成一行，点开按日期列出「那天推给你的」。
 *
 * 用存根（digest-sent）而不是快照：快照是全局的、TTL 24 小时，
 * 而用户想回看的是「你推给我的那几条」。行做得比卡片轻——往期是回查，
 * 不是主阅读区，给它整屏卡片会盖掉今天的榜。
 */
function sentDigestBlock(digests: SentDigest[], today: string, ctx: CardCtx): string {
  const past = digests.filter((d) => d.date !== today);
  if (past.length === 0) return '';
  const rows = past
    .map(
      (d) => `<div class="sent-day">${escapeHtml(d.date.slice(5))}</div>
      ${d.items
        .map((it) => {
          const description =
            ctx.lang === 'en'
              ? englishText(it.descriptionEn, it.description)
              : it.description && looksChinese(it.description)
                ? it.description
                : '';
          return `<a class="sent-row" href="${escapeHtml(
            buildClickLink(ctx.baseUrl, ctx.userid, it.fullName),
          )}">
          <span class="sr-main">
            <span class="sr-name">${escapeHtml(it.fullName)}</span>
            ${description ? `<span class="sr-desc">${escapeHtml(description)}</span>` : ''}
          </span>
          ${it.stars > 0 ? `<span class="sr-star">★ ${it.stars.toLocaleString()}</span>` : ''}
        </a>`;
        })
        .join('')}`,
    )
    .join('');
  return `<div class="daylabel">${tx(ctx.lang, '往期简报', 'Past digests')}</div>
    <div class="list">
      <div class="fold" id="sent-fold">${rows}</div>
      <button type="button" class="more-btn" data-fold="sent-fold" data-rest="${past.length}">${tx(
        ctx.lang,
        `展开最近 ${past.length} 期 ↓`,
        `Show the last ${past.length} ${past.length === 1 ? 'issue' : 'issues'} ↓`,
      )}</button>
    </div>`;
}

/**
 * 今日观察：热榜最上面的一段判断，说明「社区今天在集中解决什么」。
 *
 * 放在这里而不是单独开一个 Tab：观察解释的是榜单，和列表是同一件事的两层，
 * 分开会让用户两边来回切。没有观察就整块不出现——连续 3 天都没有才轮到空白，
 * 而「今天没有变化」本身不是一个值得占一块屏幕的信息。
 */
function observationBlock(obs: MobileObservation | null, lang: UiLang): string {
  if (obs === null) return '';
  const message = lang === 'en' ? obs.messageEn : obs.message;
  if (!message) return '';
  // 第一行是「今日观察（12-04）」，页面已经有 daylabel，不重复
  const lines = message
    .split('\n')
    .slice(1)
    .filter((line) => line.trim() !== '');
  if (lines.length === 0) return '';
  return `<div class="daylabel">${tx(lang, '今日观察', 'Today’s read')}</div>
    <div class="obs">
      ${lines.map((line) => `<div class="obs-line">${escapeHtml(line)}</div>`).join('')}
      <div class="obs-foot">${
        obs.fresh
          ? tx(lang, '事实由代码算，模型只写一句话', 'Facts are computed; the model writes one line')
          : tx(
              lang,
              `今天还没生成 · 这是 ${escapeHtml(obs.date.slice(5))} 的`,
              `Not generated today · showing ${escapeHtml(obs.date.slice(5))}`,
            )
      }</div>
    </div>`;
}

/**
 * 本周值得读：HN / Lobsters 的轻量外链行。
 *
 * 数据早就每天入库（source_items），但产品从未展示。行比仓库卡轻——
 * 标题去原文、右侧元信息去讨论页，不抢今日榜单的视觉；也不进推送。
 *
 * 标题和摘要按全局语言只渲染一份：中文缺了退英文，英文缺了退中文。
 */
function readingBlock(items: MobileReadingItem[], lang: UiLang, limit = 5): string {
  const shown = items.slice(0, limit);
  if (shown.length === 0) return '';
  const rows = shown
    .map((item) => {
      const rawTitle = lang === 'zh' ? item.titleZh ?? item.title : item.title;
      const title = htmlToText(rawTitle) || rawTitle;
      // 中文界面只显示中文摘要：翻译没回来时留空，绝不把英文/HTML 原文当中文展示。
      // 英文界面也不回退中文摘要，避免整页语言混杂。
      const rawAbstract = lang === 'zh' ? item.abstractZh ?? '' : item.abstract ?? '';
      const abstract = cleanStoryDescription(rawAbstract) ?? '';
      // 原文站点（github.blog / arstechnica.com）放在标题同行；HN/Lobsters
      // 只是讨论入口，不是内容信源，所以不占这一行。
      let host = '';
      try {
        host = new URL(item.url).hostname.replace(/^www\./, '');
      } catch {
        // 坏 URL 不显示信源，不影响整行
      }
      const abstractHtml =
        abstract === '' ? '' : `<div class="read-abs">${escapeHtml(abstract)}</div>`;
      return `<div class="read-row">
      <div class="read-main">
        <div class="read-title-row"><a class="read-title" href="${escapeHtml(item.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(title)}</a>${
          host === '' ? '' : `<span class="read-src">${escapeHtml(host)}</span>`
        }</div>${abstractHtml}</div>
      <a class="read-talk" href="${escapeHtml(item.discussionUrl)}" target="_blank" rel="noopener noreferrer">${item.source === 'hackernews' ? 'HN' : 'Lobsters'} · ${item.score} ${tx(
        lang,
        '分',
        'pts',
      )} · ${item.comments} ${tx(lang, '评论', 'comments')}</a>
    </div>`;
    })
    .join('');
  const head = `<div class="read-head"><span>${tx(lang, '本周值得读', 'Worth reading')}</span><span class="rl"></span></div>`;
  // 滚动条是原生滚动条的像素皮肤：JS 按 scrollWidth 同步滑块，
  // 不溢出时整条隐藏。它替代原来那行「左右滑动看更多」文字。
  const bar =
    shown.length > 1 ? '<div class="read-scroll"><div class="read-thumb"></div></div>' : '';
  return `<div class="reads-block">${head}<div class="read-list">${rows}</div>${bar}</div>`;
}

/**
 * 新用户首屏：不是一句空态，而是「选方向 → 看一个 → 收藏」三步。
 *
 * 机会页对没有 attention 的新用户必然为空（档案要等第一次联想才写入），
 * 所以这里用当日热榜前 3 条做真实内容，方向 chips 写进 preferences.topics，
 * 明天的机会才有依据。先随便看看的链接保留，不强迫填表。
 */
function onboardingBlock(
  ctx: CardCtx,
  token: string,
  repos: MobileRepo[],
  reads: MobileReadingItem[],
  topics: string[],
): string {
  const lang = ctx.lang;
  const chips = DIRECTIONS.map(
    (direction) =>
      `<label class="pref-chip"><input type="checkbox" name="topics" value="${direction.key}"${
        topics.includes(direction.key) ? ' checked' : ''
      }><span>${escapeHtml(
        lang === 'en' ? DIRECTION_LABELS_EN[direction.key] ?? direction.label : direction.label,
      )}</span></label>`,
  ).join('');
  const names = repos.map((r) => r.fullName);
  const rows = repos
    .map((repo) => {
      const description =
        lang === 'en'
          ? englishText(repo.descriptionEn, repo.description)
          : repo.description?.trim() ?? '';
      return `<a class="rec-row" href="${escapeHtml(
        buildClickLink(ctx.baseUrl, ctx.userid, repo.fullName),
      )}">
      <span class="rr-main"><span class="rr-name">${escapeHtml(displayRepoName(repo.fullName, names))}</span>${
        description ? `<span class="rr-desc">${escapeHtml(description)}</span>` : ''
      }</span>
      <span class="rr-meta">★ ${repo.stars.toLocaleString()}</span>
    </a>`;
    })
    .join('');
  const picked = topics.length > 0;
  return `<div class="start">
    <div class="start-title">${tx(lang, '今天先做三件事', 'Three things to start')}</div>
    <form class="start-step" data-panel-action="save-topics">
      <span class="step-no">1</span>
      <div class="step-body">
        <b>${tx(lang, '选你关心的方向', 'Pick the areas you care about')}</b>
        <div class="hint">${
          picked
            ? tx(lang, '已记下，明天的机会按这些方向找。', 'Saved. Tomorrow’s picks will follow these areas.')
            : tx(lang, '选 1–3 个，明天的机会按这个找。', 'Pick 1–3; tomorrow’s picks will use them.')
        }</div>
        <div class="pref-chips">${chips}</div>
        <button type="submit" class="bind-btn">${tx(lang, '保存方向', 'Save areas')}</button>
      </div>
    </form>
    <div class="start-step">
      <span class="step-no">2</span>
      <div class="step-body">
        <b>${tx(lang, '挑一个仓库看看', 'Open a repo')}</b>
        <div class="rec-list">${
          rows || `<div class="hint">${tx(lang, '今天的榜还没生成，晚点再来。', 'Today’s list isn’t ready yet. Check back later.')}</div>`
        }</div>
      </div>
    </div>
    <div class="start-step">
      <span class="step-no">3</span>
      <div class="step-body">
        <b>${tx(lang, '收藏 = 同步 GitHub star', 'Save = star on GitHub')}</b>
        <div class="hint">${tx(
          lang,
          '点红心告诉它你的兴趣，机会会更准。',
          'Tap a heart to teach it what you like; picks get sharper.',
        )}</div>
      </div>
    </div>
    ${readingBlock(reads, lang, 3)}
    <a class="start-skip" href="/api/panel?view=mobile&tab=trending&t=${encodeURIComponent(token)}">${tx(
      lang,
      '先随便看看今天的榜 →',
      'Just browse today’s list →',
    )}</a>
  </div>`;
}

/**
 * 热榜卡片的上榜事实：新上榜 / 近 7 天涨星 / 语言。
 *
 * 语言不再做成右上角标签——它解释不了「为什么值得看」；
 * 把「今天新上榜」「7 天 +1.2k★」这类事实写出来，同一张榜才有信息差。
 */
function trendingReason(repo: MobileRepo, lang: UiLang): string {
  const parts: string[] = [];
  if (repo.isNew) parts.push(tx(lang, '今天新上榜', 'New today'));
  const delta = repo.starsDelta ?? 0;
  if (delta > 0) parts.push(tx(lang, `7 天 +${shortStars(delta)}★`, `7d +${shortStars(delta)}★`));
  const language = repo.language?.trim();
  if (language) parts.push(language);
  return parts.join(' · ');
}

async function trendingView(userid: string, ctx: CardCtx, page = 1): Promise<string> {
  const [{ items, date, fresh }, sentRaw, obs, reads] = await Promise.all([
    mobileTrending(),
    readSentDigests(userid, 7),
    mobileObservation(),
    mobileWeeklyReads(),
  ]);
  // 往期存根早期只记了名字；用 repo-zh 缓存补上「当时推的仓库是做什么的」。
  const sent = await enrichSentDigests(sentRaw);
  if (ctx.lang === 'zh' && sent.translate.length > 0) {
    try {
      waitUntil(translateArchiveSummaries(sent.translate));
    } catch {
      // 非 Vercel 环境（测试、本地脚本）没有 waitUntil，忽略
    }
  }
  const past = sentDigestBlock(sent.digests, shanghaiToday(), ctx);
  const observation = observationBlock(obs, ctx.lang);
  const reading = readingBlock(reads, ctx.lang);
  if (items.length === 0) {
    const head = `<div class="empty">${tx(
      ctx.lang,
      '榜单还没生成，每天 08:30 更新。',
      'The list isn’t ready yet. It updates daily at 08:30.',
    )}</div>`;
    return observation + reading + head + past;
  }
  // 零点到 08:30 之间没有「今天」的榜，往上找最近一期并说清是哪天的
  const label = fresh
    ? tx(ctx.lang, '今日热榜', 'Today’s trending')
    : tx(ctx.lang, `热榜 · ${date.slice(5)}`, `Trending · ${date.slice(5)}`);
  const note = fresh
    ? tx(ctx.lang, '近 7 天涨星聚合', 'Stars gained over the last 7 days')
    : tx(ctx.lang, '最近一期 · 每天 08:30 更新', 'Latest issue · updates daily at 08:30');
  // 分页而不是「展开全部」：快照可能有几十条，一次全铺开既难读也难翻。
  const pages = Math.max(1, Math.ceil(items.length / TRENDING_PAGE_SIZE));
  const current = Math.min(Math.max(1, Math.trunc(page) || 1), pages);
  const pageItems = items.slice(
    (current - 1) * TRENDING_PAGE_SIZE,
    current * TRENDING_PAGE_SIZE,
  );
  const names = items.map((x) => x.fullName);
  const cards = pageItems.map((r) =>
    repoCard(r, names, ctx, { reason: trendingReason(r, ctx.lang) }),
  );
  const pager = panelPager(current, pages, ctx.token, 'trending', ctx.lang);
  return `${observation}${reading}<div class="daylabel">${escapeHtml(label)}${
    pages > 1 ? tx(ctx.lang, ` · 第 ${current}/${pages} 页`, ` · page ${current}/${pages}`) : ''
  }</div>
    <div class="daynote">${escapeHtml(note)}</div>
    <div class="list">${cards.join('')}</div>
    ${pager}
    ${past}`;
}

/**
 * 通用分页条：只超过一页才出现——一页就能装下的时候给页码只是噪音。
 *
 * 手机上点小箭头翻页很烦，所以除了「上一页 / 下一页」还给一个输入框：
 * 收藏到第 200 个的人想回第 3 页，敲个 3 比点 7 次快。热榜也一样。
 */
function panelPager(
  page: number,
  pages: number,
  token: string,
  tab: string,
  lang: UiLang,
): string {
  if (pages <= 1) return '';
  const link = (target: number, label: string, disabled: boolean): string => {
    const href = `/api/panel?view=mobile&tab=${encodeURIComponent(tab)}&page=${target}&t=${encodeURIComponent(token)}`;
    return disabled
      ? `<span class="pg-btn off">${label}</span>`
      : `<a class="pg-btn" href="${href}">${label}</a>`;
  };
  return `<div class="pager">
    ${link(page - 1, tx(lang, '← 上一页', '← Prev'), page <= 1)}
    <form class="pg-form" data-page-form data-tab="${escapeHtml(tab)}" data-pages="${pages}">
      <input name="page" type="number" min="1" max="${pages}" value="${page}" inputmode="numeric" aria-label="${tx(
        lang,
        '页码',
        'Page number',
      )}">
      <span>/ ${pages}</span>
      <button type="submit">${tx(lang, '跳转到', 'Go')}</button>
    </form>
    ${link(page + 1, tx(lang, '下一页 →', 'Next →'), page >= pages)}
  </div>`;
}

async function favoritesView(userid: string, ctx: CardCtx, page = 1): Promise<string> {
  const { items, total, page: current, pages } = await mobileFavorites(userid, page);
  // 绑定状态一进来就查：空态要引导绑定，非空态也要在 token 过期/缺失时给出重绑入口，
  // 否则用户只能看到「星数补不齐/同步失败」，找不到修复入口。
  const auth = await loadBindingAuth(userid).catch(() => ({ kind: 'unbound' as const }));
  let bindUrl: string | null = null;
  if (auth.kind !== 'ok') {
    const back = `/api/panel?view=mobile&tab=favorites&t=${encodeURIComponent(ctx.token)}`;
    bindUrl = await buildAuthorizeUrl(userid, { returnPath: back }).catch(() => null);
  }
  const bindAction = (url: string | null): string => {
    if (url === null) {
      return `<div class="hint">${tx(
        ctx.lang,
        '暂时没能生成绑定链接，请稍后重试。',
        'Couldn’t create a GitHub connect link — please try again shortly.',
      )}</div>`;
    }
    return `<a class="bind-btn" href="${escapeHtml(url)}">${pixelIcon('starFill', 14)}<span>${tx(
      ctx.lang,
      '去绑定 GitHub',
      'Connect GitHub',
    )}</span></a>`;
  };
  if (items.length === 0) {
    // 空态分岔：没绑 GitHub 的用户点了收藏只会拿到 400，别让他去点一个必然失败的东西。
    if (auth.kind !== 'ok') {
      return `<div class="empty">
        <div>${tx(
          ctx.lang,
          '没有绑定 GitHub Token。收藏会同步成你 GitHub 的 star，先绑定 GitHub。',
          'No GitHub token connected. Saving stars the repo on GitHub — connect GitHub first.',
        )}</div>
        <div class="empty-act">${bindAction(bindUrl)}</div>
      </div>`;
    }
    return `<div class="empty">${tx(
      ctx.lang,
      '还没有收藏。',
      'Nothing saved yet.',
    )}<br>${tx(
      ctx.lang,
      '点卡片上的「收藏」，会同步到你 GitHub 的 star。',
      'Tap Save on a card to star it on GitHub.',
    )}
      <br><a href="/api/panel?view=mobile&tab=trending&t=${encodeURIComponent(ctx.token)}">${tx(
        ctx.lang,
        '去热榜挑一个 →',
        'Browse trending →',
      )}</a></div>`;
  }
  // 历史收藏补星：绑定 GitHub 时导入的 star 只存了仓库名，repos 里没有对应行，
  // 卡片上就没有 ★。进页时先用 GraphQL 批量补齐这一页；没有有效 token 或
  // GraphQL 被拒时 backfillFavoriteMeta 内部会退回 REST/匿名，仍拿不到的再异步补。
  let favoriteMeta: Awaited<ReturnType<typeof backfillFavoriteMeta>> = new Map();
  const userToken = auth.kind === 'ok' ? auth.token : undefined;
  const needStars = items.filter((item) => item.stars <= 0);
  if (needStars.length > 0) {
    favoriteMeta = await backfillFavoriteMeta(
      needStars.map((item) => item.fullName),
      userToken,
    );
  }
  const shownItems = items.map((item) => {
    const meta = favoriteMeta.get(item.fullName.toLowerCase());
    if (meta === undefined) return item;
    return {
      ...item,
      description: item.description ?? meta.description,
      descriptionEn: item.descriptionEn ?? meta.description,
      stars: item.stars > 0 ? item.stars : meta.stars,
      language: item.language ?? meta.language,
    };
  });
  // 批量接口也失败时，仍留一条异步兜底；下次进页面就有星数。
  const missing = shownItems.filter((item) => item.stars <= 0).slice(0, 6);
  if (missing.length > 0) {
    try {
      waitUntil(
        Promise.allSettled(missing.map((m) => ensureRepoMeta(m.fullName, userToken))),
      );
    } catch {
      // 非 Vercel 环境（测试、本地脚本）没有 waitUntil，忽略
    }
  }
  // 这一页全是已收藏的，按钮一律「取消收藏」
  const favCtx: CardCtx = {
    ...ctx,
    favorited: new Set(shownItems.map((item) => item.fullName.toLowerCase())),
  };
  // 数字单独包一层给前端就地改：取消收藏后卡片立刻消失，标题里的数字也得跟上，
  // 否则「卡片没了、还写着 3 个」，用户不知道该信哪个。
  const head =
    pages > 1
      ? tx(
          ctx.lang,
          `我的收藏 · <span id="fav-total">${total}</span> 个 · 第 <span id="fav-page">${current}</span>/<span id="fav-pages">${pages}</span> 页`,
          `Saved · <span id="fav-total">${total}</span> · page <span id="fav-page">${current}</span>/<span id="fav-pages">${pages}</span>`,
        )
      : tx(
          ctx.lang,
          `我的收藏 · <span id="fav-total">${total}</span>`,
          `Saved · <span id="fav-total">${total}</span>`,
        );
  // 非空收藏页里也要提示 token 没了/过期了，并给出可点的重绑入口，
  // 让用户知道为什么同步/星数不对，而不是只看到一条无路可走的提示。
  const bindNote =
    auth.kind === 'ok'
      ? ''
      : `<div class="bind-note">
          <span>${tx(
            ctx.lang,
            auth.kind === 'expired'
              ? 'GitHub Token 已过期，收藏同步和星数更新会受影响。重新绑定后自动恢复。'
              : '没有绑定 GitHub Token，收藏无法同步、部分星数也补不齐。绑定后自动恢复。',
            auth.kind === 'expired'
              ? 'Your GitHub token expired — saving and star counts are out of sync. Reconnect to restore.'
              : 'No GitHub token connected — saves won’t sync and some star counts are missing. Connect to restore.',
          )}</span>
          ${bindAction(bindUrl)}
        </div>`;
  return `<div class="daylabel" id="fav-head">${head}</div>
    ${bindNote}
    <div class="list">${shownItems
      .map((r) =>
        repoCard(r, shownItems.map((x) => x.fullName), favCtx, {
          showZeroStars: favoriteMeta.has(r.fullName.toLowerCase()),
        }),
      )
      .join('')}</div>
    ${panelPager(current, pages, ctx.token, 'favorites', ctx.lang)}`;
}

function accountView(userid: string, token: string, lang: UiLang): Promise<string> {
  // 「我的」首屏只放身份 + 成长 + 集卡；设置项全部折叠，别让用户一进来就面对长表单。
  const L = (zh: string, en: string): string => tx(lang, zh, en);
  return Promise.all([
    mobileAccount(userid),
    readTarotCollection(userid),
    readGrowth(userid),
  ]).then(([a, tarotCol, growth]) => {
    const countOptions = Array.from({ length: 8 }, (_, i) => i + 1)
      .map(
        (n) =>
          `<option value="${n}"${n === a.digestCount ? ' selected' : ''}>${L(
            `${n} 条`,
            `${n}`,
          )}</option>`,
      )
      .join('');
    // 时间只给整点 / 半点：定时器每 30 分钟才 tick 一次，分钟精度兑现不了。
    const timeOptions = Array.from({ length: 30 }, (_, i) => 9 * 60 + i * 30)
      .map((minutes) => {
        const value = `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(
          minutes % 60,
        ).padStart(2, '0')}`;
        return `<option value="${value}"${value === a.pushTime ? ' selected' : ''}>${value}</option>`;
      })
      .join('');
    const opportunityOptions = Array.from({ length: 4 }, (_, i) => i)
      .map(
        (n) =>
          `<option value="${n}"${n === a.opportunityCount ? ' selected' : ''}>${L(
            `${n} 条`,
            `${n}`,
          )}</option>`,
      )
      .join('');
    const countHint = L(
      `企微一条消息最多 8 条：${a.opportunityCount} 条机会 + ${Math.min(
        a.digestCount,
        7 - a.opportunityCount,
      )} 条热榜 + 1 个面板入口。`,
      `A WeCom message holds up to 8: ${a.opportunityCount} picks + ${Math.min(
        a.digestCount,
        7 - a.opportunityCount,
      )} trending + 1 panel link.`,
    );
    const setKeyHref = `/api/panel?view=mobile-setkey&k=${encodeURIComponent(a.setKeyToken)}&t=${encodeURIComponent(token)}`;
    const llmShort = a.llm.custom
      ? `${L('自定义', 'Custom')} · ${escapeHtml(a.llm.model ?? '')}`
      : L('默认（免费）', 'Default (free)');
    // 「关注方向」以前只在详情里显示、没有输入入口；现在做成可多选的 chips，
    // 和关键词/语言一起提交，用户在哪一项都能改。
    const topicChips = DIRECTIONS.map(
      (direction) =>
        `<label class="pref-chip"><input type="checkbox" name="topics" value="${direction.key}"${
          a.topics.includes(direction.key) ? ' checked' : ''
        }><span>${escapeHtml(
          lang === 'en' ? DIRECTION_LABELS_EN[direction.key] ?? direction.label : direction.label,
        )}</span></label>`,
    ).join('');

    // 「我的口味」分两层：上面是从收藏 + 红心真正攒出来的，下面是手动设置。
    // 只显示手动设置会让点了红心的人以为「功能没生效」——这两件事必须分开说。
    const t = a.taste;
    const sep = L('、', ', ');
    const learnedTop = [
      ...t.topics.map((x) => x.name),
      ...t.languages.map((x) => x.name),
    ].slice(0, 4);
    const learnedParts: string[] = [];
    if (learnedTop.length > 0) {
      learnedParts.push(`${L('常看', 'Often:')} ${learnedTop.join(sep)}`);
    }
    if (t.suppressed.length > 0) {
      learnedParts.push(`${L('少看', 'Less:')} ${t.suppressed.slice(0, 2).join(sep)}`);
    }
    const directionLabel = new Map(
      DIRECTIONS.map((d) => [
        d.key,
        lang === 'en' ? DIRECTION_LABELS_EN[d.key] ?? d.label : d.label,
      ]),
    );
    const manualLine =
      [
        a.topics.map((key) => directionLabel.get(key) ?? key).join(sep),
        a.languages.join(sep),
        a.keywords.join(sep),
      ]
        .filter((part) => part !== '')
        .join(' · ');
    const tasteLine =
      learnedParts.join(' · ') ||
      (manualLine !== ''
        ? `${L('手动设置：', 'Manual: ')}${manualLine}`
        : L(
            '还没攒够——收藏或点红心，它会自己长出来',
            'Not enough yet — save a repo or tap a heart and it will grow',
          ));
    const tasteRows = [
      [
        L('红心记录', 'Heart signals'),
        L(
          `${t.likes} 个感兴趣 / ${t.dislikes} 个不感兴趣`,
          `${t.likes} interested / ${t.dislikes} not interested`,
        ),
      ],
      [L('收藏', 'Saved'), L(`${t.favorites} 个`, `${t.favorites}`)],
      [
        L('常看话题', 'Top topics'),
        t.topics.length ? t.topics.map((x) => x.name).join(sep) : L('还没攒够', 'Not enough yet'),
      ],
      [
        L('常看语言', 'Top languages'),
        t.languages.length
          ? t.languages.map((x) => x.name).join(sep)
          : L('还没攒够', 'Not enough yet'),
      ],
      [
        L('少看', 'Less of'),
        t.suppressed.length ? t.suppressed.join(sep) : L('无', 'None'),
      ],
    ]
      .map(
        ([label, value]) =>
          `<div class="info-row"><span>${label}</span><span>${escapeHtml(value)}</span></div>`,
      )
      .join('');

    // 首屏一张身份卡：订阅状态、推送摘要、成长连续天数都收在这里，不再各占一张卡。
    const cadence =
      a.intervalDays > 1
        ? L(`每 ${a.intervalDays} 天`, `Every ${a.intervalDays} days`)
        : L('每天', 'Daily');
    const pushSummary = `${cadence} ${a.pushTime} · ${a.digestCount} ${L(
      '条热榜',
      'trending',
    )} + ${a.opportunityCount} ${L('条机会', 'picks')}`;
    const growthName = lang === 'en' ? growth.nameEn ?? growth.name : growth.name;
    const growthNext = growth.nextName === null
      ? null
      : lang === 'en'
        ? growth.nextNameEn ?? growth.nextName
        : growth.nextName;
    const growthLeft =
      growth.days === 0
        ? L('打开简报，开始第一天', 'Open a digest to start day one')
        : `<b>${L(`连续 ${growth.days} 天`, `${growth.days}-day streak`)}</b> · ${escapeHtml(growthName)}`;
    const growthRight =
      growth.days === 0
        ? L('从种子开始', 'Start as a seed')
        : growthNext === null
          ? L('已长成', 'Fully grown')
          : L(
              `再 ${growth.toNext} 天到${growthNext}`,
              `${growth.toNext} ${growth.toNext === 1 ? 'day' : 'days'} to ${growthNext}`,
            );

    const langOption = (value: UiLang, label: string): string => {
      const url = `/api/panel?view=mobile&tab=account&lang=${value}&t=${encodeURIComponent(
        token,
      )}`;
      return lang === value
        ? `<span class="lang-choice on" aria-current="true">${label}</span>`
        : `<a class="lang-choice" href="${escapeHtml(url)}">${label}</a>`;
    };

    return `<div class="acct-hero">
      <div class="hero-row">
        <img class="hero-avatar" src="${escapeHtml(brandAvatarPath())}" width="44" height="44" alt="${L(
          'Pulse 像素小人',
          'Pulse pixel avatar',
        )}">
        <div class="hero-id">
          <div class="hero-name">${L('我的 Pulse', 'My Pulse')} <span class="hero-badge${a.active ? '' : ' off'}">${a.active ? L('已订阅', 'Subscribed') : L('已暂停', 'Paused')}</span></div>
          <div class="hero-sub">${escapeHtml(pushSummary)}</div>
        </div>
        <button type="button" class="hero-pause" data-action="${a.active ? 'unsubscribe' : 'resubscribe'}">${a.active ? L('暂停', 'Pause') : L('恢复', 'Resume')}</button>
      </div>
      <div class="growth" id="growth">
        <span class="growth-plant">${plantIcon(growth.level, 2)}</span>
        <div class="growth-main">
          <div class="growth-line"><span class="growth-what">${growthLeft}</span><span class="growth-hint">${escapeHtml(growthRight)}</span></div>
          <div class="growth-bar"><i style="width:${growth.pct}%"></i></div>
        </div>
      </div>
    </div>

    ${tarotCollectionBlock(tarotCol, lang)}

    <div class="info">
      <div class="book-head">
        <span class="form-title">${L('推送设置', 'Push settings')}</span>
        <button type="button" class="taste-btn" data-fold="push-detail" data-open="${L(
          '修改',
          'Edit',
        )}" data-close="${L('收起', 'Close')}">${L('修改', 'Edit')}</button>
      </div>
      <div class="fold" id="push-detail">
      <form data-action="save-prefs">
      <input type="hidden" name="topicsPresent" value="1">
      <label>${L(
        '推送时间（北京时间，整点 / 半点）',
        'Push time (Beijing time, on the hour / half hour)',
      )} <select name="pushTime" required>${timeOptions}</select></label>
      <label>${L('热榜条数', 'Trending items')} <select name="digestCount" required>${countOptions}</select></label>
      <label>${L('机会条数', 'Opportunity items')} <select name="opportunityCount" required>${opportunityOptions}</select></label>
      <div class="form-note" id="count-hint">${escapeHtml(countHint)}</div>
      <label>${L('每 N 天推一次', 'Send every N days')} <input name="intervalDays" type="number" min="1" max="30" value="${a.intervalDays}" required></label>
      <label>${L('关注方向（可多选）', 'Areas (multi-select)')}</label>
      <div class="pref-chips">${topicChips}</div>
      <label>${L('关键词（逗号分隔）', 'Keywords (comma-separated)')} <input name="keywords" value="${escapeHtml(
        a.keywords.join(L('，', ', ')),
      )}" placeholder="${L('agent，前端', 'agent, frontend')}"></label>
      <label>${L('语言（逗号分隔）', 'Languages (comma-separated)')} <input name="languages" value="${escapeHtml(
        a.languages.join(L('，', ', ')),
      )}" placeholder="Python, Rust"></label>
      <div class="form-note">${L(
        '机会（联想仓库）明天按新口味生成，今天已生成的不重算；热榜的方向 / 语言 / 关键词筛选即时生效，推送时间与条数也即时生效。',
        'Opportunities are rebuilt with the new taste tomorrow; today’s stay as they are. Trending filters and push time / counts apply immediately.',
      )}</div>
      <button type="submit">${L('保存设置', 'Save settings')}</button>
      </form>
      </div>
    </div>

    <div class="info">
      <div class="book-head">
        <span class="form-title">${L('语言', 'Language')}</span>
        <span class="lang-switch">${langOption('zh', '中文')}${langOption('en', 'EN')}</span>
      </div>
    </div>

    <div class="info">
      <div class="form-title">${L('我的口味', 'My taste')}</div>
      <div class="taste-line">${escapeHtml(tasteLine)}</div>
      <div class="fold" id="taste-detail">
        ${tasteRows}
      </div>
      <div class="taste-acts">
        <button type="button" class="taste-btn" data-fold="taste-detail" data-open="${L(
          '看看',
          'View',
        )}" data-close="${L('收起', 'Close')}">${L('看看', 'View')}</button>
        <button type="button" class="taste-btn danger" data-confirm-reset="taste">${L(
          '重置口味',
          'Reset taste',
        )}</button>
      </div>
    </div>

    <div class="info">
      <div class="form-title">${L('分享给朋友', 'Share with friends')}</div>
      <div class="share-row">
        <div class="share-buddy"><img src="${escapeHtml(brandAvatarPath())}" width="72" height="72" alt="${L(
          'Pulse 像素小人',
          'Pulse pixel avatar',
        )}"></div>
        <div class="share-copy">${L(
          '这个页面只属于你，转发后对方打不开。想让朋友用，请分享公开入口。',
          'This page is yours; a forwarded link won’t open for anyone else. Share the public entry instead.',
        )}</div>
      </div>
      <button type="button" class="wide" data-share-join>${L('分享公开入口', 'Share public entry')}</button>
    </div>

    <div class="info">
      <div class="book-head">
        <span class="form-title">${L('追踪的仓库', 'Tracked repos')} <span class="book-count">${L(
          `${a.tracked} 个`,
          `${a.tracked}`,
        )}</span></span>
        <button type="button" class="taste-btn" data-fold="tracked-detail" data-open="${L(
          '管理',
          'Manage',
        )}" data-close="${L('收起', 'Close')}">${L('管理', 'Manage')}</button>
      </div>
      <div class="fold" id="tracked-detail">
        ${a.trackedItems.length
          ? a.trackedItems
              .map(
                (t) =>
                  `<div class="fact"><span>${escapeHtml(t.displayName)}</span><button type="button" data-remove-tracked="${escapeHtml(t.identifier)}">${L('取消', 'Remove')}</button></div>`,
              )
              .join('')
          : `<div class="hint">${L('还没有追踪，在下面添加。', 'Nothing tracked yet — add one below.')}</div>`}
        <form data-action="add-tracked">
          <input name="identifier" placeholder="${L('owner/repo 或关键词', 'owner/repo or keyword')}" required>
          <button type="submit">${L('添加追踪', 'Add tracking')}</button>
        </form>
      </div>
    </div>

    <div class="info">
      <div class="book-head">
        <span class="form-title">${L('AI 模型', 'AI model')} <span class="book-count">${llmShort}</span></span>
        <button type="button" class="taste-btn" data-fold="llm-detail" data-open="${L(
          '设置',
          'Set up',
        )}" data-close="${L('收起', 'Close')}">${L('设置', 'Set up')}</button>
      </div>
      <div class="fold" id="llm-detail">
        <div class="info-row"><span>${L('每日互动上限', 'Daily interaction limit')}</span><span>${
          a.llm.custom
            ? L(`${a.llm.dailyLimit} 次`, `${a.llm.dailyLimit} / day`)
            : L('不适用', 'N/A')
        }</span></div>
        <div class="form-note">${
          a.llm.custom
            ? L(
                '上限只限制花费，不防 Key 泄露；超了当天自动回到免费规则，次日 0 点恢复。',
                'The limit caps spending, not key leaks. Past it, you fall back to the free rules until midnight.',
              )
            : L(
                '不配 Key 也能用：规则解析 + 共享缓存，不调用模型、不产生费用，也没有次数限制。填了自己的 Key 才有每日上限（默认 50 次）。',
                'No key needed: rule parsing + shared cache, no model calls, no cost, no cap. With your own key there is a daily limit (50 by default).',
              )
        }</div>
        ${
          a.llm.custom
            ? `<form data-action="save-llm-limit">
          <label>${L('每天最多互动', 'Max interactions per day')} <input name="dailyLimit" type="number" min="1" max="500" value="${a.llm.dailyLimit}" required> ${L('次', '')}</label>
          <button type="submit">${L('保存上限', 'Save limit')}</button>
        </form>`
            : ''
        }
        <a class="wide link" href="${escapeHtml(setKeyHref)}">${L(
          '配置 / 更换我的 AI Key →',
          'Set up / replace my AI key →',
        )}</a>
        ${a.llm.custom ? `<button type="button" class="wide danger" data-action="clear-llm">${L('删除我的 Key', 'Delete my key')}</button>` : ''}
      </div>
    </div>

    <div class="toast" id="acct-toast" hidden></div>
    <script>
    (function(){
      var toast=document.getElementById('acct-toast');
      if(!toast) return;
      var MSG={
        net:${JSON.stringify(L('网络错误，稍后再试。', 'Network error — try again shortly.'))},
        armed:${JSON.stringify(L('再点一次清空', 'Tap again to clear'))},
        copied:${JSON.stringify(L('分享链接已复制', 'Share link copied'))},
        copyFail:${JSON.stringify(L('复制失败，点下面「先看看分享页」再转发。', 'Copy failed — open the share page and forward from there.'))},
        manual:${JSON.stringify(L('请点下面「先看看分享页」，用浏览器菜单转发。', 'Open the share page and use your browser menu to forward.'))},
        hint:${JSON.stringify(
          L(
            '企微一条消息最多 8 条：##OPP## 条机会 + ##DIG## 条热榜 + 1 个面板入口。',
            'One WeCom message holds 8 items: ##OPP## opportunities + ##DIG## trending + 1 panel link.',
          ),
        )},
        shareTitle:${JSON.stringify(L('Pulse · 每天一份中文 GitHub 热榜简报', 'Pulse · a daily GitHub trending digest'))},
        shareText:${JSON.stringify(
          L(
            '每天从 GitHub 热榜里挑几条值得看的项目，用中文写简介和「适合谁」。',
            'A few worth-reading GitHub projects each day, with a short intro and who it’s for.',
          ),
        )}
      };
      function show(msg,ok){ toast.textContent=msg; toast.style.background=ok?'#EAF3DE':'#FCEBEB'; toast.hidden=false; setTimeout(function(){toast.hidden=true;},2600); }
      function post(action,params){
        var body=new URLSearchParams(); body.set('action',action);
        for(var k in params){ body.set(k,params[k]); }
        fetch('/api/panel?view=mobile&action='+action+'&t=${encodeURIComponent(token)}',{
          method:'POST',headers:{'content-type':'application/x-www-form-urlencoded'},body:body
        }).then(function(r){return r.json();}).then(function(j){ show(j.message,j.ok); if(j.ok) setTimeout(function(){location.reload();},900); }).catch(function(){show(MSG.net,false);});
      }
      document.querySelectorAll('form[data-action]').forEach(function(f){
        f.addEventListener('submit',function(e){
          e.preventDefault();
          var fd=new FormData(f), params={};
          fd.forEach(function(v,k){ params[k]=String(v); });
          post(f.getAttribute('data-action'),params);
        });
      });
      // 条数联动：机会占掉的位置会挤掉热榜，选的时候就把关系说清楚。
      var oppSel=document.querySelector('select[name="opportunityCount"]');
      var digestSel=document.querySelector('select[name="digestCount"]');
      var hintEl=document.getElementById('count-hint');
      function renderCountHint(){
        if(!oppSel||!hintEl) return;
        var o=Number(oppSel.value)||0;
        var d=digestSel?Number(digestSel.value)||1:8;
        hintEl.textContent=MSG.hint.replace('##OPP##',o).replace('##DIG##',Math.min(d,7-o));
      }
      if(oppSel&&hintEl){
        oppSel.addEventListener('change',renderCountHint);
        if(digestSel) digestSel.addEventListener('change',renderCountHint);
      }
      document.querySelectorAll('button[data-action]').forEach(function(b){
        b.addEventListener('click',function(){ post(b.getAttribute('data-action'),{}); });
      });
      document.querySelectorAll('button[data-remove-tracked]').forEach(function(b){
        b.addEventListener('click',function(){ post('remove-tracked',{identifier:b.getAttribute('data-remove-tracked')}); });
      });
      // 重置口味要两步：第一下改成「再点一次清空」，第二下才真的发请求。
      // 不用 confirm()——移动端弹窗长得跟页面不是一套东西。
      document.querySelectorAll('button[data-confirm-reset]').forEach(function(b){
        b.addEventListener('click',function(){
          if(b.getAttribute('data-armed')!=='1'){
            b.setAttribute('data-armed','1'); b.textContent=MSG.armed; b.classList.add('armed'); return;
          }
          post('reset-taste',{});
        });
      });
      // 分享只发公开入口：个人面板 URL 带签名，转出去等于把收藏和口味一起送人。
      document.querySelectorAll('button[data-share-join]').forEach(function(b){
        b.addEventListener('click',function(){
          // 带来源参数：微信会按 URL 缓存旧卡片，换一个地址才会重新抓取分享信息。
          var url=location.origin+'/api/join?from=panel';
          if(navigator.share){
            // 分享出去的是公开入口，卡片标题也用公开文案：
            // document.title 是「我的简报」，发出去别人不知道这是什么。
            navigator.share({title:MSG.shareTitle,text:MSG.shareText,url:url}).catch(function(){});
            return;
          }
          if(navigator.clipboard&&navigator.clipboard.writeText){
            navigator.clipboard.writeText(url).then(function(){show(MSG.copied,true);},function(){show(MSG.copyFail,false);});
            return;
          }
          show(MSG.manual,false);
        });
      });
    })();
    </script>`;
  });
}

/** 设置模型页：和面板同一张纸，不再跳到另一套视觉的老页面。 */
export function setKeyView(
  token: string,
  panelToken: string,
  presetKey = '',
  lang: UiLang = 'zh',
): string {
  const L = (zh: string, en: string): string => tx(lang, zh, en);
  const action = `/api/set-key?t=${encodeURIComponent(token)}&m=1&b=${encodeURIComponent(panelToken)}`;
  const preset = PRESETS.find((p) => p.key === presetKey);
  // 推荐卡：点「用这个」只回填地址和模型名；Key 永远由用户自己去官网拿。
  // 两家外链一律 target=_blank + noopener noreferrer，不把面板地址带给外站。
  const card = (p: LlmPreset): string => {
    const useHref = `/api/panel?view=mobile-setkey&k=${encodeURIComponent(token)}&t=${encodeURIComponent(
      panelToken,
    )}&p=${encodeURIComponent(p.key)}${lang === 'en' ? '&lang=en' : ''}`;
    return `<div class="preset">
      <div class="preset-head"><strong>${escapeHtml(lang === 'en' ? p.labelEn : p.label)}</strong><span class="preset-badge tier-${p.tier}">${escapeHtml(
        lang === 'en' ? TIER_LABELS_EN[p.tier] : TIER_LABELS[p.tier],
      )}</span></div>
      <div class="preset-note">${escapeHtml(lang === 'en' ? p.priceNoteEn : p.priceNote)}</div>
      <div class="preset-acts">
        <a class="preset-use" href="${escapeHtml(useHref)}">${L('用这个', 'Use this')}</a>
        <a href="${escapeHtml(p.signupUrl)}" target="_blank" rel="noopener noreferrer">${L(
          '去官网拿 Key →',
          'Get a key →',
        )}</a>
      </div>
    </div>`;
  };
  const group = (title: string, region: LlmPreset['region']): string => {
    const items = PRESETS.filter((p) => p.region === region);
    return items.length === 0
      ? ''
      : `<div class="preset-group">${title}</div>${items.map(card).join('')}`;
  };
  const body = `<div class="info">
    <div class="form-title">${L('配置我的 AI Key', 'Set up my AI key')}</div>
    <div class="form-note">${L(
      'Key 只用于你自己的互动：加密存储，不写进聊天和日志，也不会经过我们的代理转发。保存前会试连一次，连不通不落库。',
      'The key is only used for your own interactions: stored encrypted, never written to chat or logs, never proxied through us. We test the connection once before saving; a failed test is not stored.',
    )}</div>
    <div class="form-note">${L(
      '不知道选哪个：中文免费选智谱；想更稳选 DeepSeek（按量，很便宜）；能访问境外网络可以试 OpenRouter 免费档。',
      'Not sure which: start with the free Zhipu tier for Chinese; DeepSeek for steadier quality (pay per use, very cheap); OpenRouter’s free tier if you can reach overseas networks.',
    )}</div>
    ${group(L('国内直连', 'Direct from China'), 'domestic')}
    ${group(L('需要境外网络', 'Needs overseas access'), 'overseas')}
    <div class="form-note">${L(
      '点「用这个」会自动填好下面两项；Key 需要你去官网注册后自己生成，再粘进来。其他 OpenAI 兼容接口也能直接填。',
      '“Use this” fills the two fields below; you still register on the official site and paste your own key. Any other OpenAI-compatible endpoint works too.',
    )}</div>
    <form method="post" action="${escapeHtml(action)}">
      <label>${L('接口地址（Base URL）', 'Base URL')}<input name="baseUrl" value="${escapeHtml(preset?.baseUrl ?? '')}" placeholder="https://api.deepseek.com/v1" inputmode="url" autocomplete="off"></label>
      <label>${L('模型名', 'Model')}<input name="model" value="${escapeHtml(preset?.model ?? '')}" placeholder="deepseek-chat" autocomplete="off"></label>
      <label>${L('API Key', 'API key')}<input name="apiKey" type="password" placeholder="sk-…" autocomplete="new-password"></label>
      <button type="submit" class="wide">${L('保存并试连', 'Save and test')}</button>
    </form>
  </div>`;
  const backQuery = `view=mobile&tab=account&t=${encodeURIComponent(panelToken)}${
    lang === 'en' ? '&lang=en' : ''
  }`;
  return mobileDocument({
    title: L('配置 AI Key', 'AI key setup'),
    lang,
    back: {
      href: `/api/panel?${backQuery}`,
      label: L('← 返回我的', '← Back to Me'),
    },
    body,
  });
}

export function renderMobilePanel(
  userid: string,
  token: string,
  tab: string,
  body: string,
  baseUrl?: string,
  lang: UiLang = 'zh',
): string {
  const validTabs = new Set(['opportunity', 'trending', 'favorites', 'account']);
  const current = validTabs.has(tab) ? tab : 'opportunity';
  const script = `<div class="toast" id="card-toast" hidden></div>
    <script>
    (function(){
      var MSG={
        net:${JSON.stringify(tx(lang, '网络错误，稍后再试。', 'Network error — try again shortly.'))},
        proc:${JSON.stringify(tx(lang, '处理中…', 'Working…'))},
        shuffleBusy:${JSON.stringify(tx(lang, '正在找…', 'Searching…'))},
        foldMore:${JSON.stringify(tx(lang, '展开其余 ##N## 个 ↓', 'Show ##N## more ↓'))},
        foldClose:${JSON.stringify(tx(lang, '收起 ↑', 'Close ↑'))},
        emptyPage:${JSON.stringify(tx(lang, '这一页已经空了。', 'This page is empty.'))},
        goPage:${JSON.stringify(tx(lang, '去第 ##N## 页 →', 'Go to page ##N## →'))},
        noFavs:${JSON.stringify(
          tx(
            lang,
            '还没有收藏。<br>点卡片上的「收藏」，会同步到你 GitHub 的 star。',
            'Nothing saved yet.<br>Tap “Save” on a card and it syncs to your GitHub stars.',
          ),
        )},
        pickOne:${JSON.stringify(tx(lang, '去热榜挑一个 →', 'Pick one from Trending →'))},
        bind:${JSON.stringify(tx(lang, '去绑定 GitHub', 'Connect GitHub'))},
        close:${JSON.stringify(tx(lang, '关闭', 'Close'))},
        favPageUrl:'/api/panel?view=mobile&tab=favorites&page=',
        trendingUrl:'/api/panel?view=mobile&tab=trending&t=${encodeURIComponent(token)}'
      };
      // 成长：页面 JS 真正跑起来才算「今天来过」，挡掉链接预览机器人。
      // 按北京日期去重；服务端当天幂等，多设备/清缓存重复请求也没关系。
      try{
        var bj=new Date(Date.now()+8*3600*1000).toISOString().slice(0,10);
        var pingKey='pulse-growth:'+bj;
        var seen=false;
        try{ seen=localStorage.getItem(pingKey)==='1'; }catch(e){}
        if(!seen){
          fetch('/api/panel?view=mobile&action=growth-ping&t=${encodeURIComponent(token)}',{
            method:'POST',headers:{'content-type':'application/x-www-form-urlencoded'},body:'',keepalive:true
          }).then(function(r){ return r.ok?r.json():null; }).then(function(j){
            if(!j||!j.ok) return;
            try{ localStorage.setItem(pingKey,'1'); }catch(e){}
            var g=j.growth, card=document.getElementById('growth');
            if(!g||!card) return;
            var what=card.querySelector('.growth-what'); if(what&&g.leftHtml) what.innerHTML=g.leftHtml;
            var hint=card.querySelector('.growth-hint'); if(hint&&g.right) hint.textContent=g.right;
            var bar=card.querySelector('.growth-bar i'); if(bar&&typeof g.pct==='number') bar.style.width=g.pct+'%';
            var plant=card.querySelector('.growth-plant'); if(plant&&g.plant) plant.innerHTML=g.plant;
          }).catch(function(){});
        }
      }catch(e){}
      var toast=document.getElementById('card-toast');
      var toastTimer=null;
      function clearToast(){ if(toastTimer){ clearTimeout(toastTimer); toastTimer=null; } if(toast) toast.hidden=true; }
      function show(msg,ok){
        if(!toast)return;
        clearToast();
        toast.textContent=msg;
        toast.style.background=ok?'#EAF3DE':'#FCEBEB';
        toast.hidden=false;
        toastTimer=setTimeout(function(){toast.hidden=true;toastTimer=null;},2600);
      }
      // 绑定提醒不能只弹一句就消失：带上可点的绑定入口，用户当场就能修好。
      function showBind(msg,url){
        if(!toast)return;
        clearToast();
        toast.textContent='';
        var text=document.createElement('span');
        text.className='toast-msg';
        text.textContent=msg;
        toast.appendChild(text);
        if(url){
          var a=document.createElement('a');
          a.className='bind-btn';
          a.href=url;
          a.textContent=MSG.bind;
          toast.appendChild(a);
        }
        var x=document.createElement('button');
        x.type='button';
        x.className='toast-x';
        x.setAttribute('aria-label',MSG.close);
        x.textContent='×';
        x.addEventListener('click',function(){ clearToast(); });
        toast.appendChild(x);
        toast.style.background='#FFF6E0';
        toast.hidden=false;
      }
      // 刷新会把 toast 一起冲掉，操作结果先寄存到 sessionStorage，页面重载后再弹一次。
      // 否则用户只看到「叮」一下白屏，回来时状态已经变了却不知道自己做成了什么。
      function keep(msg){ try{ sessionStorage.setItem('pulse-toast',msg); }catch(e){} }
      try{
        var pending=sessionStorage.getItem('pulse-toast');
        if(pending){ sessionStorage.removeItem('pulse-toast'); show(pending,true); }
      }catch(e){}
      // 收藏页和后两页是同一种动作、两种含义：
      // 在热榜上「取消收藏」只是撤掉 star，条目还该留在榜里；在收藏页它等于把这张卡从
      // 你的收藏夹里拿走——卡片留在原地改按钮，用户会以为没生效，还得再刷一次。
      var onFav='${current}'==='favorites';
      // 卡片摘掉之后，这一页可能就空了。空有两种：全没了（换空态）、页码超界（退一页）。
      // 两种都在原地解决，不整页刷新——刚删完一张卡就白屏重排，是最让人怀疑没删掉的做法。
      function dropCard(card,n,pages){
        if(card.parentNode) card.parentNode.removeChild(card);
        var box=document.querySelector('.list');
        if(!box||box.querySelector('.card')) return;
        var curEl=document.getElementById('fav-page');
        var cur=parseInt(curEl&&curEl.textContent||'1',10)||1;
        var last=(typeof pages==='number'&&pages>0)?pages:1;
        if(n>0){
          if(cur>last){ location.replace(MSG.favPageUrl+last+'&t=${encodeURIComponent(token)}'); return; }
          box.innerHTML='<div class="empty">'+MSG.emptyPage+'<br><a href="'+MSG.favPageUrl+last+'&t=${encodeURIComponent(token)}">'+MSG.goPage.replace('##N##',last)+'</a></div>';
          var pg=document.querySelector('.pager');
          if(pg&&pg.parentNode) pg.parentNode.removeChild(pg);
          return;
        }
        // 一张不剩：标题里的「我的收藏 · 0」和空态说的是同一件事，留一个就够。
        var h=document.getElementById('fav-head');
        if(h) h.style.display='none';
        box.innerHTML='<div class="empty">'+MSG.noFavs
          +'<br><a href="'+MSG.trendingUrl+'">'+MSG.pickOne+'</a></div>';
        var pager=document.querySelector('.pager');
        if(pager&&pager.parentNode) pager.parentNode.removeChild(pager);
      }
      document.querySelectorAll('.fav-form').forEach(function(f){
        f.addEventListener('submit',function(e){
          e.preventDefault();
          var repo=f.getAttribute('data-repo'), action=f.getAttribute('data-action');
          var btn=f.querySelector('button'), card=f.closest('.card');
          // 心形是开关：点已点亮的那个 = 撤销；点另一个 = 覆盖。收藏仍是单向切换。
          var isHeart=(action==='like'||action==='dislike');
          var current=card?(card.getAttribute('data-feedback')||''):'';
          var next=isHeart?(current===action?'':action):action;
          var postAction=(isHeart&&next==='')?'clear':next;
          // 收藏按钮的图标和文案两套都渲在 DOM 里，这里只翻 class 和 data-action。
          // 不拼字符串：拼过一次就会出现「文字翻回收藏、星星还是实心」的自相矛盾。
          var setFav=function(on){
            if(!btn) return;
            if(on) btn.classList.add('on'); else btn.classList.remove('on');
            f.setAttribute('data-action', on?'unfavorite':'favorite');
          };
          // 心形两态互斥；不感兴趣收成一行。展开只是看看，不撤信号。
          var setFeedback=function(kind){
            if(!card) return;
            var like=card.querySelector('form[data-action="like"] button');
            var dislike=card.querySelector('form[data-action="dislike"] button');
            if(like){ if(kind==='like') like.classList.add('on'); else like.classList.remove('on'); }
            if(dislike){ if(kind==='dislike') dislike.classList.add('on'); else dislike.classList.remove('on'); }
            card.setAttribute('data-feedback',kind||'');
            if(kind==='dislike'&&card.getAttribute('data-collapsible')!=='false') card.classList.add('is-collapsed');
            else card.classList.remove('is-collapsed');
          };
          var body=new URLSearchParams(); body.set('repo',repo);
          show(MSG.proc,true);
          if(btn) btn.disabled=true;
          fetch('/api/panel?view=mobile&action='+postAction+'&tab=${encodeURIComponent(current)}&t=${encodeURIComponent(token)}',{
            method:'POST',headers:{'content-type':'application/x-www-form-urlencoded'},body:body
          }).then(function(r){return r.json();}).then(function(j){
            // 未绑定/授权过期：后端把授权链接带回来，弹出带绑定入口的提醒，不自动跳走。
            // 收藏遇到授权过期时本地已经收藏成功（j.ok=true），顺手把按钮点亮。
            if(j.needBind){
              if(btn) btn.disabled=false;
              if(j.ok&&!isHeart&&action==='favorite') setFav(true);
              if(j.url) showBind(j.message,j.url); else show(j.message,false);
              return;
            }
            if(!j.ok){ if(btn) btn.disabled=false; show(j.message,false); return; }
            if(isHeart){
              setFeedback(next);
              if(btn) btn.disabled=false;
              show(j.message,true);
              return;
            }
            // 成功就地改可见状态：等网络往返的这一拍里，按钮还是「取消收藏」、
            // 卡片还在原位，最容易被当成没生效。
            if(action==='unfavorite'){
              if(onFav&&card){
                // 先淡出 160ms 再摘：卡片凭空消失会让人怀疑点错了行，看得见它走才踏实。
                card.classList.add('leaving');
                var totalEl=document.getElementById('fav-total');
                var pagesEl=document.getElementById('fav-pages');
                var n=(typeof j.remaining==='number')
                  ? j.remaining
                  : (parseInt(totalEl&&totalEl.textContent||'1',10)||1)-1;
                if(n<0) n=0;
                if(totalEl) totalEl.textContent=String(n);
                if(pagesEl&&typeof j.pages==='number') pagesEl.textContent=String(j.pages);
                setTimeout(function(){ dropCard(card,n,j.pages); },160);
              } else {
                // 热榜/机会页：榜单条目不会因为「不收藏了」而从榜上消失，
                // 只把按钮整套翻回未收藏——卡片留在原位。
                setFav(false);
              }
            } else if(action==='favorite'){
              setFav(true);
            }
            if(btn) btn.disabled=false;
            show(j.message,true);
          }).catch(function(){ if(btn) btn.disabled=false; show(MSG.net,false); });
        });
      });
      // 已收起的机会卡：点整行展开，只是查看，不撤「不感兴趣」信号。
      document.querySelectorAll('.card-stub').forEach(function(s){
        s.addEventListener('click',function(){
          var card=s.closest('.card');
          if(card) card.classList.remove('is-collapsed');
        });
      });
      // 新用户首屏的偏好表单：topics 是多选，同名 key 必须 append 而不是覆盖。
      // 保存后整页刷新，空态会带上已选方向与明天的说明。
      document.querySelectorAll('form[data-panel-action]').forEach(function(f){
        f.addEventListener('submit',function(e){
          e.preventDefault();
          var fd=new FormData(f), body=new URLSearchParams();
          fd.forEach(function(v,k){ body.append(k,String(v)); });
          var action=f.getAttribute('data-panel-action');
          fetch('/api/panel?view=mobile&action='+action+'&t=${encodeURIComponent(token)}',{
            method:'POST',headers:{'content-type':'application/x-www-form-urlencoded'},body:body
          }).then(function(r){return r.json();}).then(function(j){
            show(j.message,j.ok);
            if(j.ok){ keep(j.message); setTimeout(function(){location.reload();},800); }
          }).catch(function(){ show(MSG.net,false); });
        });
      });
      // 换一批：服务端重跑一次联想（排除已展示/已领），成功后整页刷新——
      // 新的一批会排到今天那组的最前面，用户一眼看到新的。
      document.querySelectorAll('[data-shuffle]').forEach(function(b){
        b.addEventListener('click',function(){
          if(b.disabled) return;
          var old=b.textContent;
          b.disabled=true; b.textContent=MSG.shuffleBusy;
          fetch('/api/panel?view=mobile&action=shuffle&t=${encodeURIComponent(token)}',{
            method:'POST',headers:{'content-type':'application/x-www-form-urlencoded'},body:''
          }).then(function(r){return r.json();}).then(function(j){
            show(j.message,j.ok);
            if(j.ok){ keep(j.message); location.reload(); }
            else { b.disabled=false; b.textContent=old; }
          }).catch(function(){ show(MSG.net,false); b.disabled=false; b.textContent=old; });
        });
      });
      // 页码跳转：输入框敲个数字回车就走，比连点上一页/下一页快
      document.querySelectorAll('form[data-page-form]').forEach(function(f){
        f.addEventListener('submit',function(e){
          e.preventDefault();
          var input=f.querySelector('input[name="page"]');
          var pages=parseInt(f.getAttribute('data-pages')||'1',10)||1;
          var n=parseInt((input&&input.value)||'1',10);
          if(!isFinite(n)) n=1;
          n=Math.min(Math.max(1,n),pages);
          var tab=f.getAttribute('data-tab')||'favorites';
          location.href='/api/panel?view=mobile&tab='+encodeURIComponent(tab)+'&page='+n+'&t=${encodeURIComponent(token)}';
        });
      });
      // 展开更多：纯前端切换，不重新请求
      document.querySelectorAll('.more-btn[data-fold],.taste-btn[data-fold]').forEach(function(b){
        b.addEventListener('click',function(){
          var box=document.getElementById(b.getAttribute('data-fold'));
          if(!box) return;
          var open=box.style.display==='block';
          box.style.display=open?'none':'block';
          var back=b.getAttribute('data-open')||MSG.foldMore.replace('##N##',b.getAttribute('data-rest'));
          var close=b.getAttribute('data-close')||MSG.foldClose;
          b.textContent=open?back:close;
        });
      });
      // 像素滚动条：宽度/位置跟 .read-list 的真实滚动同步；不溢出就藏起来。
      function syncReadScroll(sc){
        var list=sc.previousElementSibling;
        if(!list||!list.classList||!list.classList.contains('read-list')) return;
        var max=list.scrollWidth-list.clientWidth;
        if(max<=1){ sc.classList.remove('on'); return; }
        sc.classList.add('on');
        var thumb=sc.firstElementChild; if(!thumb) return;
        var track=sc.clientWidth;
        var tw=Math.max(18,Math.round(track*list.clientWidth/list.scrollWidth));
        thumb.style.width=tw+'px';
        thumb.style.transform='translateX('+Math.round((track-tw)*list.scrollLeft/max)+'px)';
      }
      document.querySelectorAll('.read-scroll').forEach(function(sc){
        var list=sc.previousElementSibling;
        if(!list) return;
        list.addEventListener('scroll',function(){ syncReadScroll(sc); },{passive:true});
        window.addEventListener('resize',function(){ syncReadScroll(sc); });
        syncReadScroll(sc);
        var thumb=sc.firstElementChild;
        if(!thumb) return;
        var dragging=false, startX=0, startLeft=0, span=0, maxScroll=0;
        thumb.addEventListener('pointerdown',function(e){
          dragging=true; startX=e.clientX; startLeft=list.scrollLeft;
          span=sc.clientWidth-thumb.offsetWidth;
          maxScroll=list.scrollWidth-list.clientWidth;
          // 拖动时关掉 scroll-snap，否则每移一下都被吸到卡片边缘
          list.classList.add('dragging');
          try{ thumb.setPointerCapture(e.pointerId); }catch(err){}
          e.preventDefault();
        });
        thumb.addEventListener('pointermove',function(e){
          if(!dragging||span<=0) return;
          list.scrollLeft=startLeft+((e.clientX-startX)/span)*maxScroll;
          syncReadScroll(sc);
        });
        function endDrag(e){
          if(!dragging) return;
          dragging=false;
          list.classList.remove('dragging');
          try{ thumb.releasePointerCapture(e.pointerId); }catch(err){}
        }
        thumb.addEventListener('pointerup',endDrag);
        thumb.addEventListener('pointercancel',endDrag);
        // 点轨道空白：按点击位置跳到对应进度
        sc.addEventListener('click',function(e){
          if(e.target===thumb) return;
          var rect=sc.getBoundingClientRect();
          if(rect.width<=0) return;
          var ratio=(e.clientX-rect.left)/rect.width;
          list.scrollLeft=ratio*(list.scrollWidth-list.clientWidth);
          syncReadScroll(sc);
        });
      });
      window.addEventListener('load',function(){
        document.querySelectorAll('.read-scroll').forEach(function(sc){ syncReadScroll(sc); });
      });
    })();
    </script>`;
  // 面板 URL 带签名 token，不鼓励直接转发；但微信从任意页面都会抓标题/首图，
  // 给一套通用说明和公开图标，至少别只剩一个「Pulse」。
  const base = baseUrl?.replace(/\/+$/, '');
  const share: ShareMeta = {
    title: tx(lang, 'Pulse · 每天一份中文 GitHub 热榜简报', 'Pulse · a daily GitHub trending digest'),
    description: tx(
      lang,
      '每天从 GitHub 热榜里挑几条值得看的项目，用中文写简介和「适合谁」。',
      'A few worth-reading GitHub projects each day, with a short intro and who it’s for.',
    ),
    image: brandAvatarUrl(base),
  };
  return mobileDocument({
    title: tx(lang, 'Pulse · 我的简报', 'Pulse · My digest'),
    lang,
    body: `${tabs(current, token, lang)}${body}${githubCatFooterH5(lang)}`,
    script,
    share,
  });
}

/** 供 handler 调用：按 Tab 只取需要的数据，组装。 */
export async function renderMobilePanelAsync(
  userid: string,
  token: string,
  tab: string,
  baseUrl: string,
  page = 1,
  lang: UiLang = 'zh',
): Promise<string> {
  const validTabs = new Set(['opportunity', 'trending', 'favorites', 'account']);
  const current = validTabs.has(tab) ? tab : 'opportunity';
  // 收藏状态只在需要按钮的两个 Tab 查，收藏页自己那份就是全集；
  // 红心状态只有机会页要（热榜/收藏没有反馈按钮）。
  const [favorited, feedback] = await Promise.all([
    current === 'opportunity' || current === 'trending'
      ? favoriteNames(userid)
      : Promise.resolve(new Set<string>()),
    current === 'opportunity'
      ? mobileFeedback(userid)
      : Promise.resolve(new Map<string, FeedbackKind>()),
  ]);
  const ctx: CardCtx = { userid, token, baseUrl, favorited, feedback, lang };
  let body: string;
  if (current === 'opportunity') body = await opportunityView(userid, token, ctx);
  else if (current === 'trending') body = await trendingView(userid, ctx, page);
  else if (current === 'favorites') body = await favoritesView(userid, ctx, page);
  else body = await accountView(userid, token, lang);
  return renderMobilePanel(userid, token, tab, body, baseUrl, lang);
}
