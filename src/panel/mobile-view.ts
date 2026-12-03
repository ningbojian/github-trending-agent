import { readAssociationArchives } from '../agent/association-archive.js';
import { shanghaiToday } from '../agent/time.js';
import { escapeHtml } from '../http/html.js';
import { displayRepoName } from '../shared/repo-display.js';
import { pixelIcon } from './pixel-icons.js';
import { GHCAT_CSS, githubCatFooterH5 } from './github-cat.js';
import { lockOpportunity, readRecentClaims } from './opportunity-claim.js';
import { buildClickLink } from './click.js';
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
  .daynote{margin:-2px 12px 10px;font-size:11px;color:var(--muted);line-height:1.5;}
  .list{padding:0 12px;}
  .card{background:var(--card);border:2px solid var(--ink);box-shadow:4px 4px 0 var(--ink);padding:12px;margin-bottom:12px;color:var(--ink);}
  .card-main{display:flex;gap:10px;color:var(--ink);text-decoration:none;}
  .card-actions{margin-top:9px;display:flex;gap:6px;justify-content:flex-end;flex-wrap:wrap;}
  .fav-form button{padding:4px 10px;background:#fff;color:var(--ink);border:2px solid var(--ink);font-size:11px;font-family:inherit;cursor:pointer;}
  .fav-form button.faved{background:var(--ink);color:#fff;}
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
  .coinfield{position:relative;height:88px;background:#cfe8a8;border:2px solid var(--ink);overflow:hidden;touch-action:manipulation;}
  /* 星露谷场景：草地瓦片（深浅格）+ 泥土带 + 像素云/草丛 */
  .coinfield::before{content:"";position:absolute;left:0;right:0;bottom:0;height:10px;background:repeating-linear-gradient(90deg,#8b5a2b 0 8px,#a06a35 8px 16px);border-top:2px solid var(--ink);}
  .coinfield::after{content:"";position:absolute;inset:0;background:repeating-linear-gradient(90deg,rgba(255,255,255,.12) 0 12px,transparent 12px 24px);pointer-events:none;}
  .coin-cloud{position:absolute;width:16px;height:8px;background:#fff;border:2px solid var(--ink);opacity:.9;}
  .coin-cloud.a{top:8px;left:16%;}.coin-cloud.b{top:16px;left:64%;width:20px;}
  .coin-bush{position:absolute;bottom:10px;width:12px;height:10px;background:#3f7d3f;border:2px solid #265c26;clip-path:polygon(0 100%,20% 30%,40% 70%,60% 10%,80% 60%,100% 100%);}
  .coin-bush.a{left:8%;}.coin-bush.b{right:10%;}
  .coin-player{position:absolute;bottom:10px;left:12px;image-rendering:pixelated;z-index:2;}
  /* 跳跃：只有起跳后头部才进入金币轨道（金币固定上方，平时两者分层不重叠） */
  .coin-player.jump{animation:playerJump .42s steps(6) 1;}
  @keyframes playerJump{0%,100%{transform:translateY(0)}50%{transform:translateY(-36px)}}
  /* 金币只在上方轨道左右游走，永不穿过下方的小人 */
  .coin{position:absolute;top:6px;left:100%;z-index:2;image-rendering:pixelated;}
  .coin.roam{animation:coinRoam 2.8s linear infinite,coinSpin .5s steps(2) infinite;}
  @keyframes coinRoam{0%{left:100%}50%{left:42%}100%{left:-20px}}
  @keyframes coinSpin{0%{transform:scaleX(1)}50%{transform:scaleX(.4)}100%{transform:scaleX(1)}}
  /* 吃到时炸开的像素碎屑 */
  .spark{position:absolute;width:4px;height:4px;background:#fbbf24;z-index:3;animation:sparkFly .45s ease-out forwards;}
  @keyframes sparkFly{0%{transform:translate(0,0);opacity:1}100%{transform:translate(var(--dx),var(--dy));opacity:0}}
  .coin-win{font-size:13px;color:var(--ink);text-align:center;margin-top:8px;font-weight:600;}
  .reveal{display:none;}
  .reveal.on{display:block;}
  .coinstage.done .coinfield,.coinstage.done .coin-hint{display:none;}
  /* 我的页：像素风信息卡 */
  .info{margin:12px;background:#fff;border:2px solid var(--ink);box-shadow:4px 4px 0 var(--ink);padding:14px;}
  .info-row{display:flex;justify-content:space-between;padding:8px 0;border-bottom:1px dashed #ddd;font-size:13px;}
  .info-row:last-child{border:0;}
  .info-row span:last-child{font-weight:600;}
  /* 我的页可交互表单 */
  .form-title{font-size:13px;font-weight:600;margin-bottom:10px;}
  .form-note{font-size:11px;color:var(--muted);line-height:1.5;margin:2px 0 8px;}
  .info label{display:block;font-size:12px;color:var(--muted);margin:8px 0;}
  .info input{display:block;width:100%;margin-top:4px;padding:7px;border:2px solid var(--ink);font-family:inherit;font-size:13px;background:#fff;}
  .info button,.info .link{display:inline-block;margin-top:10px;padding:8px 12px;background:var(--ink);color:#fff;border:2px solid var(--ink);font-size:12px;font-family:inherit;cursor:pointer;text-decoration:none;}
  .info button.wide,.info .link.wide{display:block;width:100%;text-align:center;}
  .info .link.wide{background:#fff;color:var(--ink);}
  .info button.danger{background:#fff;color:#c0392b;border-color:#c0392b;}
  .fact{display:flex;justify-content:space-between;align-items:center;gap:8px;padding:6px 0;border-bottom:1px dashed #ddd;font-size:12px;}
  .fact button{margin:0;padding:3px 8px;font-size:11px;}
  .hint{font-size:12px;color:var(--muted);}
  .toast{position:fixed;left:50%;top:16px;transform:translateX(-50%);z-index:30;padding:9px 14px;border:2px solid var(--ink);font-size:12px;box-shadow:3px 3px 0 var(--ink);}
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

interface CardCtx {
  userid: string;
  token: string;
  baseUrl: string;
  favorite?: boolean;
}

function repoCard(
  repo: MobileRepo,
  allNames: string[],
  ctx: CardCtx,
  theme?: string,
  showFeedback = false,
): string {
  // 正确端点：/api/panel?view=og-pixel&repo=...（之前写成 /api/og-pixel 导致全部裂图）
  const ogUrl = `/api/panel?view=og-pixel&repo=${encodeURIComponent(repo.fullName)}`;
  const shown = displayRepoName(repo.fullName, allNames);
  // 卡片点击走短链：记 repo_clicks，行为画像才有信号（直接跳 GitHub 等于白点）
  const clickUrl = buildClickLink(ctx.baseUrl, ctx.userid, repo.fullName);
  const favAction = ctx.favorite ? 'unfavorite' : 'favorite';
  const favLabel = ctx.favorite ? '取消收藏' : '收藏';
  return `<div class="card">
    <a class="card-main" href="${escapeHtml(clickUrl)}" target="_self">
      <div class="body">
        ${theme !== '__none__' ? `<span class="tag">${escapeHtml(theme ?? shown)}</span>` : `<div class="title">${escapeHtml(shown)}</div>`}
        ${theme && theme !== '__none__' ? `<div class="title">${escapeHtml(shown)}</div>` : ''}
        <div class="desc">${escapeHtml(repo.description ?? '')}</div>
        <div class="meta"><span>★ ${repo.stars.toLocaleString()}</span></div>
      </div>
      <img class="anchor" src="${ogUrl}" alt="">
    </a>
    <div class="card-actions">
      <form class="fav-form" data-repo="${escapeHtml(repo.fullName)}" data-action="${favAction}">
        <button type="submit" class="${ctx.favorite ? 'faved' : ''}">${favLabel}</button>
      </form>
      ${showFeedback ? `<form class="fav-form" data-repo="${escapeHtml(repo.fullName)}" data-action="like">
        <button type="submit">感兴趣</button>
      </form>
      <form class="fav-form" data-repo="${escapeHtml(repo.fullName)}" data-action="dislike">
        <button type="submit">不感兴趣</button>
      </form>` : ''}
    </div>
  </div>`;
}

/** 顶金币首屏：服务端锁定一个未领项目，前端吃金币揭晓，POST 领取落记录。 */
function coinStage(
  ctx: CardCtx,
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
      { fullName, description: label, stars: score, htmlUrl, tag: label },
      [fullName], ctx, label, true,
    )}</div>
  </div>`;
  return `<div class="coinstage" id="coinstage">
    <div class="hint coin-hint">点屏幕左右两侧 · 小人跳起来吃金币</div>
    <div class="coinfield" id="coinfield">
      <span class="coin-cloud a"></span><span class="coin-cloud b"></span>
      <span class="coin-bush a"></span><span class="coin-bush b"></span>
      ${pixelIcon('farmer', 28).replace('<svg', '<svg class="coin-player"')}
      <span class="coin roam" id="coin">${pixelIcon('coin', 18)}</span>
    </div>
    <div class="coin-win" id="coin-win" hidden>叮！多了一个机会项目 ✦</div>
    ${card}
  </div>
  <script>
  (function(){
    var field=document.getElementById('coinfield'), coin=document.getElementById('coin'),
        player=field&&field.querySelector('.coin-player'), stage=document.getElementById('coinstage'),
        win=document.getElementById('coin-win'), reveal=document.getElementById('coin-reveal');
    if(!field||!coin||!player||!stage||!win||!reveal) return;
    var x=12, caught=false, jumping=false, lastTouch=0;
    function burst(){
      var r=coin.getBoundingClientRect(), f=field.getBoundingClientRect();
      var dirs=[[-18,-16],[0,-22],[18,-16],[-14,6],[14,6]];
      dirs.forEach(function(d){
        var s=document.createElement('span'); s.className='spark';
        s.style.left=(r.left-f.left+5)+'px'; s.style.top=(r.top-f.top+5)+'px';
        s.style.setProperty('--dx',d[0]+'px'); s.style.setProperty('--dy',d[1]+'px');
        field.appendChild(s); setTimeout(function(){s.remove();},500);
      });
    }
    // 金币在上方轨道、小人在下方，平时分层不重叠；只有跳到最高点才判定一次
    function checkCatch(){
      if(caught) return;
      var c=coin.getBoundingClientRect(), p=player.getBoundingClientRect();
      if(Math.abs((c.left+c.width/2)-(p.left+p.width/2))<26){
        caught=true; coin.style.display='none'; win.hidden=false; burst();
        stage.classList.add('done'); reveal.classList.add('on');
        var body=new URLSearchParams(); body.set('repo','${escapeHtml(fullName)}'); body.set('lock','${escapeHtml(lock)}');
        fetch('/api/panel?view=mobile&action=claim&t=${encodeURIComponent(token)}',{
          method:'POST',headers:{'content-type':'application/x-www-form-urlencoded'},body:body
        }).catch(function(){});
      }
    }
    function onTap(e){
      if(caught||jumping) return;
      var isTouch=!!e.touches;
      if(!isTouch && Date.now()-lastTouch<700) return; // touchstart 后的合成 click 去重
      if(isTouch) lastTouch=Date.now();
      var cx=isTouch?e.touches[0].clientX:e.clientX;
      // 点左半往左移、右半往右移，然后起跳
      x=Math.max(2,Math.min(field.clientWidth-30,x+(cx<field.getBoundingClientRect().left+field.clientWidth/2?-16:16)));
      player.style.left=x+'px';
      jumping=true;
      player.classList.remove('jump'); void player.offsetWidth; player.classList.add('jump');
      setTimeout(checkCatch,210);                    // 跳跃最高点判定一次
      setTimeout(function(){ player.classList.remove('jump'); jumping=false; },440);
    }
    field.addEventListener('click',onTap);
    field.addEventListener('touchstart',onTap,{passive:true});
  })();
  </script>`;
}

/** 机会页：首屏顶金币（若有未领项目）+ 按日期往下堆的归档。 */
async function opportunityView(userid: string, token: string, ctx: CardCtx): Promise<string> {
  const archives = await readAssociationArchives(userid, 7);
  const allNames = archives.flatMap((a) => a.candidates.map((c) => c.fullName));
  const today = shanghaiToday();
  const claimed = await readRecentClaims(userid);

  // 首屏顶金币：最近 7 天归档里挑一个未领的项目（服务端锁定，前端只揭晓）。
  // 不局限今天——用户可能今天没发「机会」，但昨天/前天有归档，也该有游戏玩。
  let head = '';
  const firstUnclaimed = archives
    .flatMap((a) => a.candidates)
    .find((c) => !claimed.has(c.fullName));
  if (firstUnclaimed) {
    head = coinStage(
      ctx,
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
      body += repoCard(
        {
          fullName: c.fullName,
          description: c.description,
          stars: c.stars,
          htmlUrl: c.htmlUrl,
          tag: c.matchedTheme,
        },
        allNames,
        ctx,
        c.matchedTheme,
        true, // 机会页才有口味反馈；热榜/收藏不需要
      );
    }
    body += '</div>';
  }
  if (!head && !body) {
    body = '<div class="empty">还没有机会记录——先在微信里发「机会」，或收藏几个仓库。</div>';
  }
  return head + body;
}

function trendingView(ctx: CardCtx): Promise<string> {
  return mobileTrending().then((items) => {
    if (items.length === 0) return '<div class="empty">今日热榜还没生成，稍后再来看。</div>';
    return `<div class="daylabel">今日热榜</div>
      <div class="daynote">近 7 天涨星聚合，和官方当日榜不同</div>
      <div class="list">${items
      .map((r) => repoCard(r, items.map((x) => x.fullName), ctx))
      .join('')}</div>`;
  });
}

function favoritesView(userid: string, ctx: CardCtx): Promise<string> {
  return mobileFavorites(userid).then((items) => {
    if (items.length === 0) return '<div class="empty">还没有收藏——在微信里收藏仓库后会显示在这里。</div>';
    const favCtx: CardCtx = { ...ctx, favorite: true };
    return `<div class="daylabel">我的收藏 · ${items.length}</div><div class="list">${items
      .map((r) => repoCard(r, items.map((x) => x.fullName), favCtx, '__none__'))
      .join('')}</div>`;
  });
}

function accountView(userid: string, token: string): Promise<string> {
  return mobileAccount(userid).then((a) => {
    const facts = a.facts.length
      ? a.facts.map((f, i) => `<div class="fact"><span>${escapeHtml(f)}</span><button type="button" data-forget="${escapeHtml(f)}">删</button></div>`).join('')
      : '<div class="hint">还没有记忆——在微信里说「记住……」即可。</div>';
    const topics = a.topics.length ? a.topics.map((t) => escapeHtml(t)).join('、') : '未设置';
    return `<div class="info">
      <div class="info-row"><span>订阅状态</span><span>${a.active ? '已订阅' : '已暂停'}</span></div>
      <div class="info-row"><span>跟踪仓库</span><span>${a.tracked}</span></div>
      <div class="info-row"><span>关注方向</span><span>${topics}</span></div>
    </div>

    <form class="info" data-action="save-prefs">
      <div class="form-title">推送设置</div>
      <label>推送时间 <input name="pushTime" type="time" min="09:00" value="${escapeHtml(a.pushTime)}" required></label>
      <div class="form-note">榜单 08:30 更新，最早 09:00；定时在 09:00 / 10:00 两轮触发，设 09:01 会在 10:00 那轮发出。</div>
      <label>每日条数 <input name="digestCount" type="number" min="1" max="8" value="${a.digestCount}" required></label>
      <label>每 N 天推一次 <input name="intervalDays" type="number" min="1" max="30" value="${a.intervalDays}" required></label>
      <label>关键词（逗号分隔） <input name="keywords" value="${escapeHtml(a.keywords.join('，'))}" placeholder="agent，前端"></label>
      <label>语言（逗号分隔） <input name="languages" value="${escapeHtml(a.languages.join('，'))}" placeholder="Python，Rust"></label>
      <button type="submit">保存设置</button>
    </form>

    <div class="info">
      <div class="form-title">追踪的仓库</div>
      ${a.trackedItems.length
        ? a.trackedItems.map((t) => `<div class="fact"><span>${escapeHtml(t.displayName)}</span><button type="button" data-remove-tracked="${escapeHtml(t.identifier)}">取消</button></div>`).join('')
        : '<div class="hint">还没有追踪——发「追踪 owner/repo」添加。</div>'}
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
      <div class="form-title">我的记忆</div>
      ${facts}
      <form data-action="remember">
        <input name="fact" placeholder="写一条要记住的…" required>
        <button type="submit">记住</button>
      </form>
      ${a.facts.length ? '<button type="button" class="wide danger" data-action="forget-all">清空记忆</button>' : ''}
    </div>

    <div class="info">
      <div class="form-title">AI 模型</div>
      <a class="wide link" href="${escapeHtml(a.setKeyUrl)}">配置 / 更换我的 AI Key →</a>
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
      document.querySelectorAll('button[data-action]').forEach(function(b){
        b.addEventListener('click',function(){ post(b.getAttribute('data-action'),{}); });
      });
      document.querySelectorAll('button[data-forget]').forEach(function(b){
        b.addEventListener('click',function(){ post('forget',{term:b.getAttribute('data-forget')}); });
      });
      document.querySelectorAll('button[data-remove-tracked]').forEach(function(b){
        b.addEventListener('click',function(){ post('remove-tracked',{identifier:b.getAttribute('data-remove-tracked')}); });
      });
    })();
    </script>`;
  });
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
    <body><div class="wrap">${tabs(current, token)}${body}${githubCatFooterH5()}</div>
    <div class="toast" id="card-toast" hidden></div>
    <script>
    (function(){
      var toast=document.getElementById('card-toast');
      function show(msg,ok){ if(!toast)return; toast.textContent=msg; toast.style.background=ok?'#EAF3DE':'#FCEBEB'; toast.hidden=false; setTimeout(function(){toast.hidden=true;},2600); }
      document.querySelectorAll('.fav-form').forEach(function(f){
        f.addEventListener('submit',function(e){
          e.preventDefault();
          var repo=f.getAttribute('data-repo'), action=f.getAttribute('data-action');
          var body=new URLSearchParams(); body.set('repo',repo);
          show('处理中…',true);
          fetch('/api/panel?view=mobile&action='+action+'&t=${encodeURIComponent(token)}',{
            method:'POST',headers:{'content-type':'application/x-www-form-urlencoded'},body:body
          }).then(function(r){return r.json();}).then(function(j){ show(j.message,j.ok); if(j.ok) setTimeout(function(){location.reload();},900); }).catch(function(){show('网络错误，稍后再试。',false);});
        });
      });
    })();
    </script></body></html>`;
}

/** 供 handler 调用：按 Tab 只取需要的数据，组装。 */
export async function renderMobilePanelAsync(
  userid: string,
  token: string,
  tab: string,
  baseUrl: string,
): Promise<string> {
  const validTabs = new Set(['opportunity', 'trending', 'favorites', 'account']);
  const current = validTabs.has(tab) ? tab : 'opportunity';
  const ctx: CardCtx = { userid, token, baseUrl };
  let body: string;
  if (current === 'opportunity') body = await opportunityView(userid, token, ctx);
  else if (current === 'trending') body = await trendingView(ctx);
  else if (current === 'favorites') body = await favoritesView(userid, ctx);
  else body = await accountView(userid, token);
  return renderMobilePanel(userid, token, tab, body);
}
