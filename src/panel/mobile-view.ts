import { readAssociationArchives } from '../agent/association-archive.js';
import { shanghaiToday } from '../agent/time.js';
import { escapeHtml } from '../http/html.js';
import { displayRepoName } from '../shared/repo-display.js';
import { pixelIcon } from './pixel-icons.js';
import { GHCAT_CSS, githubCatFooterH5 } from './github-cat.js';
import { lockOpportunity, readClaims } from './opportunity-claim.js';
import { mobileAccount, mobileFavorites, mobileTrending, type MobileRepo } from './mobile-data.js';

/**
 * 移动端面板：机会/热榜/收藏/我的 四 Tab，浅色像素语言。
 *
 * 机会页首屏「顶金币」是每日领取仪式：服务端从当天归档锁定一个未领项目，
 * 前端吃金币只是揭晓动画；领取落 opp-claim 记录（用户×日期），
 * 退出重进读得到，领完就没有游戏——防无限刷。
 */

const MOBILE_CSS = `
  :root{color-scheme:light;--page:#FAFAF9;--card:#fff;--ink:#1a1c2c;--muted:#6b6b78;--red:#c0392b;--blue:#2563eb;}
  *{box-sizing:border-box;}
  body{margin:0;background:#e4e4e2;font-family:-apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei",sans-serif;color:var(--ink);line-height:1.7;}
  .wrap{max-width:420px;margin:0 auto;background:var(--page);border-left:3px solid var(--ink);border-right:3px solid var(--ink);min-height:100vh;padding-bottom:64px;}
  /* 底部工具栏（星露谷式格子槽位）：硬边框 + 偏移阴影，选中格凸起点亮，未选中凹陷 */
  .tabs{display:flex;gap:6px;padding:7px 8px 9px;border-top:3px solid var(--ink);background:#dcd8cf;position:fixed;bottom:0;left:50%;transform:translateX(-50%);width:100%;max-width:420px;z-index:20;}
  .tab{flex:1;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:3px;height:54px;text-decoration:none;color:var(--muted);
    background:#b9b4a8;border:2px solid var(--ink);
    box-shadow:inset 3px 3px 0 rgba(26,28,44,.28), inset -2px -2px 0 rgba(255,255,255,.35);
    transition:transform .12s steps(2), background .12s steps(2);}
  .tab svg{opacity:.72;}
  .tab .txt{font-size:10px;}
  .tab.on{background:#f4f1ea;color:var(--ink);transform:translate(-2px,-3px);
    box-shadow:-4px 4px 0 var(--ink), inset 2px 2px 0 rgba(255,255,255,.6);}
  .tab.on svg{opacity:1;}
  .tab.on .txt{font-weight:600;}
  .tab:active{transform:translate(-1px,-1px);}
  .daylabel{margin:14px 12px 8px;font-size:12px;font-weight:600;color:var(--muted);display:flex;align-items:center;gap:8px;}
  .daylabel::after{content:"";flex:1;height:2px;background:#e5e5e5;}
  .list{padding:0 12px;}
  .card{background:var(--card);border:2px solid var(--ink);box-shadow:4px 4px 0 var(--ink);padding:12px;margin-bottom:12px;display:flex;gap:10px;color:var(--ink);text-decoration:none;}
  .body{flex:1;min-width:0;}
  .tag{display:inline-block;font-size:11px;color:var(--ink);background:#eef2ff;border:2px solid var(--ink);padding:1px 5px;margin-bottom:7px;}
  .title{font-size:15px;font-weight:600;line-height:1.35;word-break:break-all;}
  .desc{font-size:13px;color:var(--muted);margin-top:5px;line-height:1.5;}
  .meta{font-size:11px;margin-top:9px;display:flex;gap:10px;}
  .meta .up{color:var(--red);}
  .anchor{flex:none;width:60px;height:60px;border:2px solid var(--ink);image-rendering:pixelated;}
  .empty{padding:24px 12px;text-align:center;color:var(--muted);font-size:13px;}
  /* 顶金币：首屏横条幅，金币游走，小人去吃，吃完翻牌成项目卡 */
  .coinstage{margin:12px;background:#fff;border:2px solid var(--ink);box-shadow:4px 4px 0 var(--ink);padding:12px;position:relative;overflow:hidden;}
  .coinstage .hint{font-size:11px;color:var(--muted);text-align:center;margin-bottom:8px;}
  .coinfield{position:relative;height:64px;background:#FAFAF9;border:2px solid var(--ink);overflow:hidden;touch-action:manipulation;}
  .coin-player{position:absolute;bottom:6px;left:12px;image-rendering:pixelated;}
  .coin{position:absolute;top:8px;left:100%;width:14px;height:14px;border-radius:50%;background:#fbbf24;border:2px solid var(--ink);animation:coinRoam 3.2s linear infinite;}
  @keyframes coinRoam{0%{left:100%;top:6px}50%{left:40%;top:30px}100%{left:-20px;top:10px}}
  .coin-win{font-size:12px;color:var(--ink);text-align:center;margin-top:8px;font-weight:600;}
  .reveal{display:none;}
  .reveal.on{display:block;}
  .coinstage.done .coinfield,.coinstage.done .coin-hint{display:none;}
  /* 我的页：像素风信息卡 */
  .info{margin:12px;background:#fff;border:2px solid var(--ink);box-shadow:4px 4px 0 var(--ink);padding:14px;}
  .info-row{display:flex;justify-content:space-between;padding:8px 0;border-bottom:1px dashed #ddd;font-size:13px;}
  .info-row:last-child{border:0;}
  .info-row span:last-child{font-weight:600;}
  ${GHCAT_CSS}
`;

