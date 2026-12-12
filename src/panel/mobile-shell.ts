import { GHCAT_CSS } from './github-cat.js';
import { escapeHtml } from '../http/html.js';
import { shareMetaTags, type ShareMeta } from './share-meta.js';

/**
 * H5 外壳：一份 CSS + 一个文档模板，四个 Tab 与「设置模型」这类附属页共用。
 *
 * 为什么单独抽出来：面板页与设置页原本各自一套样式，用户点「更换 AI Key」
 * 会掉进另一套视觉里，看着像两个产品。外壳只提供「同一张纸」，内容各写各的。
 */

export const MOBILE_CSS = `
  :root{color-scheme:light;--page:#FAFAF9;--card:#fff;--ink:#1a1c2c;--muted:#6b6b78;--red:#c0392b;--blue:#2563eb;--green:#3f7d3f;}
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
  /* 今日观察：热榜顶部一段判断，暖色底和项目卡分开，不抢列表 */
  .obs{margin:0 12px 14px;padding:11px 13px;background:#fdf9ec;border:2px solid var(--ink);box-shadow:3px 3px 0 var(--ink);}
  .obs-line{font-size:12.5px;line-height:1.65;padding-left:15px;text-indent:-15px;}
  .obs-line+.obs-line{margin-top:5px;}
  .obs-foot{margin-top:8px;padding-top:7px;border-top:1px dashed #ddd6c2;font-size:10px;color:var(--muted);}
  .list{padding:0 12px;}
  .card{background:var(--card);border:2px solid var(--ink);box-shadow:4px 4px 0 var(--ink);padding:9px;margin-bottom:10px;color:var(--ink);}
  /* 金币奖品占位：第三张卡位先占住，但不泄露是哪家；揭晓后按正常卡片渲染 */
  .card.locked{display:flex;align-items:center;gap:9px;background:#fdf3d0;cursor:default;}
  .card.locked .lk-ico{flex:none;width:34px;height:34px;display:flex;align-items:center;justify-content:center;
    border:2px dashed var(--muted);background:#fff;}
  .card.locked .lk-ico svg{shape-rendering:crispEdges;display:block;}
  .card.locked .lk-txt{flex:1;min-width:0;font-size:11px;line-height:1.5;color:var(--muted);}
  .card.locked .lk-txt b{display:block;font-size:12.5px;font-weight:600;color:var(--ink);}
  /* 取消收藏后这张卡要从收藏页离开：先淡出 160ms 再摘节点。
     凭空消失会让人怀疑自己点错了行，看得见它走才踏实；摘完再判空态，不整页刷新。 */
  .card.leaving{opacity:0;transform:translateX(10px);transition:opacity .16s ease,transform .16s ease;pointer-events:none;}
  .card-main{display:flex;gap:10px;color:var(--ink);text-decoration:none;}
  .card-actions{margin-top:5px;display:flex;gap:5px;justify-content:flex-end;flex-wrap:wrap;}
  .body{flex:1;min-width:0;}
  /* 首行：仓库名 + 星标。名字缩到 12px 给简介让位，长名字省略号。 */
  .topline{display:flex;align-items:center;justify-content:space-between;gap:6px;margin-bottom:5px;}
  .topline .repo-name{flex:1;min-width:0;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:12px;font-weight:700;line-height:1.2;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
  /* 推荐理由 / 上榜事实：比标签更有解释力，一行放不下就换行，不截断。 */
  .reason-line{margin:-1px 0 6px;font-size:11px;line-height:1.45;color:var(--muted);word-break:break-word;}
  .reason-line::before{content:"✦";margin-right:4px;color:var(--blue);}
  .tag{display:inline-block;font-size:11px;color:var(--ink);background:#eef2ff;border:2px solid var(--ink);padding:1px 5px;}
  /* 中文简介是标题：4 行封顶，容纳两句推荐（50–65 字）；旧快照 28 字只占 2 行 */
  .headline{font-size:14px;font-weight:600;line-height:1.4;display:-webkit-box;-webkit-line-clamp:4;-webkit-box-orient:vertical;overflow:hidden;word-break:break-word;}
  /* 「适合谁」单独一行：虚线边框和分类标签区分开，不跟仓库名抢首行宽度 */
  .fit-line{margin-top:6px;}
  .tag.fit{font-size:11px;color:var(--muted);background:transparent;border:2px dashed var(--muted);padding:0 5px;}
  .meta{font-size:11px;margin:0;display:flex;gap:10px;flex:none;line-height:1.2;}
  .meta .up{color:var(--red);}
  .anchor{flex:none;width:60px;height:60px;border:2px solid var(--ink);image-rendering:pixelated;background:#f4f1ea;}
  .empty{padding:24px 12px;text-align:center;color:var(--muted);font-size:13px;}
  .empty .empty-act{margin:14px 0 10px;}
  /* 空态里的绑定按钮：和卡片按钮同一套硬边框像素语言 */
  .bind-btn{display:inline-flex;align-items:center;gap:8px;padding:9px 18px;border:2px solid var(--ink);background:#fff;color:var(--ink);box-shadow:3px 3px 0 var(--ink);font-size:13px;font-family:inherit;text-decoration:none;}
  .bind-btn:active{transform:translate(2px,2px);box-shadow:1px 1px 0 var(--ink);}
  .empty a{display:inline-block;margin-top:10px;padding:7px 12px;border:2px solid var(--ink);background:#fff;color:var(--ink);text-decoration:none;font-size:12px;box-shadow:3px 3px 0 var(--ink);}
  /* 像素按钮：硬边框 + 偏移阴影 + 按下位移，和 Tab 同一套手感 */
  .pix-btn{display:inline-flex;align-items:center;gap:5px;padding:4px 8px;background:#fff;color:var(--ink);
    border:2px solid var(--ink);box-shadow:2px 2px 0 var(--ink);font-size:11px;font-family:inherit;
    line-height:1;cursor:pointer;-webkit-tap-highlight-color:transparent;}
  .pix-btn svg{shape-rendering:crispEdges;flex:none;display:block;}
  .pix-btn:active{transform:translate(2px,2px);box-shadow:0 0 0 var(--ink);}
  .pix-btn.on{background:#fdf3d0;}
  .pix-btn:disabled{opacity:.55;cursor:default;}
  /* 收藏按钮两套状态同屏，「.on」决定露哪一套：图标和文案永远同进同退，
     不会出现「文字说收藏、星星还是实心」的自相矛盾。 */
  .pix-btn .fav-yes,.pix-btn .fav-no{display:inline-flex;align-items:center;gap:5px;}
  .pix-btn .fav-yes{display:none;}
  .pix-btn.on .fav-yes{display:inline-flex;}
  .pix-btn.on .fav-no{display:none;}
  .fav-form{display:inline-flex;margin:0;}
  /* 心形按钮：空心是静止态，点亮后只换图标（红实心 / 灰裂心），文案不动。
     两套图标同屏，.on 决定露哪一套——和收藏按钮同一套做法。 */
  .pix-btn .heart-on,.pix-btn .heart-off{display:inline-flex;align-items:center;gap:5px;}
  .pix-btn .heart-on{display:none;}
  .pix-btn.on .heart-on{display:inline-flex;}
  .pix-btn.on .heart-off{display:none;}
  /* 和收藏的淡黄底分开：喜欢是淡粉、不喜欢是淡灰，状态一眼可分 */
  .like-btn.on{background:#ffe9ef;}
  .dislike-btn.on{background:#eeece6;}
  /* 不感兴趣 → 原地收成一行；仓库名还在，「展开」常驻，后悔了随时点回来。
     展开只是查看，不撤反馈信号——想撤销就再点一次灰心。 */
  .card-stub{display:none;width:100%;align-items:center;gap:8px;padding:0;background:none;border:0;
    font:inherit;color:var(--muted);cursor:pointer;text-align:left;}
  .card.is-collapsed .card-stub{display:flex;}
  .card.is-collapsed .card-full{display:none;}
  .card-stub svg{shape-rendering:crispEdges;flex:none;display:block;opacity:.8;}
  .card-stub .stub-name{flex:1;min-width:0;font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;
    font-size:12px;font-weight:700;color:var(--ink);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
  .card-stub .stub-note{flex:none;font-size:10px;}
  .card-stub .stub-expand{flex:none;font-size:11px;font-weight:600;color:var(--ink);text-decoration:underline;}
  /* 展开更多：虚线按钮，不抢卡片视觉 */
  .more-btn{display:block;width:calc(100% - 0px);margin:-2px 0 14px;padding:8px;background:#f4f1ea;color:var(--ink);
    border:2px dashed var(--ink);font:600 12px/1.4 inherit;cursor:pointer;font-family:inherit;}
  .more-btn:active{transform:translate(1px,1px);}
  /* 收藏分页：上一页/页码/下一页一条，太窄时自动换行 */
  .pager{display:flex;align-items:center;justify-content:center;gap:8px;flex-wrap:wrap;margin:2px 12px 18px;}
  .pg-btn{padding:6px 10px;border:2px solid var(--ink);background:#fff;color:var(--ink);text-decoration:none;
    font-size:11px;box-shadow:2px 2px 0 var(--ink);}
  .pg-btn:active{transform:translate(2px,2px);box-shadow:none;}
  .pg-btn.off{opacity:.4;box-shadow:none;border-style:dashed;}
  .pg-form{display:flex;align-items:center;gap:5px;font-size:11px;color:var(--muted);}
  .pg-form input{width:44px;padding:5px 4px;border:2px solid var(--ink);font:inherit;font-size:12px;text-align:center;background:#fff;color:var(--ink);}
  .pg-form button{padding:5px 9px;border:2px solid var(--ink);background:var(--ink);color:#fff;font:inherit;font-size:11px;cursor:pointer;}
  .fold{display:none;}
  /* 往期简报：按日期列出，每条带当时推送的中文简介；比卡片轻，不抢今天的榜 */
  .sent-day{font-size:11px;color:var(--muted);font-weight:600;padding:6px 0 2px;}
  .sent-row{display:flex;align-items:flex-start;justify-content:space-between;gap:8px;padding:7px 0;
    border-bottom:1px dashed #ddd;color:var(--ink);text-decoration:none;font-size:12px;}
  .sent-row .sr-main{flex:1;min-width:0;}
  .sent-row .sr-name{display:block;overflow:hidden;text-overflow:ellipsis;white-space:nowrap;}
  .sent-row .sr-desc{display:-webkit-box;-webkit-line-clamp:2;-webkit-box-orient:vertical;
    overflow:hidden;margin-top:2px;font-size:11.5px;line-height:1.45;color:var(--muted);}
  .sent-row .sr-star{flex:none;font-size:11px;color:var(--muted);}
  /* 新用户首屏：三步引导 + 方向 chips + 热榜推荐行（不是又一张大卡） */
  .start{margin:12px;background:#fff;border:2px solid var(--ink);box-shadow:4px 4px 0 var(--ink);padding:12px;}
  .start-title{font-size:14px;font-weight:600;margin-bottom:2px;}
  .start-step{display:flex;gap:8px;margin-top:12px;}
  .start-step b{font-size:12.5px;font-weight:600;}
  .step-no{flex:none;width:20px;height:20px;border:2px solid var(--ink);background:#fdf3d0;font-size:11px;
    font-weight:600;display:flex;align-items:center;justify-content:center;line-height:1;}
  .step-body{flex:1;min-width:0;}
  .pref-chips{display:flex;flex-wrap:wrap;gap:5px;margin:7px 0 8px;}
  .pref-chip{position:relative;display:inline-block;}
  .pref-chip input{position:absolute;opacity:0;pointer-events:none;}
  .pref-chip span{display:inline-block;padding:4px 8px;border:2px solid var(--ink);background:#fff;
    font-size:11px;line-height:1.3;box-shadow:2px 2px 0 var(--ink);}
  .pref-chip input:checked+span{background:var(--ink);color:#fff;}
  .pref-chip input:focus-visible+span{outline:2px solid var(--blue);outline-offset:2px;}
  .start .bind-btn{font-size:12px;padding:6px 12px;}
  .start-skip{display:block;margin-top:12px;font-size:11px;color:var(--muted);text-decoration:none;text-align:center;}
  .rec-list{margin-top:4px;}
  .rec-row{display:flex;align-items:center;justify-content:space-between;gap:8px;padding:6px 0;
    border-bottom:1px dashed #ddd;color:var(--ink);text-decoration:none;font-size:12px;}
  .rec-row:last-child{border-bottom:0;}
  .rr-main{min-width:0;display:flex;flex-direction:column;gap:1px;}
  .rr-name{font-weight:600;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
  .rr-desc{font-size:11px;color:var(--muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
  .rr-meta{flex:none;font-size:10px;color:var(--muted);}
  .start .daylabel{margin:12px 0 6px;}
  /* 本周值得读：横向卡片，左右滑；标题/摘要完整换行，不截断 */
  .reads-block{margin:2px 0 14px;}
  .read-list{display:flex;gap:8px;padding:2px 12px 10px;overflow-x:auto;scroll-snap-type:x mandatory;
    -webkit-overflow-scrolling:touch;scrollbar-width:none;}
  .read-list::-webkit-scrollbar{display:none;}
  .read-row{flex:0 0 min(78%,280px);display:flex;flex-direction:column;justify-content:space-between;gap:6px;
    padding:8px;background:#fff;border:2px solid var(--ink);box-shadow:3px 3px 0 var(--ink);scroll-snap-align:start;}
  .read-main{min-width:0;font-size:12px;line-height:1.5;}
  .read-title-row{display:flex;align-items:baseline;gap:6px;min-width:0;}
  .read-title{color:var(--ink);text-decoration:none;font-weight:600;white-space:normal;overflow-wrap:anywhere;min-width:0;}
  .read-src{flex:none;font-size:10px;color:var(--muted);white-space:nowrap;}
  .read-abs{font-size:11px;line-height:1.45;color:var(--muted);margin-top:2px;white-space:normal;overflow-wrap:anywhere;}
  .read-talk{font-size:10px;color:var(--muted);text-decoration:none;}
  .read-hint{font-size:10px;color:var(--muted);text-align:right;padding:0 12px;margin-top:-4px;}
  /* 换一批 */
  .shuffle-btn{display:block;width:calc(100% - 24px);margin:0 12px 6px;padding:10px;background:#fff;color:var(--ink);
    border:2px solid var(--ink);box-shadow:3px 3px 0 var(--ink);font:600 12px/1.4 inherit;font-family:inherit;cursor:pointer;}
  .shuffle-btn:active{transform:translate(2px,2px);box-shadow:1px 1px 0 var(--ink);}
  .shuffle-btn:disabled{opacity:.6;}
  .shuffle-note{margin:0 12px 16px;font-size:10px;color:var(--muted);text-align:center;}
  /* 顶部位：今日机会和成长进度共用一块面板，靠 data-mode 切内容，不再各占一个头 */
  .dock{margin:12px 0 0;}
  .dock .pane{margin:0 12px 12px;}
  .pane{background:#fff;border:2px solid var(--ink);box-shadow:4px 4px 0 var(--ink);overflow:hidden;}
  .pane-head{display:flex;align-items:center;gap:9px;width:100%;padding:10px 11px;background:none;
    border:0;font-family:inherit;color:var(--ink);text-align:left;cursor:pointer;-webkit-tap-highlight-color:transparent;}
  .pane-head:active{background:#f6f4ee;}
  .ph-ico{flex:none;width:24px;height:24px;display:flex;align-items:center;justify-content:center;line-height:0;}
  .ph-plant svg{height:20px;width:auto;image-rendering:pixelated;}
  .ph-txt{flex:1;min-width:0;display:flex;flex-direction:column;gap:1px;}
  .ph-txt b{font-size:13px;font-weight:600;}
  .ph-txt em{font-size:10px;color:var(--muted);font-style:normal;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
  .ph-arrow{flex:none;width:0;height:0;border-left:5px solid transparent;border-right:5px solid transparent;
    border-top:6px solid var(--ink);transition:transform .12s steps(2);}
  .pane[data-open="0"] .ph-arrow{transform:rotate(-90deg);}
  .pane-body{padding:0 11px 11px;}
  .pane[data-open="0"] .pane-body{display:none;}
  .pane-tip{font-size:11px;color:var(--muted);text-align:center;margin-bottom:8px;}

  /* 顶金币：首屏横条幅，金币游走，小人去吃，吃完翻牌成项目卡 */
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
  .reveal.on{display:block;margin-top:8px;}
  /* 一块面板两种内容：玩的时候是金币，领完换成成长卡（互斥，不叠加高度） */
  .slot{display:none;}
  .pane[data-mode="play"] .slot-play,
  .pane[data-mode="grow"] .slot-grow{display:block;}

  /* ---- 成长条：小人不动，旁边那株植物长大 ---- */
  .grow-card{display:flex;gap:11px;align-items:stretch;}
  .grow-stage{position:relative;flex:none;width:92px;height:72px;border:2px solid var(--ink);overflow:hidden;
    background:#cfe8a8 repeating-linear-gradient(90deg,rgba(255,255,255,.16) 0 10px,transparent 10px 20px);
    display:flex;align-items:flex-end;justify-content:center;gap:6px;padding:0 4px 8px;}
  .grow-stage::after{content:"";position:absolute;left:0;right:0;bottom:0;height:8px;z-index:1;
    background:repeating-linear-gradient(90deg,#a06a35 0 8px,#b0763c 8px 16px);border-top:2px solid #2f5d2f;}
  .pw{position:relative;flex:none;width:46px;height:56px;line-height:0;z-index:2;}
  .pz{position:absolute;bottom:0;left:50%;transform:translateX(-50%);line-height:0;will-change:clip-path;}
  .pz.old{opacity:0;}
  .grow-buddy{position:relative;z-index:2;line-height:0;}
  .tuft{position:absolute;bottom:8px;width:6px;height:6px;background:#3f7d3f;z-index:3;
    clip-path:polygon(0 100%,25% 20%,50% 100%,75% 30%,100% 100%);}
  .tuft.x{right:4px;}.tuft.y{left:24px;opacity:.7;}
  .grow-info{flex:1;min-width:0;display:flex;flex-direction:column;justify-content:center;gap:4px;}
  .grow-bar{height:9px;border:2px solid var(--ink);background:#fff;}
  .grow-bar i{display:block;height:100%;background:var(--green);transition:width .9s steps(9);}
  .grow-bar.full i{background:#f0b429;}
  .grow-next{font-size:10px;color:var(--muted);}
  .grow-today{font-size:10px;color:var(--muted);}
  .grow-today b{color:#3f7d3f;font-weight:600;}

  /* 升级粒子：1 格 = 1 像素块，全 rect，不用渐变 */
  .p{position:absolute;z-index:6;pointer-events:none;}
  .p.dirt{width:4px;height:4px;background:#b0763c;box-shadow:0 0 0 1px #5c3a18;z-index:0;}
  .p.leaf{width:5px;height:3px;background:#4a8f3c;box-shadow:0 0 0 1px #2f5d2f;}
  .p.petal{width:4px;height:4px;background:#e2628a;box-shadow:0 0 0 1px #a8405e;}
  .p.fruit{width:5px;height:5px;background:#d9483b;box-shadow:0 0 0 1px #7d241c;}
  .p.pollen{width:3px;height:3px;background:#f6b3c4;}
  .p.gold{width:3px;height:3px;background:#f0b429;box-shadow:0 0 0 1px #a06a35;}
  @keyframes pop{0%{transform:translate(0,0);opacity:1}55%{transform:translate(var(--dx,0),-14px);opacity:1}
    100%{transform:translate(var(--dx,0),9px);opacity:0}}
  @keyframes drift{0%{transform:translate(0,0);opacity:1}100%{transform:translate(var(--dx,0),var(--dy,0));opacity:0}}
  @keyframes fly{0%{transform:translate(0,0) rotate(0);opacity:1}
    100%{transform:translate(var(--dx,20px),var(--dy,40px)) rotate(140deg);opacity:0}}
  @keyframes drop{0%{transform:translate(0,0)}
    26%{transform:translate(0,var(--fall))}
    36%{transform:translate(0,calc(var(--fall) - 7px))}
    48%{transform:translate(0,var(--fall))}
    56%{transform:translate(0,calc(var(--fall) - 2px))}
    64%{transform:translate(0,var(--fall))}
    100%{transform:translate(var(--rx),var(--fall))}}
  @media (prefers-reduced-motion: reduce){
    .p{display:none;}
    .grow-bar i{transition:none;}
    .card.leaving{transition:none;}
  }
  /* 我的页：像素风信息卡 */
  .info{margin:12px;background:#fff;border:2px solid var(--ink);box-shadow:4px 4px 0 var(--ink);padding:14px;}
  .info-row{display:flex;justify-content:space-between;gap:10px;padding:8px 0;border-bottom:1px dashed #ddd;font-size:13px;}
  .info-row:last-child{border:0;}
  .info-row span:last-child{font-weight:600;text-align:right;}
  /* 我的页可交互表单 */
  .form-title{font-size:13px;font-weight:600;margin-bottom:10px;}
  .form-note{font-size:11px;color:var(--muted);line-height:1.55;margin:2px 0 8px;}
  .info label{display:block;font-size:12px;color:var(--muted);margin:8px 0;}
  .info input{display:block;width:100%;margin-top:4px;padding:7px;border:2px solid var(--ink);font-family:inherit;font-size:13px;background:#fff;color:var(--ink);}
  .info select{display:block;width:100%;margin-top:4px;padding:7px;border:2px solid var(--ink);font-family:inherit;font-size:13px;background:#fff;color:var(--ink);appearance:none;background-image:linear-gradient(45deg,transparent 50%,var(--ink) 50%),linear-gradient(135deg,var(--ink) 50%,transparent 50%);background-position:calc(100% - 16px) 50%,calc(100% - 11px) 50%;background-size:5px 5px,5px 5px;background-repeat:no-repeat;}
  .info button,.info .link{display:inline-block;margin-top:10px;padding:8px 12px;background:var(--ink);color:#fff;border:2px solid var(--ink);font-size:12px;font-family:inherit;cursor:pointer;text-decoration:none;}
  .info button.wide,.info .link.wide{display:block;width:100%;text-align:center;}
  .info .link.wide{background:#fff;color:var(--ink);}
  .info button.danger{background:#fff;color:#c0392b;border-color:#c0392b;}
  .fact{display:flex;justify-content:space-between;align-items:center;gap:8px;padding:6px 0;border-bottom:1px dashed #ddd;font-size:12px;}
  .fact button{margin:0;padding:3px 8px;font-size:11px;}
  /* 我的口味：一行摘要（超长省略）+ 看看/重置两个小按钮，不占版面 */
  .taste-line{font-size:12px;color:var(--muted);white-space:nowrap;overflow:hidden;text-overflow:ellipsis;}
  .taste-acts{display:flex;gap:8px;margin-top:10px;}
  .info .taste-btn{margin:0;flex:none;padding:5px 14px;background:#fff;color:var(--ink);border:2px solid var(--ink);
    box-shadow:2px 2px 0 var(--ink);font-size:11px;line-height:1.3;}
  .info .taste-btn:active{transform:translate(2px,2px);box-shadow:none;}
  .info .taste-btn.danger{color:#c0392b;border-color:#c0392b;box-shadow:2px 2px 0 #c0392b;}
  .info .taste-btn.danger.armed{background:#c0392b;color:#fff;}
  .hint{font-size:12px;color:var(--muted);}
  .toast{position:fixed;left:50%;top:16px;transform:translateX(-50%);z-index:30;padding:9px 14px;border:2px solid var(--ink);font-size:12px;box-shadow:3px 3px 0 var(--ink);}
  /* 数量快选：推送条数 3 / 5 / 8，点一下填进输入框。
     选择器写成 .chips .chip：要压过 .info button 的深色底（那条是给主按钮的） */
  .chips{display:flex;flex-wrap:wrap;gap:6px;margin:8px 0 2px;}
  .chips .chip{padding:5px 12px;margin:0;border:2px solid var(--ink);background:#fff;color:var(--ink);
    font-size:11px;font-family:inherit;line-height:1.3;cursor:pointer;box-shadow:2px 2px 0 var(--ink);text-decoration:none;}
  .chips .chip.on{background:var(--ink);color:#fff;}
  /* 设置模型页的推荐卡：按「能不能直连」分组，成本只给档位徽章。
     价格写死会过期，报错价对信任的伤害比不报价大。 */
  .preset-group{font-size:11px;color:var(--muted);margin:12px 0 5px;}
  .preset{border:2px solid var(--ink);background:#fff;padding:9px 10px;margin:0 0 8px;box-shadow:3px 3px 0 var(--ink);}
  .preset-head{display:flex;align-items:center;justify-content:space-between;gap:8px;font-size:13px;}
  .preset-badge{padding:1px 7px;border:2px solid var(--ink);font-size:10px;line-height:1.5;background:#fff;color:var(--ink);}
  .preset-badge.tier-free{background:var(--ink);color:#fff;}
  .preset-note{font-size:11px;color:var(--muted);line-height:1.5;margin-top:4px;}
  .preset-acts{display:flex;align-items:center;gap:8px;margin-top:8px;}
  .preset-acts a{display:inline-block;padding:5px 10px;border:2px solid var(--ink);font-size:11px;line-height:1.3;
    text-decoration:none;color:var(--ink);background:#fff;box-shadow:2px 2px 0 var(--ink);}
  .preset-acts a.preset-use{background:var(--ink);color:#fff;}
  .preset-acts a:active{transform:translate(2px,2px);box-shadow:none;}
  /* 设置模型页：和面板同一张纸 */
  .backlink{display:inline-block;margin:12px 12px 0;font-size:12px;color:var(--ink);text-decoration:none;border-bottom:2px solid var(--ink);}
  .notice{margin:12px;padding:16px;background:#fff;border:2px solid var(--ink);box-shadow:4px 4px 0 var(--ink);font-size:13px;}
  .notice h1{font-size:15px;margin:0 0 8px;}
  /* 今日塔罗：机会页顶部一块，压到约 290px，下面的机会列表仍是主角。
     牌背是服务端拼的像素 SVG；翻开后同一张卡换成奶白牌面。 */
  .tarot-box{margin:12px 12px 0;background:#fff;border:2px solid var(--ink);box-shadow:4px 4px 0 var(--ink);padding:10px 10px 8px;}
  .tarot-head{display:flex;justify-content:space-between;align-items:baseline;margin-bottom:8px;}
  .tarot-title{font-size:13px;font-weight:600;}
  .tarot-sub{font-size:10px;color:var(--muted);}
  .tarot-row{display:flex;justify-content:center;gap:10px;}
  .tc{width:66px;height:99px;padding:0;position:relative;border:2px solid var(--ink);background:#F2C94C;
    box-shadow:3px 3px 0 var(--ink);cursor:pointer;font-family:inherit;-webkit-tap-highlight-color:transparent;}
  .tc:active{transform:translate(2px,2px);box-shadow:1px 1px 0 var(--ink);}
  .tc:disabled{opacity:.75;}
  .tc-back,.tc-face{position:absolute;inset:0;display:flex;flex-direction:column;align-items:center;justify-content:center;gap:2px;}
  .tc-back svg{display:block;width:100%;height:100%;}
  .tc-face{display:none;background:#FFF3CC;color:#7A4A16;padding:4px;}
  .tc.on .tc-back{display:none;}
  .tc.on .tc-face{display:flex;}
  .tc-art{display:block;line-height:0;margin-bottom:1px;}
  .tc-art svg{display:block;width:38px;height:38px;image-rendering:pixelated;}
  .tc-art.rev{transform:rotate(180deg);}
  .tc-num{font-style:normal;font-family:Georgia,serif;font-size:11px;color:#8a6d1f;}
  .tc-name{font-size:15px;line-height:1.15;font-weight:700;}
  .tc-orient{font-style:normal;font-size:9px;color:#8a6d1f;}
  .tarot-read{display:none;border-top:1px dashed #ddd;margin-top:9px;padding-top:8px;}
  .tarot-read.on{display:block;}
  .tr-meta{display:flex;align-items:center;justify-content:space-between;gap:8px;}
  .tr-name{font-size:10px;color:var(--muted);}
  .tr-share{padding:2px 7px;background:#fff;color:var(--muted);border:2px solid var(--ink);
    font-family:inherit;font-size:10px;line-height:1.4;cursor:pointer;box-shadow:2px 2px 0 var(--ink);}
  .tr-share:active{transform:translate(2px,2px);box-shadow:none;}
  .tr-q{margin:5px 0 6px;font-size:15px;line-height:1.5;font-weight:600;}
  .tr-tags{display:flex;gap:6px;flex-wrap:wrap;}
  .tr-good,.tr-bad{font-size:11px;line-height:1.5;padding:1px 7px;border:2px solid var(--ink);background:#EAF3DE;color:#2f5d2f;}
  .tr-bad{background:#FCEBEB;color:#c0392b;}
  .tarot-note{font-size:10px;color:var(--muted);margin-top:7px;text-align:center;}
  /* 塔罗分享：底部浮层，预览图可直接长按保存；两个按钮兜底下载/系统分享 */
  .tsheet{position:fixed;inset:0;z-index:40;display:flex;align-items:flex-end;justify-content:center;}
  .tsheet[hidden]{display:none;}
  .tsheet-mask{position:absolute;inset:0;background:rgba(26,28,44,.45);}
  .tsheet-panel{position:relative;width:100%;max-width:430px;background:var(--page);border:2px solid var(--ink);border-bottom:0;
    padding:12px 14px calc(16px + env(safe-area-inset-bottom));transform:translateY(100%);transition:transform .22s ease;}
  .tsheet.on .tsheet-panel{transform:translateY(0);}
  .tsheet-bar{display:flex;align-items:center;justify-content:space-between;}
  .tsheet-title{font-size:14px;font-weight:600;}
  .tsheet-close{width:30px;height:30px;padding:0;border:2px solid var(--ink);background:#fff;color:var(--ink);
    font-family:inherit;font-size:18px;line-height:1;cursor:pointer;box-shadow:2px 2px 0 var(--ink);}
  .tsheet-close:active{transform:translate(2px,2px);box-shadow:none;}
  .tsheet-tip{font-size:11px;color:var(--muted);text-align:center;margin:7px 0 8px;}
  .tsheet-img{display:flex;justify-content:center;background:#fff;border:2px solid var(--ink);overflow:auto;}
  .tsheet-img img{display:block;width:auto;max-width:100%;max-height:52vh;height:auto;}
  .tsheet-acts{display:flex;gap:8px;margin-top:10px;}
  .tsheet-acts button{flex:1;padding:10px 0;border:2px solid var(--ink);font-family:inherit;font-size:13px;
    line-height:1.3;cursor:pointer;box-shadow:3px 3px 0 var(--ink);}
  .tsheet-acts button:active{transform:translate(2px,2px);box-shadow:1px 1px 0 var(--ink);}
  .tsheet-acts button:disabled{opacity:.5;}
  .tsheet-share{background:var(--ink);color:#fff;}
  /* 我的页集卡：22 格排成 11×2，锁着的是棕色菱形，不占整屏 */
  .book-head{display:flex;justify-content:space-between;align-items:baseline;margin-bottom:9px;}
  .book-head .form-title{margin:0;}
  .book-count{font-size:11px;color:var(--muted);}
  .book-grid{display:grid;grid-template-columns:repeat(11,1fr);gap:3px;}
  .mini{aspect-ratio:2/3;border:2px solid var(--ink);position:relative;overflow:hidden;}
  .mini.locked{background:#F2C94C;}
  .mini.locked svg{position:absolute;inset:0;margin:auto;width:18px;height:18px;}
  .mini.got{background:#fdf3d0;display:flex;align-items:center;justify-content:center;
    font-family:ui-monospace,"Cascadia Mono",Consolas,monospace;font-size:6.5px;font-weight:700;color:#8a6d1f;}
  .book-names{margin-top:9px;font-size:11px;color:var(--muted);line-height:1.65;}
  .book-note{margin-top:3px;font-size:11px;color:var(--muted);line-height:1.6;}
  ${GHCAT_CSS}
`;

export interface MobileDocumentOptions {
  title?: string;
  body: string;
  /** 追加在基础 CSS 之后。 */
  css?: string;
  /** 追加在文档末尾的脚本（shell 本身不带任何脚本）。 */
  script?: string;
  /** 顶部返回链接（附属页用）。 */
  back?: { href: string; label: string };
  /** 分享卡片元信息（个人面板用；公开落地页自己带分享图）。 */
  share?: ShareMeta;
}

/** 一页 H5：统一 viewport、样式与容器宽度。 */
export function mobileDocument(options: MobileDocumentOptions): string {
  const title = options.title ?? 'Pulse';
  const back = options.back
    ? `<a class="backlink" href="${escapeHtml(options.back.href)}">${escapeHtml(options.back.label)}</a>`
    : '';
  return `<!DOCTYPE html><html lang="zh-CN"><head><meta charset="utf-8">
    <meta name="viewport" content="width=device-width, initial-scale=1">
    <title>${escapeHtml(title)}</title>
    ${shareMetaTags(options.share)}<style>${MOBILE_CSS}${options.css ?? ''}</style></head>
    <body><div class="wrap">${back}${options.body}</div>${options.script ?? ''}</body></html>`;
}
