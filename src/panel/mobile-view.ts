import { readAssociationArchives } from '../agent/association-archive.js';
import { escapeHtml } from '../http/html.js';
import { displayRepoName } from '../shared/repo-display.js';

/**
 * 移动端面板（v11 定稿）：机会/热榜/收藏/我的 四 Tab，机会页按日期往下堆。
 *
 * 独立样式、独立 HTML——不复用 renderPage 的深墨玻璃主题，
 * 因为移动端定稿是浅色 + 硬边框像素语言，和桌面面板是两套设计。
 * 旧视图仍通过「我的」Tab 里的链接保留，渐进迁移、不破坏现有功能。
 */

const MOBILE_CSS = `
  :root{color-scheme:light;--page:#FAFAF9;--card:#fff;--ink:#1a1c2c;--muted:#6b6b78;--red:#c0392b;--blue:#2563eb;}
  *{box-sizing:border-box;}
  body{margin:0;background:#e4e4e2;font-family:-apple-system,BlinkMacSystemFont,"PingFang SC","Microsoft YaHei",sans-serif;color:var(--ink);line-height:1.7;}
  .wrap{max-width:420px;margin:0 auto;background:var(--page);border-left:3px solid var(--ink);border-right:3px solid var(--ink);min-height:100vh;}
  .status{height:34px;display:flex;align-items:center;justify-content:space-between;padding:0 18px;font-size:12px;border-bottom:2px solid var(--ink);}
  .tabs{display:flex;border-bottom:2px solid var(--ink);background:var(--card);position:sticky;top:0;z-index:5;}
  .tab{flex:1;display:flex;flex-direction:column;align-items:center;gap:2px;padding:9px 0 8px;border-right:2px solid var(--ink);color:var(--muted);text-decoration:none;}
  .tab:last-child{border-right:none;}
  .tab.on{background:var(--ink);color:#fff;}
  .tab .txt{font-size:11px;}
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
  /* 空状态彩蛋：接星星。极小的游戏区，不抢「去收藏」的主提示。 */
  .egg{margin:16px 12px;padding:12px;background:#fff;border:2px solid var(--ink);}
  .egg-title{font-size:11px;color:var(--muted);margin-bottom:8px;}
  .egg-stage{position:relative;height:120px;background:#FAFAF9;border:2px solid var(--ink);overflow:hidden;touch-action:manipulation;}
  .egg-player{position:absolute;bottom:8px;width:24px;height:24px;image-rendering:pixelated;transition:left .08s linear;}
  .egg-star{position:absolute;font-size:16px;line-height:1;}
  .egg-score{font-size:11px;color:var(--muted);margin-top:8px;text-align:center;}
  .egg-win{font-size:12px;color:var(--ink);text-align:center;margin-top:6px;font-weight:600;}
  .legacy{margin:16px 12px;padding:12px;background:#fff;border:2px solid var(--ink);}
  .legacy a{display:block;padding:6px 0;color:var(--ink);text-decoration:none;font-size:13px;border-bottom:1px solid #eee;}
`;

// 像素图标：8x8 矩阵（和原型一致）
const PAL: Record<string, Record<string, string>> = {
  gem: { D: '#1e3a8a', A: '#60a5fa', B: '#bfdbfe' },
  fire: { D: '#b45309', A: '#f97316', B: '#fde047' },
  bookmark: { D: '#92400e', A: '#fbbf24', B: '#fef3c7' },
  person: { D: '#1a1c2c', A: '#fcd9b6', B: '#2563eb' },
};
const ICONS: Record<string, string[]> = {
  gem: ['..DDDD..', '.DABBBAD', 'DABBBBBAD', 'DABBBBBAD', '.DABBABD', '..DABAD.', '...DD...', '........'],
  fire: ['...D....', '..DADD..', '.DABADD.', '.DABBAD.', 'DABBBBAD', 'DABBBAD.', '.DABAD..', '..DD....'],
  bookmark: ['.DDDDDD.', '.DBBBBD.', '.DBAABD.', '.DBAABD.', '.DBBBBD.', '.DAAABD.', '..DDDD..', '...DD...'],
  person: ['..DDDD..', '.DAAAAD.', '.DABABD.', '.DAAAAD.', '.DABBAD.', 'DBBBBBBD', 'DBBBBBBD', '.DD..DD.'],
};

function pixelIcon(name: string): string {
  const m = ICONS[name] ?? ICONS.gem!;
  const p = PAL[name] ?? PAL.gem!;
  let rects = '';
  for (let y = 0; y < 8; y++) {
    for (let x = 0; x < 8; x++) {
      const c = m[y]![x];
      if (c === '.') continue;
      rects += `<rect x="${x}" y="${y}" width="1" height="1" fill="${p[c] ?? '#fff'}"/>`;
    }
  }
  return `<svg viewBox="0 0 8 8" width="22" height="22" shape-rendering="crispEdges" xmlns="http://www.w3.org/2000/svg">${rects}</svg>`;
}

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