function tabs(current: string, token: string): string {
  const items: Array<[string, string, string]> = [
    ['opportunity', '机会', 'gem'],
    ['trending', '热榜', 'fire'],
    ['favorites', '收藏', 'bookmark'],
    ['account', '我的', 'person'],
  ];
  return `<div class="tabs">${items
    .map(([key, label, icon]) => {
      const url = `/api/panel?view=mobile&tab=${key}&t=${encodeURIComponent(token)}`;
      return `<a class="tab ${current === key ? 'on' : ''}" href="${url}">${pixelIcon(icon)}<span class="txt">${label}</span></a>`;
    })
    .join('')}</div>`;
}

function repoCard(repo: MobileRepo, tag: string, allNames: string[]): string {
  const ogUrl = `/api/og-pixel?repo=${encodeURIComponent(repo.fullName)}`;
  const shown = displayRepoName(repo.fullName, allNames);
  return `<a class="card" href="${escapeHtml(repo.htmlUrl)}" target="_blank" rel="noopener">
    <div class="body">
      <span class="tag">${escapeHtml(tag)}</span>
      <div class="title">${escapeHtml(shown)}</div>
      <div class="desc">${escapeHtml(repo.description ?? '')}</div>
      <div class="meta"><span>★ ${repo.stars.toLocaleString()}</span></div>
    </div>
    <img class="anchor" src="${ogUrl}" alt="">
  </a>`;
}

/** 顶金币首屏：服务端锁定一个未领项目，前端吃金币揭晓，POST 领取落记录。 */
function coinStage(
  userid: string,
  token: string,
  fullName: string,
  htmlUrl: string,
  score: number,
  label: string,
): string {
  const lock = lockOpportunity(userid, fullName);
  const card = `<div class="reveal" id="coin-reveal">
    <div class="daylabel">今日机会</div>
    <div class="list">${repoCard(
      { fullName, description: '', stars: score, htmlUrl },
      label,
      [fullName],
    )}</div>
  </div>`;
  return `<div class="coinstage" id="coinstage">
    <div class="hint coin-hint">用小人接住金币 · 领今天的机会</div>
    <div class="coinfield" id="coinfield">
      ${pixelIcon('person').replace('width="22" height="22"', 'class="coin-player" width="24" height="24"')}
      <span class="coin" id="coin"></span>
    </div>
    <div class="coin-win" id="coin-win" hidden>多了一个机会项目 ✦</div>
    ${card}
  </div>
  <script>
  (function(){
    var field=document.getElementById('coinfield'), coin=document.getElementById('coin'),
        player=field&&field.querySelector('.coin-player'), stage=document.getElementById('coinstage'),
        win=document.getElementById('coin-win'), reveal=document.getElementById('coin-reveal');
    if(!field||!coin||!player||!stage||!win||!reveal) return;
    var x=12, caught=false;
    function move(dx){ x=Math.max(2,Math.min(field.clientWidth-28,x+dx)); player.style.left=x+'px'; }
    function tick(){
      if(caught) return;
      var c=coin.getBoundingClientRect(), f=field.getBoundingClientRect(), p=player.getBoundingClientRect();
      if(Math.abs((c.left+c.width/2)-(p.left+p.width/2))<24 && Math.abs((c.top+c.height/2)-(p.top+p.height/2))<28){
        caught=true; coin.style.display='none'; win.hidden=false;
        stage.classList.add('done'); reveal.classList.add('on');
        var body=new URLSearchParams(); body.set('repo','${escapeHtml(fullName)}'); body.set('lock','${escapeHtml(lock)}');
        fetch('/api/panel?view=mobile&action=claim&t=${encodeURIComponent(token)}',{
          method:'POST',headers:{'content-type':'application/x-www-form-urlencoded'},body:body
        }).catch(function(){});
        return;
      }
      requestAnimationFrame(tick);
    }
    field.addEventListener('click',function(e){ move(e.clientX<field.getBoundingClientRect().left+field.clientWidth/2?-14:14); });
    field.addEventListener('touchmove',function(e){ move(e.touches[0].clientX<field.getBoundingClientRect().left+field.clientWidth/2?-14:14); },{passive:true});
    requestAnimationFrame(tick);
  })();
  </script>`;
}

