import { waitUntil } from '@vercel/functions';
import { readAssociationArchives, ASSOCIATION_ARCHIVE_DAYS } from '../agent/association-archive.js';
import { DIRECTIONS } from '../agent/directions.js';
import { normalizePreferences } from '../agent/preferences.js';
import { readSubscription } from '../agent/subscription-store.js';
import { shanghaiToday } from '../agent/time.js';
import { PRESETS, TIER_LABELS, type LlmPreset } from '../agent/user-llm.js';
import { escapeHtml } from '../http/html.js';
import { buildAuthorizeUrl } from '../github/oauth.js';
import { loadBindingAuth } from '../github/stars.js';
import { displayRepoName } from '../shared/repo-display.js';
import { shortStars } from '../shared/news.js';
import {
  associationRuleReason,
  isGenericAssociationReason,
  splitAssociationCard,
} from '../shared/association-card.js';
import { looksChinese } from '../agent/repo-summary.js';
import { pixelIcon, plantIcon } from './pixel-icons.js';
import { signPixelRepo } from './pixel-sign.js';
import { githubCatFooterH5 } from './github-cat.js';
import { lockOpportunity, readClaims, readRecentClaims } from './opportunity-claim.js';
import { readSentDigests, type SentDigest } from '../agent/sent-digest.js';
import { readGrowth, type GrowthState } from './growth.js';
import { readShuffleGate } from './opportunity-shuffle.js';
import { buildClickLink } from './click.js';
import { ensureDailyDraw, readTarotCollection } from '../tarot/draw.js';
import {
  tarotBlock,
  tarotCollectionBlock,
  tarotJoinQr,
  tarotScript,
} from './tarot-view.js';
import {
  favoriteNames,
  ensureRepoMeta,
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
import type { ShareMeta } from './share-meta.js';
import type { FeedbackKind } from '../agent/taste.js';

/**
 * 移动端面板：机会/热榜/收藏/我的 四 Tab，浅色像素语言。
 *
 * 机会页首屏「顶金币」是每日领取仪式：服务端从当天归档锁定一个未领项目，
 * 前端吃金币只是揭晓动画；领取落 opp-claim 记录（用户×日期），
 * 退出重进读得到，领完就没有游戏——防无限刷。
 *
 * 条数有两套逻辑，刻意分开：
 * - 推送：企业微信一条 news 最多 8 篇，digestCount 封顶 8（见 preferences.ts）；
 * - 页面：不封顶。默认先露 3 / 10 条，剩下的「展开」看，不让 8 这个数字限制阅读。
 */

/** 机会页每天先露几张卡，剩下的折叠。 */
const OPP_HEAD = 3;

function tabs(current: string, token: string): string {
  const items: Array<[string, string, string]> = [
    ['opportunity', '机会', 'gem'],
    ['trending', '热榜', 'fire'],
    ['favorites', '收藏', 'starFill'],
    ['account', '我的', 'person'],
  ];
  return `<div class="tabs">${items
    .map(([key, label, icon]) => {
      const url = `/api/panel?view=mobile&tab=${key}&t=${encodeURIComponent(token)}`;
      return `<a class="tab ${current === key ? 'on' : ''}" href="${url}">${pixelIcon(icon)}<span class="txt">${label}</span></a>`;
    })
    .join('')}</div>`;
}

interface CardCtx {
  userid: string;
  token: string;
  baseUrl: string;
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
  /** 不感兴趣时是否允许收起；顶金币的奖品卡传 false（刚抽到就藏起来很怪）。 */
  collapsible?: boolean;
}

/**
 * 收藏按钮：两种状态（已收藏 / 未收藏）的图标和文案**一起**渲进 DOM，靠 `.on` 切。
 *
 * 早先只渲当前状态，点完由前端改 `textContent`——文字翻回「收藏」了，星星还是实心黄星，
 * 按钮自己在说两件事。现在前端只翻 class，图标和文字永远同进同退，也不用再拼字符串。
 */
function favButton(faved: boolean): string {
  return `<button type="submit" class="pix-btn${faved ? ' on' : ''}">
      <span class="fav-yes">${pixelIcon('starFill', 12)}<span>取消收藏</span></span>
      <span class="fav-no">${pixelIcon('star', 12)}<span>收藏</span></span>
    </button>`;
}

/**
 * 心形按钮：静止态是空心，点下去才点亮。
 *
 * 图标是状态不是动作说明：感兴趣 → 红实心，不感兴趣 → 灰裂心；
 * 文案不动（「感兴趣 / 不感兴趣」），避免点亮时按钮宽度跳一下。
 * 两套图标都渲进 DOM，前端只翻 `.on`——和收藏按钮同一套做法。
 */
function heartButton(kind: FeedbackKind, active: boolean): string {
  const label = kind === 'like' ? '感兴趣' : '不感兴趣';
  const onIcon = kind === 'like' ? 'heartFill' : 'heartBroken';
  return `<button type="submit" class="pix-btn heart-btn ${kind}-btn${active ? ' on' : ''}">
      <span class="heart-on">${pixelIcon(onIcon, 12)}<span>${escapeHtml(label)}</span></span>
      <span class="heart-off">${pixelIcon('heart', 12)}<span>${escapeHtml(label)}</span></span>
    </button>`;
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
  const description = repo.longDescription?.trim() || repo.description?.trim() || '';
  const fit = repo.fitFor?.trim() ?? '';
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
    ? `<div class="fit-line"><span class="tag fit">适合：${escapeHtml(fit)}</span></div>`
    : '';
  const starMeta =
    repo.stars > 0
      ? `<div class="meta"><span>★ ${repo.stars.toLocaleString()}</span></div>`
      : '';
  const topline = `<div class="topline">${name}${starMeta}</div>`;
  // 收起态：只留一行「已收起 · 展开」，仓库名还在，用户知道藏的是谁。
  // 整行是按钮，点一下就地展开——不撤反馈信号，也不发请求。
  const stub = opts.feedback
    ? `<button type="button" class="card-stub" aria-label="展开已收起的卡片">
        ${pixelIcon('heartBroken', 12)}
        <span class="stub-name">${escapeHtml(shown)}</span>
        <span class="stub-note">已收起</span>
        <span class="stub-expand">展开</span>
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
          ${favButton(faved)}
        </form>
        ${opts.feedback
          ? `<form class="fav-form" data-repo="${escapeHtml(repo.fullName)}" data-action="like">
          ${heartButton('like', kind === 'like')}
        </form>
        <form class="fav-form" data-repo="${escapeHtml(repo.fullName)}" data-action="dislike">
          ${heartButton('dislike', kind === 'dislike')}
        </form>`
          : ''}
      </div>
    </div>
  </div>`;
}

/**
 * 金币奖品占位：先把位置占住（第三张），但不泄露是哪家。
 *
 * 之前是直接把奖品从列表里抽走，用户会看到「说找了三个，怎么只有两个」。
 * 现在奖品仍占一个卡位，只是内容锁着；揭晓后服务端按正常卡片重新渲染。
 */
function lockedPrizeCard(): string {
  return `<div class="card locked" role="note" aria-label="金币奖励，接住金币后揭晓">
    <span class="lk-ico">${pixelIcon('coin', 20)}</span>
    <span class="lk-txt"><b>金币奖励</b>接住金币后揭晓 · 多一个机会</span>
  </div>`;
}

/** 前面的照常显示，其余折进一个可展开块（不用二次请求，纯前端展开）。 */
function folded(cards: string[], head: number, foldId: string): string {
  if (cards.length <= head) return cards.join('');
  const rest = cards.slice(head).join('');
  return `${cards.slice(0, head).join('')}
    <div class="fold" id="${foldId}">${rest}</div>
    <button type="button" class="more-btn" data-fold="${foldId}" data-rest="${cards.length - head}">展开其余 ${cards.length - head} 个 ↓</button>`;
}

/**
 * 首页顶部**唯一**一块「槽位」：今日机会 + 成长进度，是同一块的两面。
 *
 * 早先这里是两块独立面板（金币一块、成长一块），手风琴切换。问题是它俩说的是
 * 同一件事——今天领没领、连着几天——却各占一个 48px 的头和一份展开体，
 * 首屏真正有用的机会列表被挤到第二屏。合并后只剩一个头，点开才占位。
 *
 * 两种模式（`data-mode`），同一时刻只显示一种：
 * - `play`：今天还没领，展开是吃金币 + 揭晓卡；
 * - `grow`：今天领过了（或没项目可领），展开是成长卡。
 * 领完金币就地切 `grow`，不刷新页面、不新增块——原来「原地替换」的动效保留。
 */
function paneOpenAttr(open: boolean): string {
  return open ? '1' : '0';
}

interface OppPick {
  fullName: string;
  htmlUrl: string;
  stars: number;
  language: string | null;
  /** 推荐理由：卡片上单独一行，替代原来的主题标签。 */
  reason: string;
  /** 卡片标题：中文简介；没有时留空，退回流仓库名当标题。 */
  description: string;
}

function oppPane(
  ctx: CardCtx,
  pick: OppPick | null,
  claimedToday: number,
  growth: GrowthState | null,
  open: boolean,
): string {
  // 有项目、今天还没领 → 可玩；其余情况直接给成长卡（今天已经完成的仪式不重播）
  const mode = pick !== null && claimedToday === 0 ? 'play' : 'grow';

  const ico = growth
    ? `<span class="ph-ico ph-plant">${plantIcon(growth.level, 1)}</span>`
    : `<span class="ph-ico">${pixelIcon('coin', 22)}</span>`;
  const title = growth ? `连续 ${growth.days} 天` : '今日机会';
  const sub = growth
    ? growth.claimedToday
      ? `今天 +1 · Lv.${growth.level} ${escapeHtml(growth.name)} · ${
          growth.nextName === null ? '已满级' : `再 ${growth.toNext} 天`
        }`
      : `Lv.${growth.level} ${escapeHtml(growth.name)} · 今天还没领`
    : '接住金币就领一个';

  const playSlot =
    mode === 'play' && pick
      ? `<div class="slot slot-play">
      <div class="pane-tip">点屏幕左右两侧 · 接住第一个就解锁，后面两个纯属手痒</div>
      <div class="coinfield" id="coinfield">
        <span class="coin-cloud a"></span><span class="coin-cloud b"></span>
        <span class="coin-bush a"></span><span class="coin-bush b"></span>
        ${pixelIcon('person', 36).replace('<svg', '<svg class="coin-player"')}
        <span class="coin roam" id="coin">${pixelIcon('coin', 18)}</span>
      </div>
      <div class="coin-win" id="coin-win" hidden>叮！解锁了金币里的机会 ✦</div>
      <div class="reveal" id="coin-reveal">
        <div class="list">${repoCard(
          {
            fullName: pick.fullName,
            description: pick.description,
            stars: pick.stars,
            htmlUrl: pick.htmlUrl,
            language: pick.language,
          },
          [pick.fullName],
          ctx,
          { reason: pick.reason, feedback: true, collapsible: false },
        )}</div>
      </div>
    </div>`
      : '';

  // 五档都预渲进 DOM：领完金币时前端直接换 svg，不用再请求一次。
  // 第一天（growth 为 null）也要渲：领完是就地长出来，不是刷新一下才看到种子。
  const gv: GrowthState = growth ?? {
    days: 0,
    level: 1,
    name: '种子',
    toNext: 1,
    nextName: '种子',
    pct: 0,
    claimedToday: false,
  };
  const stages = [1, 2, 3, 4, 5]
    .map((lv) => `<template data-stage="${lv}">${plantIcon(lv, 2)}</template>`)
    .join('');
  const growSlot = `<div class="slot slot-grow">
      <div class="grow-card">
        <div class="grow-stage" id="grow-stage">
          <span class="tuft x"></span><span class="tuft y"></span>
          <div class="pw"><div class="pz old"></div><div class="pz new" id="grow-plant">${plantIcon(gv.level, 2)}</div></div>
          <div class="grow-buddy">${pixelIcon('person', 27)}</div>
        </div>
        <div class="grow-info">
          <div class="grow-bar${gv.pct === 100 ? ' full' : ''}"><i style="width:${gv.pct}%"></i></div>
          <div class="grow-next" id="grow-tail">${escapeHtml(
            growth === null ? '再 1 天 · 小苗' : gv.nextName === null ? '已满级' : `再 ${gv.toNext} 天 · ${gv.nextName}`,
          )}</div>
          <div class="grow-today" id="grow-today">${
            gv.claimedToday
              ? '<b>今天 +1</b>'
              : gv.nextName === null
                ? '今天还没领'
                : '今天还没领，玩一把 +1'
          }</div>
        </div>
      </div>
      ${stages}
    </div>`;

  return `<section class="pane" id="pane-opp" data-open="${paneOpenAttr(open)}" data-mode="${mode}"
    data-lv="${growth?.level ?? 0}" data-days="${growth?.days ?? 0}">
    <button type="button" class="pane-head" data-pane-toggle="opp">
      ${ico}
      <span class="ph-txt"><b>${escapeHtml(title)}</b><em>${sub}</em></span>
      <span class="ph-arrow"></span>
    </button>
    <div class="pane-body">${playSlot}${growSlot}</div>
  </section>`;
}

/**
 * 机会页脚本：折叠 + 吃金币 + 领完就地切到成长卡。
 *
 * 关键点：领完**不刷新页面**。刷新会黑一下，正好把升级动画吃掉；
 * 服务端在 claim 的响应里已经把新的成长状态带回来了，前端就地换。
 * 也没有「另一块面板」要展开——同一块切 `data-mode` 就行。
 */
function opportunityScript(token: string, userName: string, lock: string): string {
  return `<script>
(function(){
  var TOKEN='${encodeURIComponent(token)}';
  var USER='${escapeHtml(userName)}';
  var LOCK='${escapeHtml(lock)}';
  var pane=document.getElementById('pane-opp');

  function setOpen(open){
    if(pane) pane.setAttribute('data-open', open?'1':'0');
  }
  function setMode(m){
    if(pane) pane.setAttribute('data-mode', m);
  }
  if(pane){
    var head=pane.querySelector('.pane-head');
    if(head) head.addEventListener('click', function(){
      setOpen(pane.getAttribute('data-open')!=='1');
    });
  }

  // ---- 吃金币 ----
  var field=document.getElementById('coinfield');
  var coin=document.getElementById('coin');
  var win=document.getElementById('coin-win');
  var reveal=document.getElementById('coin-reveal');
  if(field&&coin&&win&&reveal){
    var player=field.querySelector('.coin-player'), x=12, jumping=false, lastTouch=0;
    var combo=0, TOTAL=3, pendingGrowth=null, entered=false;
    function burst(){
      var r=coin.getBoundingClientRect(), f=field.getBoundingClientRect();
      [[-18,-16],[0,-22],[18,-16],[-14,6],[14,6]].forEach(function(d){
        var s=document.createElement('span'); s.className='spark';
        s.style.left=(r.left-f.left+5)+'px'; s.style.top=(r.top-f.top+5)+'px';
        s.style.setProperty('--dx',d[0]+'px'); s.style.setProperty('--dy',d[1]+'px');
        field.appendChild(s); setTimeout(function(){s.remove();},500);
      });
    }
    /** 下一枚金币：把 roam 动画去掉再加回去，否则改了 display 动画也不会重新跑。 */
    function spawnCoin(){
      coin.style.display='';
      coin.classList.remove('roam');
      void coin.offsetWidth;
      coin.classList.add('roam');
    }
    // 成长面板什么时候接管：连击打完就切；用户不玩了，3.2 秒后也切。
    // 不能一接到第一个就切——那样还没接的第二个金币会跟着整块面板一起消失。
    function flush(){
      if(entered||!pendingGrowth) return;
      entered=true; enterGrowth(pendingGrowth);
    }
    function claim(repo, keptLock, tries){
      var body=new URLSearchParams(); body.set('repo',repo); body.set('lock',keptLock);
      fetch('/api/panel?view=mobile&action=claim&t='+TOKEN,{
        method:'POST',headers:{'content-type':'application/x-www-form-urlencoded'},body:body,
        // 揭晓后用户可能马上切走/关页：keepalive 让请求继续发完。
        keepalive:true
      }).then(function(r){
        return r.json().then(function(j){ return {j:j,status:r.status}; });
      }).then(function(res){
        // 锁定凭证过期/被篡改：重试和补交都没意义，直接清掉待领。
        if(res.status===400||res.status===403){
          try{localStorage.removeItem('pulse_opp_pending');}catch(e){}
          return;
        }
        if(!res.j||!res.j.ok) throw new Error('claim failed');
        try{localStorage.removeItem('pulse_opp_pending');}catch(e){}
        if(res.j.growth){ pendingGrowth=res.j.growth; setTimeout(flush, 3200); }
      }).catch(function(){
        // 没落库就不能当领到：记下待领，下次打开补交；本次最多再试两次。
        // 否则服务端仍认为未领，下一次渲染又会把奖品藏起来——用户会以为它消失了。
        try{localStorage.setItem('pulse_opp_pending',JSON.stringify({repo:repo,lock:keptLock}));}catch(e){}
        if(tries<2) setTimeout(function(){ claim(repo,keptLock,tries+1); },700);
      });
    }
    function checkCatch(){
      var c=coin.getBoundingClientRect(), p=player.getBoundingClientRect();
      if(Math.abs((c.left+c.width/2)-(p.left+p.width/2))>=26) return;
      combo++;
      coin.style.display='none';
      burst();
      // **第一个就解锁**：奖励不该被游戏挡住。后面两个纯粹是手痒，接不接都行。
      if(combo===1){
        reveal.classList.add('on');
        claim(USER,LOCK,0);
      }
      win.hidden=false;
      win.textContent=combo===1?'叮！解锁了金币里的机会 ✦':'连击 ×'+combo+' ✦';
      if(combo<TOTAL){
        setTimeout(spawnCoin, 420);
      } else {
        win.textContent='连击 ×'+TOTAL+'！今天的运气不错 ✦';
        setTimeout(flush, 700);
      }
    }
    function onTap(e){
      if(combo>=TOTAL||jumping) return;
      var isTouch=!!e.touches;
      if(!isTouch && Date.now()-lastTouch<700) return;
      if(isTouch) lastTouch=Date.now();
      var cx=isTouch?e.touches[0].clientX:e.clientX;
      var mid=field.getBoundingClientRect().left+field.clientWidth/2;
      x=Math.max(2,Math.min(field.clientWidth-30,x+(cx<mid?-16:16)));
      player.style.left=x+'px';
      jumping=true;
      player.classList.remove('jump'); void player.offsetWidth; player.classList.add('jump');
      setTimeout(checkCatch,210);
      setTimeout(function(){ player.classList.remove('jump'); jumping=false; },440);
    }
    field.addEventListener('click',onTap);
    field.addEventListener('touchstart',onTap,{passive:true});
    // 上次揭晓后没来得及落库（关页/断网）：这次打开补交，避免奖品「又回去了」。
    try{
      var pend=JSON.parse(localStorage.getItem('pulse_opp_pending')||'null');
      if(pend&&pend.repo&&pend.lock) claim(pend.repo,pend.lock,1);
    }catch(e){}
  }

  // ---- 成长卡（和金币同一块，靠 data-mode 切） ----
  var paneGrow=document.getElementById('pane-opp');

  function tpl(lv){
    var t=paneGrow&&paneGrow.querySelector('template[data-stage="'+lv+'"]');
    return t?t.innerHTML:'';
  }
  // SVGElement 没有 offsetLeft/offsetWidth，只能用 rect 相减
  function absPos(el, stage){
    var a=el.getBoundingClientRect(), b=stage.getBoundingClientRect();
    return {x:a.left-b.left-stage.clientLeft, y:a.top-b.top-stage.clientTop, w:a.width, h:a.height};
  }
  function spark(stage,x,y,cls,o){
    o=o||{};
    var s=document.createElement('span'); s.className='p '+cls;
    s.style.left=x+'px'; s.style.top=y+'px';
    s.style.animation=(o.anim||'drift')+' '+(o.dur||800)+'ms '+(o.ease||'linear')+' both';
    if(o.delay) s.style.animationDelay=o.delay+'ms';
    if(o.dx!==undefined) s.style.setProperty('--dx',o.dx+'px');
    if(o.dy!==undefined) s.style.setProperty('--dy',o.dy+'px');
    if(o.rx!==undefined) s.style.setProperty('--rx',o.rx+'px');
    if(o.fall!==undefined) s.style.setProperty('--fall',o.fall+'px');
    stage.appendChild(s);
    setTimeout(function(){ s.remove(); }, (o.dur||800)+(o.delay||0)+120);
  }

  /** 从 fromLv 长到 toLv：新的一档从下往上揭开，再按档位放专属的小动作。 */
  function plantAnim(stage, fromLv, toLv){
    var pzv=stage.querySelector('.pz.new'), pzo=stage.querySelector('.pz.old');
    if(!pzv||!pzo) return;
    if(fromLv>0){ pzo.innerHTML=tpl(fromLv); pzo.style.opacity=1; } else { pzo.style.opacity=0; }
    pzv.innerHTML=tpl(toLv);
    pzv.style.transition='none';
    pzv.style.clipPath='inset(100% 0 0 0)';
    void pzv.offsetWidth;
    pzv.style.transition='clip-path 900ms steps(7)';
    pzv.style.clipPath='inset(0 0 0 0)';
    setTimeout(function(){ pzo.style.opacity=0; }, 920);

    var svg=pzv.querySelector('svg');
    if(!svg) return;
    var pos=absPos(svg,stage), cx=pos.x+pos.w/2, ground=stage.clientHeight-8;

    if(toLv===1){
      // 第一天：种子顶开土，没有叶子也没有花
      [[-5,0],[1,1],[6,-1]].forEach(function(d,k){
        spark(stage,cx+d[0],ground-3,'dirt',{anim:'pop',dx:d[1],dur:640,delay:k*50});
      });
    }
    if(toLv===2){
      [[-6,-2],[0,2],[7,0]].forEach(function(d,k){
        spark(stage,cx+d[0],ground-3,'dirt',{anim:'pop',dx:d[1],dur:640,delay:k*45});
      });
      spark(stage,cx-3,ground-8,'leaf',{dx:-11,dy:-17,dur:900,delay:680});
      spark(stage,cx+4,ground-8,'leaf',{dx:10,dy:-20,dur:900,delay:740});
    }
    if(toLv===3){
      spark(stage,cx+7,ground-15,'leaf',{anim:'fly',dx:44,dy:22,dur:920,ease:'ease-in'});
      [[-9,-9],[0,-14],[8,-7],[-14,-2],[15,-1]].forEach(function(d,k){
        spark(stage,cx+d[0],ground-20,'pollen',{dx:d[0]*2.2,dy:d[1],dur:820,delay:620+k*30});
      });
    }
    if(toLv===4){
      [[-7,0],[2,3],[8,-2]].forEach(function(d,k){
        spark(stage,cx+d[0],ground-19,'petal',{anim:'fly',dx:-8+k*15,dy:34+k*8,dur:1150+k*140,delay:k*70,ease:'ease-in'});
      });
      [[-12,-30],[10,-33],[0,-38]].forEach(function(d,k){
        spark(stage,cx+d[0],ground+d[1],'leaf',{dx:d[0]*0.5,dy:-10,dur:760,delay:1050+k*50});
      });
    }
    if(toLv===5){
      [[-8,13],[7,18],[-2,27]].forEach(function(d,k){
        var fy=pos.y+d[1];
        spark(stage,cx+d[0],fy,'fruit',{anim:'drop',fall:ground-3-fy,rx:(k===1?-52:(k===2?68:58)),dur:1600,delay:960+k*230});
      });
      [[-14,-40],[12,-44],[0,-48],[16,-30]].forEach(function(d,k){
        spark(stage,cx+d[0],ground+d[1],'gold',{dx:d[0]*0.4,dy:-12,dur:900,delay:820+k*60});
      });
    }
  }

  /** 领完金币：更新数字、就地把金币换成成长卡，跨档就播升级。 */
  function enterGrowth(g){
    if(!paneGrow){ location.reload(); return; }
    var prevLv=parseInt(paneGrow.getAttribute('data-lv')||'0',10)||0;
    paneGrow.setAttribute('data-lv',g.level);
    paneGrow.setAttribute('data-days',g.days);
    var b=paneGrow.querySelector('.ph-txt b'), em=paneGrow.querySelector('.ph-txt em');
    if(b) b.textContent='连续 '+g.days+' 天';
    if(em) em.textContent='今天 +1 · Lv.'+g.level+' '+g.name+' · '+(g.nextName?('再 '+g.toNext+' 天'):'已满级');
    // 第一天头部还是金币图标，领完要换成这一档的植物——否则「升级了」看不出来
    var ico=paneGrow.querySelector('.ph-ico');
    if(ico&&tpl(g.level)){ ico.className='ph-ico ph-plant'; ico.innerHTML=tpl(g.level); }
    var tail=document.getElementById('grow-tail');
    if(tail) tail.textContent=g.nextName?('再 '+g.toNext+' 天 · '+g.nextName):'已满级';
    var today=document.getElementById('grow-today');
    if(today) today.innerHTML=g.claimedToday?'<b>今天 +1</b>':'今天还没领';
    var bar=paneGrow.querySelector('.grow-bar');
    if(bar){ bar.classList.toggle('full',g.pct===100); var i=bar.querySelector('i'); if(i) i.style.width=g.pct+'%'; }
    // 同一块面板换模式：先切（stage 有尺寸才量得到坐标），再播动画
    setMode('grow');
    setOpen(true);
    var stage=document.getElementById('grow-stage');
    if(stage&&g.level>prevLv) plantAnim(stage,prevLv,g.level);
    else if(stage){ var n=stage.querySelector('.pz.new'); if(n&&tpl(g.level)) n.innerHTML=tpl(g.level); }
  }
  window.__enterGrowth=enterGrowth;
})();
</script>`;
}

/** 机会页：顶部唯一一块（今日机会 / 成长进度，可折叠）+ 按日期往下堆的归档。 */
async function opportunityView(userid: string, token: string, ctx: CardCtx): Promise<string> {
  // 窗口和归档 TTL (14 天) 对齐：读 7 天等于白丢一半奖品池，
  // 而成长条最高档要 12 天，池子比成长条还短就自相矛盾了。
  const archives = await readAssociationArchives(userid, ASSOCIATION_ARCHIVE_DAYS);
  // 每日塔罗：确定性抽牌，读档优先；读不到也会现抽一副，不挡页面。
  const [tarotDay, tarotCol] = await Promise.all([
    ensureDailyDraw(userid),
    readTarotCollection(userid),
  ]);
  const allNames = archives.flatMap((a) => a.candidates.map((c) => c.fullName));
  const today = shanghaiToday();
  const [claimed, todayClaims, growth] = await Promise.all([
    readRecentClaims(userid),
    readClaims(userid),
    readGrowth(userid),
  ]);

  // 首屏顶金币：窗口内归档里挑一个未领的项目（服务端锁定，前端只揭晓）。
  // 不局限今天——用户可能今天没发「机会」，但昨天/前天有归档，也该有游戏玩。
  // 优先当天固定标记的那个：奖品身份稳定，「换一批」插入新批次也不会漂移。
  const allCandidates = archives.flatMap((archive) =>
    archive.candidates.map((candidate) => ({ ...candidate, date: archive.date })),
  );
  const firstUnclaimed =
    allCandidates.find((c) => c.pinned && !claimed.has(c.fullName)) ??
    allCandidates.find((c) => !claimed.has(c.fullName));

  // 今天还没领、且池子里有货 → 展开着给人玩；今天领过了 → 收成一行，
  // 首屏省下的空间全给下面的机会列表。头部那行仍然写着连续天数和档位。
  const canPlay = firstUnclaimed !== undefined && todayClaims.size === 0;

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
    if (raw !== '' && looksChinese(raw) && !isGenericAssociationReason(raw)) {
      return `推荐理由：${raw}`;
    }
    return `推荐理由：${associationRuleReason(candidate)}`;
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
  if (needsTranslation.length > 0) {
    try {
      waitUntil(translateArchiveSummaries(needsTranslation));
    } catch {
      // 非 Vercel 环境（测试、本地脚本）没有 waitUntil，忽略
    }
  }

  let dock = '';
  if (firstUnclaimed || growth) {
    dock = `<div class="dock">${oppPane(
      ctx,
      firstUnclaimed
        ? {
            fullName: firstUnclaimed.fullName,
            htmlUrl: firstUnclaimed.htmlUrl,
            stars: firstUnclaimed.stars,
            language: firstUnclaimed.language ?? null,
            reason: reasonFor(firstUnclaimed),
            description: zhFor(firstUnclaimed),
          }
        : null,
      todayClaims.size,
      growth,
      canPlay,
    )}</div>`;
  }

  // 奖品还没揭晓前不能出现在下面的时间流里——否则「顶金币」还没玩，
  // 用户已经在列表里看到奖励是什么了。领完之后卡片回归列表。
  const prizeName = canPlay && firstUnclaimed ? firstUnclaimed.fullName.toLowerCase() : '';
  // 跨天去重：旧逻辑没有跨天排除，同一仓库可能被归档进多天。页面从上往下读，
  // 只保留最新那天的那一张，否则用户会看到「今天和昨天推了同一个」。
  const rendered = new Set<string>();
  const todayBlocks: string[] = [];
  const historyBlocks: string[] = [];
  archives.forEach((archive, index) => {
    const cards: string[] = [];
    let hasPrize = false;
    for (const c of archive.candidates) {
      const key = c.fullName.toLowerCase();
      if (rendered.has(key)) continue;
      rendered.add(key);
      if (prizeName !== '' && key === prizeName) {
        // 位置先占住：奖品固定第三张（不够就最后），揭晓前只是一张锁着的卡。
        cards.push(lockedPrizeCard());
        hasPrize = true;
        continue;
      }
      // 归档里的 description 可能带「推荐理由｜」前缀；正文只放仓库描述，
      // 理由单独占一行——这比原来的主题标签更能解释「为什么推给我」。
      cards.push(
        repoCard(
          {
            fullName: c.fullName,
            description: zhFor(c),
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
        ? `今天 · ${cards.length} 个机会${hasPrize ? ' · 1 个在金币里' : ''}`
        : `${archive.date}${hasPrize ? ' · 1 个在金币里' : ''}`;
    const group = `<div class="daylabel">${escapeHtml(dateLabel)}</div>
      <div class="list">${folded(cards, OPP_HEAD, `opp-fold-${index}`)}</div>`;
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
        ? '今天换够了，明天再来'
        : `从没见过的里再找一批 · 今天还能换 ${gate.left} 次`;
    shuffle = `<button type="button" class="shuffle-btn" data-shuffle="1"${
      gate.left === 0 ? ' disabled' : ''
    }>换一批 ↻</button>
      <div class="shuffle-note">${escapeHtml(note)}</div>`;
  }

  let body = `${todayBlocks.join('')}${shuffle}${historyBlocks.join('')}`;

  if (!dock && body === '') {
    // 新用户首屏：空态里直接给真实内容和偏好采集，而不是让他自己找路。
    const [trending, reads] = await Promise.all([mobileTrending(), mobileWeeklyReads()]);
    const sub = await readSubscription(userid).catch(() => null);
    const topics = normalizePreferences(sub?.preferences ?? {}).topics ?? [];
    body = onboardingBlock(ctx, token, trending.items.slice(0, 3), reads, topics);
  } else if (archives.length > 0 && firstUnclaimed === undefined) {
    // 池子翻完了：说清楚是「领完了」而不是「没有机会」，并指回去哪儿再要
    body = `<div class="daynote">这批领完了，明天再来。</div>${body}`;
  }
  // 塔罗在机会列表之前、金币之上：每天进来先翻牌，但整块只有约 290px，
  // 机会列表依旧是这一页的主体。
  const tarot = tarotBlock({
    day: tarotDay,
    qr: tarotJoinQr(ctx.baseUrl),
    collected: tarotCol.ids.length,
  });
  return (
    tarot +
    dock +
    body +
    tarotScript(token) +
    (dock === '' ? '' : opportunityScript(
      token,
      firstUnclaimed?.fullName ?? '',
      firstUnclaimed ? lockOpportunity(userid, firstUnclaimed.fullName) : '',
    ))
  );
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
        .map(
          (it) => `<a class="sent-row" href="${escapeHtml(
            buildClickLink(ctx.baseUrl, ctx.userid, it.fullName),
          )}">
          <span class="sr-main">
            <span class="sr-name">${escapeHtml(it.fullName)}</span>
            ${it.description ? `<span class="sr-desc">${escapeHtml(it.description)}</span>` : ''}
          </span>
          ${it.stars > 0 ? `<span class="sr-star">★ ${it.stars.toLocaleString()}</span>` : ''}
        </a>`,
        )
        .join('')}`,
    )
    .join('');
  return `<div class="daylabel">往期简报</div>
    <div class="list">
      <div class="fold" id="sent-fold">${rows}</div>
      <button type="button" class="more-btn" data-fold="sent-fold" data-rest="${past.length}">展开最近 ${past.length} 期 ↓</button>
    </div>`;
}

/**
 * 今日观察：热榜最上面的一段判断，说明「社区今天在集中解决什么」。
 *
 * 放在这里而不是单独开一个 Tab：观察解释的是榜单，和列表是同一件事的两层，
 * 分开会让用户两边来回切。没有观察就整块不出现——连续 3 天都没有才轮到空白，
 * 而「今天没有变化」本身不是一个值得占一块屏幕的信息。
 */
function observationBlock(obs: MobileObservation | null): string {
  if (obs === null) return '';
  // 第一行是「今日观察（12-04）」，页面已经有 daylabel，不重复
  const lines = obs.message
    .split('\n')
    .slice(1)
    .filter((line) => line.trim() !== '');
  if (lines.length === 0) return '';
  return `<div class="daylabel">今日观察</div>
    <div class="obs">
      ${lines.map((line) => `<div class="obs-line">${escapeHtml(line)}</div>`).join('')}
      <div class="obs-foot">${
        obs.fresh ? '事实由代码算，模型只写一句话' : `今天还没生成 · 这是 ${escapeHtml(obs.date.slice(5))} 的`
      }</div>
    </div>`;
}

/**
 * 本周值得读：HN / Lobsters 的轻量外链行。
 *
 * 数据早就每天入库（source_items），但产品从未展示。行比仓库卡轻——
 * 标题去原文、右侧元信息去讨论页，不抢今日榜单的视觉；也不进推送。
 */
function readingBlock(items: MobileReadingItem[], limit = 5): string {
  const shown = items.slice(0, limit);
  if (shown.length === 0) return '';
  const rows = shown
    .map((item) => {
      // 中文标题/摘要优先；翻译没回来时退回英文原文，但绝不截断。
      const title = item.titleZh ?? item.title;
      const abstract = item.abstractZh ?? '';
      // 原文站点（github.blog / arstechnica.com）放在标题同行；HN/Lobsters
      // 只是讨论入口，不是内容信源，所以不占这一行。
      let host = '';
      try {
        host = new URL(item.url).hostname.replace(/^www\./, '');
      } catch {
        // 坏 URL 不显示信源，不影响整行
      }
      return `<div class="read-row">
      <div class="read-main">
        <div class="read-title-row"><a class="read-title" href="${escapeHtml(item.url)}" target="_blank" rel="noopener noreferrer">${escapeHtml(title)}</a>${
          host === '' ? '' : `<span class="read-src">${escapeHtml(host)}</span>`
        }</div>${
        abstract === ''
          ? ''
          : `<div class="read-abs">${escapeHtml(abstract)}</div>`
      }</div>
      <a class="read-talk" href="${escapeHtml(item.discussionUrl)}" target="_blank" rel="noopener noreferrer">${item.source === 'hackernews' ? 'HN' : 'Lobsters'} · ${item.score} 分 · ${item.comments} 评论</a>
    </div>`;
    })
    .join('');
  return `<div class="reads-block"><div class="daylabel">本周值得读</div><div class="read-list">${rows}</div>${
    shown.length > 1 ? '<div class="read-hint">左右滑动看更多 →</div>' : ''
  }</div>`;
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
  const chips = DIRECTIONS.map(
    (direction) =>
      `<label class="pref-chip"><input type="checkbox" name="topics" value="${direction.key}"${
        topics.includes(direction.key) ? ' checked' : ''
      }><span>${escapeHtml(direction.label)}</span></label>`,
  ).join('');
  const names = repos.map((r) => r.fullName);
  const rows = repos
    .map(
      (repo) => `<a class="rec-row" href="${escapeHtml(
        buildClickLink(ctx.baseUrl, ctx.userid, repo.fullName),
      )}">
      <span class="rr-main"><span class="rr-name">${escapeHtml(displayRepoName(repo.fullName, names))}</span>${
        repo.description?.trim()
          ? `<span class="rr-desc">${escapeHtml(repo.description)}</span>`
          : ''
      }</span>
      <span class="rr-meta">★ ${repo.stars.toLocaleString()}</span>
    </a>`,
    )
    .join('');
  const picked = topics.length > 0;
  return `<div class="start">
    <div class="start-title">今天先做三件事</div>
    <form class="start-step" data-panel-action="save-topics">
      <span class="step-no">1</span>
      <div class="step-body">
        <b>选你关心的方向</b>
        <div class="hint">${picked ? '已记下，明天的机会按这些方向找。' : '选 1–3 个，明天的机会按这个找。'}</div>
        <div class="pref-chips">${chips}</div>
        <button type="submit" class="bind-btn">保存方向</button>
      </div>
    </form>
    <div class="start-step">
      <span class="step-no">2</span>
      <div class="step-body">
        <b>挑一个仓库看看</b>
        <div class="rec-list">${rows || '<div class="hint">今天的榜还没生成，晚点再来。</div>'}</div>
      </div>
    </div>
    <div class="start-step">
      <span class="step-no">3</span>
      <div class="step-body">
        <b>收藏 = 同步 GitHub star</b>
        <div class="hint">点红心告诉它你的兴趣，机会会更准。</div>
      </div>
    </div>
    ${readingBlock(reads, 3)}
    <a class="start-skip" href="/api/panel?view=mobile&tab=trending&t=${encodeURIComponent(token)}">先随便看看今天的榜 →</a>
  </div>`;
}

/**
 * 热榜卡片的上榜事实：新上榜 / 近 7 天涨星 / 语言。
 *
 * 语言不再做成右上角标签——它解释不了「为什么值得看」；
 * 把「今天新上榜」「7 天 +1.2k★」这类事实写出来，同一张榜才有信息差。
 */
function trendingReason(repo: MobileRepo): string {
  const parts: string[] = [];
  if (repo.isNew) parts.push('今天新上榜');
  const delta = repo.starsDelta ?? 0;
  if (delta > 0) parts.push(`7 天 +${shortStars(delta)}★`);
  const language = repo.language?.trim();
  if (language) parts.push(language);
  return parts.join(' · ');
}

async function trendingView(userid: string, ctx: CardCtx, page = 1): Promise<string> {
  const [{ items, date, fresh }, sent, obs, reads] = await Promise.all([
    mobileTrending(),
    readSentDigests(userid, 7),
    mobileObservation(),
    mobileWeeklyReads(),
  ]);
  const past = sentDigestBlock(sent, shanghaiToday(), ctx);
  const observation = observationBlock(obs);
  const reading = readingBlock(reads);
  if (items.length === 0) {
    const head = `<div class="empty">榜单还没生成，每天 08:30 更新。</div>`;
    return observation + reading + head + past;
  }
  // 零点到 08:30 之间没有「今天」的榜，往上找最近一期并说清是哪天的
  const label = fresh ? '今日热榜' : `热榜 · ${date.slice(5)}`;
  const note = fresh
    ? '近 7 天涨星聚合'
    : '最近一期 · 每天 08:30 更新';
  // 分页而不是「展开全部」：快照可能有几十条，一次全铺开既难读也难翻。
  const pages = Math.max(1, Math.ceil(items.length / TRENDING_PAGE_SIZE));
  const current = Math.min(Math.max(1, Math.trunc(page) || 1), pages);
  const pageItems = items.slice(
    (current - 1) * TRENDING_PAGE_SIZE,
    current * TRENDING_PAGE_SIZE,
  );
  const names = items.map((x) => x.fullName);
  const cards = pageItems.map((r) =>
    repoCard(r, names, ctx, { reason: trendingReason(r) }),
  );
  const pager = panelPager(current, pages, ctx.token, 'trending');
  return `${observation}${reading}<div class="daylabel">${escapeHtml(label)}${
    pages > 1 ? ` · 第 ${current}/${pages} 页` : ''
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
function panelPager(page: number, pages: number, token: string, tab: string): string {
  if (pages <= 1) return '';
  const link = (target: number, label: string, disabled: boolean): string => {
    const href = `/api/panel?view=mobile&tab=${encodeURIComponent(tab)}&page=${target}&t=${encodeURIComponent(token)}`;
    return disabled
      ? `<span class="pg-btn off">${label}</span>`
      : `<a class="pg-btn" href="${href}">${label}</a>`;
  };
  return `<div class="pager">
    ${link(page - 1, '← 上一页', page <= 1)}
    <form class="pg-form" data-page-form data-tab="${escapeHtml(tab)}" data-pages="${pages}">
      <input name="page" type="number" min="1" max="${pages}" value="${page}" inputmode="numeric" aria-label="页码">
      <span>/ ${pages}</span>
      <button type="submit">跳转到</button>
    </form>
    ${link(page + 1, '下一页 →', page >= pages)}
  </div>`;
}

async function favoritesView(userid: string, ctx: CardCtx, page = 1): Promise<string> {
  const { items, total, page: current, pages } = await mobileFavorites(userid, page);
  if (items.length === 0) {
    // 空态分岔：没绑 GitHub 的用户点了收藏只会拿到 400，别让他去点一个必然失败的东西。
    const auth = await loadBindingAuth(userid).catch(() => ({ kind: 'unbound' as const }));
    if (auth.kind !== 'ok') {
      const back = `/api/panel?view=mobile&tab=favorites&t=${encodeURIComponent(ctx.token)}`;
      const bindUrl = await buildAuthorizeUrl(userid, { returnPath: back }).catch(() => null);
      const action =
        bindUrl === null
          ? '<div class="hint">回微信发「绑定 GitHub」即可完成绑定。</div>'
          : `<a class="bind-btn" href="${escapeHtml(bindUrl)}">${pixelIcon('starFill', 14)}<span>绑定 GitHub</span></a>`;
      return `<div class="empty">
        <div>收藏会同步成你 GitHub 的 star。先绑定 GitHub。</div>
        <div class="empty-act">${action}</div>
      </div>`;
    }
    return `<div class="empty">还没有收藏。<br>点卡片上的「收藏」，会同步到你 GitHub 的 star。
      <br><a href="/api/panel?view=mobile&tab=trending&t=${encodeURIComponent(ctx.token)}">去热榜挑一个 →</a></div>`;
  }
  // 存量兜底：这次照常用已有数据渲染（不等待），后台补库，下次进页面就有描述了。
  // 收藏时已抓过新收藏，这里救的是历史行——它们来自搜索/简报，repos 里没有对应记录。
  const missing = items.filter((item) => !item.description).slice(0, 6);
  if (missing.length > 0) {
    try {
      waitUntil(Promise.allSettled(missing.map((m) => ensureRepoMeta(m.fullName))));
    } catch {
      // 非 Vercel 环境（测试、本地脚本）没有 waitUntil，忽略
    }
  }
  // 这一页全是已收藏的，按钮一律「取消收藏」
  const favCtx: CardCtx = {
    ...ctx,
    favorited: new Set(items.map((item) => item.fullName.toLowerCase())),
  };
  // 数字单独包一层给前端就地改：取消收藏后卡片立刻消失，标题里的数字也得跟上，
  // 否则「卡片没了、还写着 3 个」，用户不知道该信哪个。
  const head =
    pages > 1
      ? `我的收藏 · <span id="fav-total">${total}</span> 个 · 第 <span id="fav-page">${current}</span>/<span id="fav-pages">${pages}</span> 页`
      : `我的收藏 · <span id="fav-total">${total}</span>`;
  return `<div class="daylabel" id="fav-head">${head}</div>
    <div class="list">${items
      .map((r) => repoCard(r, items.map((x) => x.fullName), favCtx))
      .join('')}</div>
    ${panelPager(current, pages, ctx.token, 'favorites')}`;
}

function accountView(userid: string, token: string): Promise<string> {
  // 集卡放「我的」顶部：22 格在机会页太占地方，而这里是用户主动来看进度的地方。
  return Promise.all([mobileAccount(userid), readTarotCollection(userid)]).then(([a, tarotCol]) => {
    const countOptions = Array.from({ length: 8 }, (_, i) => i + 1)
      .map(
        (n) =>
          `<option value="${n}"${n === a.digestCount ? ' selected' : ''}>${n} 条</option>`,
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
          `<option value="${n}"${n === a.opportunityCount ? ' selected' : ''}>${n} 条</option>`,
      )
      .join('');
    const countHint = `企微一条消息最多 8 条：${a.opportunityCount} 条机会 + ${Math.min(
      a.digestCount,
      7 - a.opportunityCount,
    )} 条热榜 + 1 个面板入口。`;
    const setKeyHref = `/api/panel?view=mobile-setkey&k=${encodeURIComponent(a.setKeyToken)}&t=${encodeURIComponent(token)}`;
    const llmNow = a.llm.custom ? `自定义 · ${escapeHtml(a.llm.model ?? '')}` : '默认（不消耗 Key）';
    // 「关注方向」以前只在详情里显示、没有输入入口；现在做成可多选的 chips，
    // 和关键词/语言一起提交，用户在哪一项都能改。
    const topicChips = DIRECTIONS.map(
      (direction) =>
        `<label class="pref-chip"><input type="checkbox" name="topics" value="${direction.key}"${
          a.topics.includes(direction.key) ? ' checked' : ''
        }><span>${escapeHtml(direction.label)}</span></label>`,
    ).join('');

    // 「我的口味」分两层：上面是从收藏 + 红心真正攒出来的，下面是手动设置。
    // 只显示手动设置会让点了红心的人以为「功能没生效」——这两件事必须分开说。
    const t = a.taste;
    const learnedTop = [
      ...t.topics.map((x) => x.name),
      ...t.languages.map((x) => x.name),
    ].slice(0, 4);
    const learnedParts: string[] = [];
    if (learnedTop.length > 0) learnedParts.push(`常看 ${learnedTop.join('、')}`);
    if (t.suppressed.length > 0) learnedParts.push(`少看 ${t.suppressed.slice(0, 2).join('、')}`);
    const directionLabel = new Map(DIRECTIONS.map((d) => [d.key, d.label]));
    const manualLine =
      [
        a.topics.map((key) => directionLabel.get(key) ?? key).join('、'),
        a.languages.join('、'),
        a.keywords.join('、'),
      ]
        .filter((part) => part !== '')
        .join(' · ');
    const tasteLine =
      learnedParts.join(' · ') ||
      (manualLine !== '' ? `手动设置：${manualLine}` : '还没攒够——收藏或点红心，它会自己长出来');
    const tasteRows = [
      ['红心记录', `${t.likes} 个感兴趣 / ${t.dislikes} 个不感兴趣`],
      ['收藏', `${t.favorites} 个`],
      ['常看话题', t.topics.length ? t.topics.map((x) => x.name).join('、') : '还没攒够'],
      ['常看语言', t.languages.length ? t.languages.map((x) => x.name).join('、') : '还没攒够'],
      ['少看', t.suppressed.length ? t.suppressed.join('、') : '无'],
    ]
      .map(
        ([label, value]) =>
          `<div class="info-row"><span>${label}</span><span>${escapeHtml(value)}</span></div>`,
      )
      .join('');

    return `${tarotCollectionBlock(tarotCol)}
    <div class="info">
      <div class="info-row"><span>订阅状态</span><span>${a.active ? '已订阅' : '已暂停'}</span></div>
      <div class="info-row"><span>跟踪仓库</span><span>${a.tracked}</span></div>
    </div>

    <form class="info" data-action="save-prefs">
      <input type="hidden" name="topicsPresent" value="1">
      <div class="form-title">推送设置</div>
      <label>推送时间（北京时间，整点 / 半点） <select name="pushTime" required>${timeOptions}</select></label>
      <label>热榜条数 <select name="digestCount" required>${countOptions}</select></label>
      <label>机会条数 <select name="opportunityCount" required>${opportunityOptions}</select></label>
      <div class="form-note" id="count-hint">${escapeHtml(countHint)}</div>
      <label>每 N 天推一次 <input name="intervalDays" type="number" min="1" max="30" value="${a.intervalDays}" required></label>
      <label>关注方向（可多选）</label>
      <div class="pref-chips">${topicChips}</div>
      <label>关键词（逗号分隔） <input name="keywords" value="${escapeHtml(a.keywords.join('，'))}" placeholder="agent，前端"></label>
      <label>语言（逗号分隔） <input name="languages" value="${escapeHtml(a.languages.join('，'))}" placeholder="Python，Rust"></label>
      <div class="form-note">机会（联想仓库）明天按新口味生成，今天已生成的不重算；热榜的方向 / 语言 / 关键词筛选即时生效，推送时间与条数也即时生效。</div>
      <button type="submit">保存设置</button>
    </form>

    <div class="info">
      <div class="form-title">我的口味</div>
      <div class="taste-line">${escapeHtml(tasteLine)}</div>
      <div class="fold" id="taste-detail">
        ${tasteRows}
      </div>
      <div class="taste-acts">
        <button type="button" class="taste-btn" data-fold="taste-detail" data-open="看看" data-close="收起">看看</button>
        <button type="button" class="taste-btn danger" data-confirm-reset="taste">重置口味</button>
      </div>
    </div>

    <div class="info">
      <div class="form-title">分享给朋友</div>
      <div class="form-note">这个页面只属于你，转发后对方打不开。想让朋友用，请分享公开入口。</div>
      <button type="button" class="wide" data-share-join>分享公开入口</button>
    </div>

    <div class="info">
      <div class="form-title">追踪的仓库</div>
      ${a.trackedItems.length
        ? a.trackedItems
            .map(
              (t) =>
                `<div class="fact"><span>${escapeHtml(t.displayName)}</span><button type="button" data-remove-tracked="${escapeHtml(t.identifier)}">取消</button></div>`,
            )
            .join('')
        : '<div class="hint">还没有追踪，在下面添加。</div>'}
      <form data-action="add-tracked">
        <input name="identifier" placeholder="owner/repo 或关键词" required>
        <button type="submit">添加追踪</button>
      </form>
    </div>

    <div class="info">
      <div class="form-title">订阅开关</div>
      <button type="button" class="wide" data-action="${a.active ? 'unsubscribe' : 'resubscribe'}">${a.active ? '暂停推送' : '恢复推送'}</button>
    </div>

    <div class="info">
      <div class="form-title">AI 模型</div>
      <div class="info-row"><span>现在用的是</span><span>${llmNow}</span></div>
      <div class="info-row"><span>每日互动上限</span><span>${a.llm.custom ? `${a.llm.dailyLimit} 次` : '不适用'}</span></div>
      <div class="form-note">${
        a.llm.custom
          ? '上限只限制花费，不防 Key 泄露；超了当天自动回到免费规则，次日 0 点恢复。'
          : '不配 Key 也能用：规则解析 + 共享缓存，不调用模型、不产生费用，也没有次数限制。填了自己的 Key 才有每日上限（默认 50 次）。'
      }</div>
      ${
        a.llm.custom
          ? `<form data-action="save-llm-limit">
        <label>每天最多互动 <input name="dailyLimit" type="number" min="1" max="500" value="${a.llm.dailyLimit}" required> 次</label>
        <button type="submit">保存上限</button>
      </form>`
          : ''
      }
      <a class="wide link" href="${escapeHtml(setKeyHref)}">配置 / 更换我的 AI Key →</a>
      ${a.llm.custom ? '<button type="button" class="wide danger" data-action="clear-llm">删除我的 Key</button>' : ''}
    </div>

    <div class="toast" id="acct-toast" hidden></div>
    <script>
    (function(){
      var toast=document.getElementById('acct-toast');
      if(!toast) return;
      function show(msg,ok){ toast.textContent=msg; toast.style.background=ok?'#EAF3DE':'#FCEBEB'; toast.hidden=false; setTimeout(function(){toast.hidden=true;},2600); }
      function post(action,params){
        var body=new URLSearchParams(); body.set('action',action);
        for(var k in params){ body.set(k,params[k]); }
        fetch('/api/panel?view=mobile&action='+action+'&t=${encodeURIComponent(token)}',{
          method:'POST',headers:{'content-type':'application/x-www-form-urlencoded'},body:body
        }).then(function(r){return r.json();}).then(function(j){ show(j.message,j.ok); if(j.ok) setTimeout(function(){location.reload();},900); }).catch(function(){show('网络错误，稍后再试。',false);});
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
        hintEl.textContent='企微一条消息最多 8 条：'+o+' 条机会 + '+Math.min(d,7-o)+' 条热榜 + 1 个面板入口。';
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
            b.setAttribute('data-armed','1'); b.textContent='再点一次清空'; b.classList.add('armed'); return;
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
            navigator.share({title:'Pulse · 每天一份中文 GitHub 热榜简报',text:'每天从 GitHub 热榜里挑几条值得看的项目，用中文写简介和「适合谁」。',url:url}).catch(function(){});
            return;
          }
          if(navigator.clipboard&&navigator.clipboard.writeText){
            navigator.clipboard.writeText(url).then(function(){show('分享链接已复制',true);},function(){show('复制失败，点下面「先看看分享页」再转发。',false);});
            return;
          }
          show('请点下面「先看看分享页」，用浏览器菜单转发。',false);
        });
      });
    })();
    </script>`;
  });
}

/** 设置模型页：和面板同一张纸，不再跳到另一套视觉的老页面。 */
export function setKeyView(token: string, panelToken: string, presetKey = ''): string {
  const action = `/api/set-key?t=${encodeURIComponent(token)}&m=1&b=${encodeURIComponent(panelToken)}`;
  const preset = PRESETS.find((p) => p.key === presetKey);
  // 推荐卡：点「用这个」只回填地址和模型名；Key 永远由用户自己去官网拿。
  // 两家外链一律 target=_blank + noopener noreferrer，不把面板地址带给外站。
  const card = (p: LlmPreset): string => {
    const useHref = `/api/panel?view=mobile-setkey&k=${encodeURIComponent(token)}&t=${encodeURIComponent(
      panelToken,
    )}&p=${encodeURIComponent(p.key)}`;
    return `<div class="preset">
      <div class="preset-head"><strong>${escapeHtml(p.label)}</strong><span class="preset-badge tier-${p.tier}">${escapeHtml(
        TIER_LABELS[p.tier],
      )}</span></div>
      <div class="preset-note">${escapeHtml(p.priceNote)}</div>
      <div class="preset-acts">
        <a class="preset-use" href="${escapeHtml(useHref)}">用这个</a>
        <a href="${escapeHtml(p.signupUrl)}" target="_blank" rel="noopener noreferrer">去官网拿 Key →</a>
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
    <div class="form-title">配置我的 AI Key</div>
    <div class="form-note">Key 只用于你自己的互动：加密存储，不写进聊天和日志，也不会经过我们的代理转发。保存前会试连一次，连不通不落库。</div>
    <div class="form-note">不知道选哪个：中文免费选智谱；想更稳选 DeepSeek（按量，很便宜）；能访问境外网络可以试 OpenRouter 免费档。</div>
    ${group('国内直连', 'domestic')}
    ${group('需要境外网络', 'overseas')}
    <div class="form-note">点「用这个」会自动填好下面两项；Key 需要你去官网注册后自己生成，再粘进来。其他 OpenAI 兼容接口也能直接填。</div>
    <form method="post" action="${escapeHtml(action)}">
      <label>接口地址（Base URL）<input name="baseUrl" value="${escapeHtml(preset?.baseUrl ?? '')}" placeholder="https://api.deepseek.com/v1" inputmode="url" autocomplete="off"></label>
      <label>模型名<input name="model" value="${escapeHtml(preset?.model ?? '')}" placeholder="deepseek-chat" autocomplete="off"></label>
      <label>API Key<input name="apiKey" type="password" placeholder="sk-…" autocomplete="new-password"></label>
      <button type="submit" class="wide">保存并试连</button>
    </form>
  </div>`;
  return mobileDocument({
    title: '配置 AI Key',
    back: {
      href: `/api/panel?view=mobile&tab=account&t=${encodeURIComponent(panelToken)}`,
      label: '← 返回我的',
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
): string {
  const validTabs = new Set(['opportunity', 'trending', 'favorites', 'account']);
  const current = validTabs.has(tab) ? tab : 'opportunity';
  const script = `<div class="toast" id="card-toast" hidden></div>
    <script>
    (function(){
      var toast=document.getElementById('card-toast');
      function show(msg,ok){ if(!toast)return; toast.textContent=msg; toast.style.background=ok?'#EAF3DE':'#FCEBEB'; toast.hidden=false; setTimeout(function(){toast.hidden=true;},2600); }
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
          if(cur>last){ location.replace('/api/panel?view=mobile&tab=favorites&page='+last+'&t=${encodeURIComponent(token)}'); return; }
          box.innerHTML='<div class="empty">这一页已经空了。<br><a href="/api/panel?view=mobile&tab=favorites&page='+last+'&t=${encodeURIComponent(token)}">去第 '+last+' 页 →</a></div>';
          var pg=document.querySelector('.pager');
          if(pg&&pg.parentNode) pg.parentNode.removeChild(pg);
          return;
        }
        // 一张不剩：标题里的「我的收藏 · 0」和空态说的是同一件事，留一个就够。
        var h=document.getElementById('fav-head');
        if(h) h.style.display='none';
        box.innerHTML='<div class="empty">还没有收藏。<br>点卡片上的「收藏」，会同步到你 GitHub 的 star。'
          +'<br><a href="/api/panel?view=mobile&tab=trending&t=${encodeURIComponent(token)}">去热榜挑一个 →</a></div>';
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
          show('处理中…',true);
          if(btn) btn.disabled=true;
          fetch('/api/panel?view=mobile&action='+postAction+'&tab=${encodeURIComponent(current)}&t=${encodeURIComponent(token)}',{
            method:'POST',headers:{'content-type':'application/x-www-form-urlencoded'},body:body
          }).then(function(r){return r.json();}).then(function(j){
            // 未绑定 GitHub：后端把授权链接带回来，直接送过去，别让用户自己找路
            if(j.needBind&&j.url){ show(j.message,true); location.href=j.url; return; }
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
          }).catch(function(){ if(btn) btn.disabled=false; show('网络错误，稍后再试。',false); });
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
          }).catch(function(){ show('网络错误，稍后再试。',false); });
        });
      });
      // 换一批：服务端重跑一次联想（排除已展示/已领），成功后整页刷新——
      // 新的一批会排到今天那组的最前面，用户一眼看到新的。
      document.querySelectorAll('[data-shuffle]').forEach(function(b){
        b.addEventListener('click',function(){
          if(b.disabled) return;
          var old=b.textContent;
          b.disabled=true; b.textContent='正在找…';
          fetch('/api/panel?view=mobile&action=shuffle&t=${encodeURIComponent(token)}',{
            method:'POST',headers:{'content-type':'application/x-www-form-urlencoded'},body:''
          }).then(function(r){return r.json();}).then(function(j){
            show(j.message,j.ok);
            if(j.ok){ keep(j.message); location.reload(); }
            else { b.disabled=false; b.textContent=old; }
          }).catch(function(){ show('网络错误，稍后再试。',false); b.disabled=false; b.textContent=old; });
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
          var back=b.getAttribute('data-open')||('展开其余 '+b.getAttribute('data-rest')+' 个 ↓');
          var close=b.getAttribute('data-close')||'收起 ↑';
          b.textContent=open?back:close;
        });
      });
    })();
    </script>`;
  // 面板 URL 带签名 token，不鼓励直接转发；但微信从任意页面都会抓标题/首图，
  // 给一套通用说明和公开图标，至少别只剩一个「Pulse」。
  const base = baseUrl?.replace(/\/+$/, '');
  const share: ShareMeta = {
    title: 'Pulse · 每天一份中文 GitHub 热榜简报',
    description:
      '每天从 GitHub 热榜里挑几条值得看的项目，用中文写简介和「适合谁」。',
    image: base ? `${base}/docs/assets/h5-person-avatar-white-640.png` : undefined,
  };
  return mobileDocument({
    title: 'Pulse · 我的简报',
    body: `${tabs(current, token)}${body}${githubCatFooterH5()}`,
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
  const ctx: CardCtx = { userid, token, baseUrl, favorited, feedback };
  let body: string;
  if (current === 'opportunity') body = await opportunityView(userid, token, ctx);
  else if (current === 'trending') body = await trendingView(userid, ctx, page);
  else if (current === 'favorites') body = await favoritesView(userid, ctx, page);
  else body = await accountView(userid, token);
  return renderMobilePanel(userid, token, tab, body, baseUrl);
}