/** 机会页：按日期往下堆，读永久归档。 */
async function opportunityView(userid: string, token: string): Promise<string> {
  const archives = await readAssociationArchives(userid, 7);
  if (archives.length === 0) {
    // 空状态彩蛋：接星星小游戏。纯前端、无后端状态、刷新即重置——
    // 「去收藏」的提示仍是主信息，游戏只是让第一次来的用户会心一笑。
    return `<div class="empty">还没有机会记录——先收藏几个仓库，或用企微发「机会」试试。</div>
      ${emptyStateEgg()}`;
  }
  // 同名才显示 owner：按「当天这批」判断，跨天同名不互相影响。
  const allNames = archives.flatMap((a) => a.candidates.map((c) => c.fullName));
  let html = '';
  for (const archive of archives) {
    const dateLabel = archive.date === new Date().toISOString().slice(0, 10)
      ? '今天'
      : archive.date;
    html += `<div class="daylabel">${escapeHtml(dateLabel)}</div><div class="list">`;
    for (const c of archive.candidates.slice(0, 3)) {
      const ogUrl = `/api/og-pixel?repo=${encodeURIComponent(c.fullName)}`;
      const delta = '';
      const shown = displayRepoName(c.fullName, allNames);
      html += `<a class="card" href="${escapeHtml(c.htmlUrl)}">
        <div class="body">
          <span class="tag">${escapeHtml(c.matchedTheme)}</span>
          <div class="title">${escapeHtml(shown)}</div>
          <div class="desc">${escapeHtml(c.description ?? '')}</div>
          <div class="meta"><span>★ ${c.stars.toLocaleString()}</span>${delta}</div>
        </div>
        <img class="anchor" src="${ogUrl}" alt="">
      </a>`;
    }
    html += '</div>';
  }
  void token;
  return html;
}

/**
 * 空状态彩蛋：接星星。
 *
 * 灵感来自 Chrome 小恐龙——「用户最沮丧的瞬间」投入微小惊喜，回报最大。
 * 这里用户刚来、没有数据、页面本该空白，所以放一个纯前端小游戏。
 * 无后端状态、无 localStorage、刷新即重置，绝不影响主线功能。
 */
function emptyStateEgg(): string {
  const person = pixelIcon('person').replace('width="22" height="22"', 'width="24" height="24"');
  return `<div class="egg">
    <div class="egg-title">闲着也是闲着 · 接住 5 颗星星</div>
    <div class="egg-stage" id="egg-stage">${person.replace('<svg', '<svg class="egg-player" id="egg-player" style="left:50%"')}</div>
    <div class="egg-score" id="egg-score">0 / 5</div>
    <div class="egg-win" id="egg-win" hidden>好眼力！去收藏几个仓库，明天就有你的机会了 ✦</div>
  </div>
  <script>
  (function(){
    var stage=document.getElementById('egg-stage'), player=document.getElementById('egg-player'),
        score=document.getElementById('egg-score'), win=document.getElementById('egg-win');
    if(!stage||!player||!score||!win) return;
    var n=0, x=50, star=null, sx=0, sy=0, timer=null;
    function move(dx){ x=Math.max(2,Math.min(88,x+dx)); player.style.left=x+'%'; }
    stage.addEventListener('click',function(e){ move(e.clientX<stage.getBoundingClientRect().left+stage.clientWidth/2?-12:12); });
    function drop(){
      if(n>=5) return;
      star=document.createElement('span'); star.className='egg-star'; star.textContent='✦';
      sx=Math.random()*88; sy=0; star.style.left=sx+'%'; star.style.top=sy+'px';
      stage.appendChild(star);
      timer=setInterval(function(){
        sy+=4;
        if(sy>100){ clearInterval(timer); star.remove(); drop(); return; }
        star.style.top=sy+'px';
        if(sy>=88 && Math.abs(sx-x)<10){ clearInterval(timer); star.remove(); n++; score.textContent=n+' / 5'; if(n>=5){ win.hidden=false; } else { drop(); } }
      },40);
    }
    stage.addEventListener('touchmove',function(e){ move(e.touches[0].clientX<stage.getBoundingClientRect().left+stage.clientWidth/2?-12:12); },{passive:true});
    drop();
  })();
  </script>`;
}

/** 我的页：把旧面板功能收进来，渐进迁移。 */
function accountView(token: string): string {
  const links: Array<[string, string]> = [
    ['总览', 'overview'],
    ['历史简报', 'history'],
    ['跟踪的仓库', 'tracking'],
    ['我的记忆', 'memory'],
    ['设置', 'settings'],
  ];
  return `<div class="legacy">${links
    .map(([label, view]) => `<a href="/api/panel?view=${view}&t=${encodeURIComponent(token)}">${label} →</a>`)
    .join('')}</div>`;
}

export function renderMobilePanel(
  userid: string,
  token: string,
  tab: string,
  archivesHtml: string,
): string {
  const validTabs = new Set(['opportunity', 'trending', 'favorites', 'account']);
  const current = validTabs.has(tab) ? tab : 'opportunity';
  let body: string;
  if (current === 'account') body = accountView(token);
  else if (current === 'opportunity') body = archivesHtml;
  else body = `<div class="empty">「${current === 'trending' ? '热榜' : '收藏'}」还在迁移中——暂时请从旧面板查看。</div>`;

  return `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>机会 · 脉冲</title><style>${MOBILE_CSS}</style></head>
    <body><div class="wrap"><div class="status"><span>脉冲</span><span>▮▮▮</span></div>
    ${tabs(current, token)}${body}</div></body></html>`;
}

/** 供 handler 调用：异步生成机会页内容再组装。 */
export async function renderMobilePanelAsync(
  userid: string,
  token: string,
  tab: string,
): Promise<string> {
  const archivesHtml = await opportunityView(userid, token);
  return renderMobilePanel(userid, token, tab, archivesHtml);
}