/** 机会页：首屏顶金币（若有未领项目）+ 按日期往下堆的归档。 */
async function opportunityView(userid: string, token: string): Promise<string> {
  const archives = await readAssociationArchives(userid, 7);
  const allNames = archives.flatMap((a) => a.candidates.map((c) => c.fullName));
  const today = shanghaiToday();
  const todayArchive = archives.find((a) => a.date === today);
  const claimed = await readClaims(userid);

  // 首屏顶金币：当天归档里挑一个未领的项目（服务端锁定，前端只揭晓）
  let head = '';
  const firstUnclaimed = todayArchive?.candidates.find((c) => !claimed.has(c.fullName));
  if (firstUnclaimed) {
    head = coinStage(
      userid,
      token,
      firstUnclaimed.fullName,
      firstUnclaimed.htmlUrl,
      firstUnclaimed.stars,
      firstUnclaimed.matchedTheme,
    );
  }

  let body = '';
  for (const archive of archives) {
    const dateLabel = archive.date === today ? '今天' : archive.date;
    body += `<div class="daylabel">${escapeHtml(dateLabel)}</div><div class="list">`;
    for (const c of archive.candidates.slice(0, 3)) {
      const shown = displayRepoName(c.fullName, allNames);
      body += `<a class="card" href="${escapeHtml(c.htmlUrl)}" target="_blank" rel="noopener">
        <div class="body"><span class="tag">${escapeHtml(c.matchedTheme)}</span>
          <div class="title">${escapeHtml(shown)}</div>
          <div class="desc">${escapeHtml(c.description ?? '')}</div>
          <div class="meta"><span>★ ${c.stars.toLocaleString()}</span></div>
        </div>
        <img class="anchor" src="/api/og-pixel?repo=${encodeURIComponent(c.fullName)}" alt="">
      </a>`;
    }
    body += '</div>';
  }
  if (!head && !body) {
    body = '<div class="empty">还没有机会记录——先在微信里发「机会」，或收藏几个仓库。</div>';
  }
  return head + body;
}

function trendingView(): Promise<string> {
  return mobileTrending().then((items) => {
    if (items.length === 0) return '<div class="empty">今日热榜还没生成，稍后再来看。</div>';
    return `<div class="daylabel">今日热榜</div><div class="list">${items
      .map((r) => repoCard(r, '热榜', items.map((x) => x.fullName)))
      .join('')}</div>`;
  });
}

function favoritesView(userid: string): Promise<string> {
  return mobileFavorites(userid).then((items) => {
    if (items.length === 0) return '<div class="empty">还没有收藏——在微信里收藏仓库后会显示在这里。</div>';
    return `<div class="daylabel">我的收藏 · ${items.length}</div><div class="list">${items
      .map((r) => repoCard(r, '收藏', items.map((x) => x.fullName)))
      .join('')}</div>`;
  });
}

function accountView(userid: string): Promise<string> {
  return mobileAccount(userid).then((a) => `<div class="info">
    <div class="info-row"><span>订阅状态</span><span>${escapeHtml(a.displayName ?? '')}</span></div>
    <div class="info-row"><span>每日条数</span><span>${a.digestCount}</span></div>
    <div class="info-row"><span>推送时间</span><span>${escapeHtml(a.pushTime)}</span></div>
    <div class="info-row"><span>跟踪仓库</span><span>${a.tracked}</span></div>
    <div class="info-row"><span>记忆条数</span><span>${a.memoryCount}</span></div>
  </div>
  <div class="empty">改设置、管理记忆请回微信发「我的订阅」或「我的记忆」。</div>`);
}

export function renderMobilePanel(
  userid: string,
  token: string,
  tab: string,
  body: string,
): string {
  const validTabs = new Set(['opportunity', 'trending', 'favorites', 'account']);
  const current = validTabs.has(tab) ? tab : 'opportunity';
  return `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>Pulse</title><style>${MOBILE_CSS}</style></head>
    <body><div class="wrap">${tabs(current, token)}${body}${githubCatFooterH5()}</div></body></html>`;
}

/** 供 handler 调用：按 Tab 只取需要的数据，组装。 */
export async function renderMobilePanelAsync(
  userid: string,
  token: string,
  tab: string,
): Promise<string> {
  const validTabs = new Set(['opportunity', 'trending', 'favorites', 'account']);
  const current = validTabs.has(tab) ? tab : 'opportunity';
  let body: string;
  if (current === 'opportunity') body = await opportunityView(userid, token);
  else if (current === 'trending') body = await trendingView();
  else if (current === 'favorites') body = await favoritesView(userid);
  else body = await accountView(userid);
  return renderMobilePanel(userid, token, tab, body);
}
