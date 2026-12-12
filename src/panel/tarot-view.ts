import qrcode from 'qrcode-generator';
import { escapeHtml } from '../http/html.js';
import { tx, type UiLang } from './lang.js';
import { tarotArtRects, tarotArtSvg } from '../tarot/art.js';
import { TAROT_BY_ID, type TarotCard } from '../tarot/deck.js';
import { TAROT_EN } from '../tarot/deck-en.js';
import type { DrawnCard, TarotCollection, TarotDay } from '../tarot/draw.js';
import { TAROT_SLOTS } from '../tarot/draw.js';

/**
 * 机会页顶部的塔罗块、我的页的集卡格，以及翻牌后的阅读块。
 *
 * 三张牌各自对应一个隐藏视角（自己 / 别人 / 今天的世界），页面上不写视角名。
 * 牌背是 24×36 四向对称像素纹样：暖黄底、棕线、奶白提亮，
 * 与 H5 的纸感像素同一族。这里在服务端拼成 SVG，以 <symbol> 只输出一次。
 */

/** 牌背像素图：24×36，四向对称（与 docs/research/tarot-preview/cardback.js 一致）。 */
function buildBackRects(): string {
  const W = 24;
  const H = 36;
  const C = {
    bg: '#F2C94C',
    lattice: '#E8B83A',
    line: '#D8A536',
    brown: '#7A4A16',
    deep: '#5A350F',
    amber: '#B3742A',
    cream: '#FFF3CC',
  };
  const grid: string[][] = Array.from({ length: H }, () => Array<string>(W).fill(C.bg));
  const put = (x: number, y: number, c: string): void => {
    if (x >= 0 && x < W && y >= 0 && y < H) grid[y][x] = c;
  };
  const mirror = (x: number, y: number, c: string): void => {
    put(x, y, c);
    put(W - 1 - x, y, c);
    put(x, H - 1 - y, c);
    put(W - 1 - x, H - 1 - y, c);
  };

  // 斜向菱格编织底纹
  for (let y = 0; y < H; y += 1) {
    for (let x = 0; x < W; x += 1) {
      if ((x + y) % 4 === 0 || (x - y + 48) % 4 === 0) put(x, y, C.lattice);
    }
  }
  // 外框 + 四角奶白方块
  for (let x = 2; x <= 21; x += 1) {
    put(x, 2, C.brown);
    put(x, 33, C.brown);
  }
  for (let y = 2; y <= 33; y += 1) {
    put(2, y, C.brown);
    put(21, y, C.brown);
  }
  mirror(2, 2, C.cream);
  // 内衬线
  for (let x = 4; x <= 19; x += 1) {
    put(x, 4, C.line);
    put(x, 31, C.line);
  }
  for (let y = 4; y <= 31; y += 1) {
    put(4, y, C.line);
    put(19, y, C.line);
  }
  // 边框珠宝
  const studs: Array<[number, string]> = [
    [6, C.deep],
    [10, C.cream],
    [14, C.deep],
    [18, C.cream],
  ];
  for (const [x, c] of studs) {
    put(x, 3, c);
    put(x, 32, c);
  }
  // 四角小花
  mirror(5, 7, C.deep);
  mirror(4, 8, C.brown);
  mirror(5, 8, C.cream);
  mirror(6, 8, C.brown);
  mirror(5, 9, C.deep);
  // 上下小四芒星
  mirror(11, 6, C.deep);
  mirror(10, 7, C.brown);
  mirror(11, 7, C.cream);
  mirror(13, 7, C.brown);
  mirror(11, 8, C.deep);
  // 中央菱形环
  for (let y = 0; y < H; y += 1) {
    for (let x = 0; x < W; x += 1) {
      if (Math.abs(x - 11.5) + Math.abs(y - 17.5) === 8) put(x, y, C.brown);
    }
  }
  // 八芒星
  for (let y = 14; y <= 21; y += 1) {
    put(11, y, C.deep);
    put(12, y, C.deep);
  }
  for (let x = 8; x <= 15; x += 1) {
    put(x, 17, C.deep);
    put(x, 18, C.deep);
  }
  for (let i = 1; i <= 2; i += 1) mirror(11 - i, 17 - i, C.amber);
  put(11, 13, C.cream);
  put(12, 13, C.cream);
  put(11, 22, C.cream);
  put(12, 22, C.cream);
  put(7, 17, C.cream);
  put(7, 18, C.cream);
  put(16, 17, C.cream);
  put(16, 18, C.cream);
  put(11, 17, C.cream);
  put(12, 17, C.cream);
  put(11, 18, C.cream);
  put(12, 18, C.cream);
  // 环上的奶白宝石
  mirror(9, 12, C.cream);

  // 同色横向合并成一条 rect：864 个方块压到 ~200 个节点，三张牌同用一份 symbol。
  let rects = '';
  for (let y = 0; y < H; y += 1) {
    let x = 0;
    while (x < W) {
      const color = grid[y][x];
      let run = 1;
      while (x + run < W && grid[y][x + run] === color) run += 1;
      rects += `<rect x="${x}" y="${y}" width="${run}" height="1" fill="${color}"/>`;
      x += run;
    }
  }
  return rects;
}

const TAROT_BACK_SYMBOL = `<svg width="0" height="0" style="position:absolute" aria-hidden="true"><symbol id="tarot-back-sym" viewBox="0 0 24 36" preserveAspectRatio="none">${buildBackRects()}</symbol></svg>`;

const LOCK_SHAPE = [
  '...D...',
  '..DDD..',
  '.DDCDD.',
  'DDCCCDD',
  '.DDCDD.',
  '..DDD..',
  '...D...',
];
const LOCK_SVG = (() => {
  let rects = '';
  LOCK_SHAPE.forEach((row, y) => {
    [...row].forEach((c, x) => {
      if (c !== '.') {
        rects += `<rect x="${x}" y="${y}" width="1" height="1" fill="${c === 'C' ? '#FFF3CC' : '#7A4A16'}"/>`;
      }
    });
  });
  return `<svg viewBox="0 0 7 7" shape-rendering="crispEdges" aria-hidden="true">${rects}</svg>`;
})();

export interface TarotQr {
  size: number;
  /** 紧凑 path，单位模块；画到分享卡时整组缩放。 */
  path: string;
  url: string;
}

const qrCache = new Map<string, TarotQr | null>();

/** 分享图二维码：指向公开入口，带 from=tarot 便于区分来源。 */
export function tarotJoinQr(baseUrl: string): TarotQr | null {
  const base = (baseUrl ?? '').replace(/\/+$/, '');
  if (base === '') return null;
  if (qrCache.has(base)) return qrCache.get(base) ?? null;
  const url = `${base}/api/join?from=tarot`;
  let result: TarotQr | null = null;
  try {
    const qr = qrcode(0, 'M');
    qr.addData(url);
    qr.make();
    const count = qr.getModuleCount();
    let path = '';
    for (let row = 0; row < count; row += 1) {
      for (let col = 0; col < count; col += 1) {
        if (qr.isDark(row, col)) path += `M${col} ${row}h1v1h-1z`;
      }
    }
    result = { size: count, path, url };
  } catch (err) {
    console.warn('[tarot] qr failed:', err instanceof Error ? err.message : err);
  }
  qrCache.set(base, result);
  return result;
}

function orientation(card: DrawnCard, lang: UiLang): string {
  return card.reversed
    ? tx(lang, '逆位', 'Reversed')
    : tx(lang, '正位', 'Upright');
}

/**
 * 英文牌面：牌名直接取英文牌库；问题/宜忌由中文已抽中的词槽值对齐到
 * 同一序号的英文词槽值——同一张牌、两种语言说的是同一件事。
 */
function englishReading(
  card: DrawnCard,
  meta: TarotCard,
): { name: string; question: string; good: string; bad: string } | null {
  const en = TAROT_EN[card.id];
  if (en === undefined) return null;
  const zhReading = card.reversed ? meta.reversed : meta.upright;
  const enReading = card.reversed ? en.reversed : en.upright;
  let question = enReading.question;
  enReading.slots.forEach((slot, index) => {
    const zhSlot = zhReading.slots[index];
    if (zhSlot === undefined) return;
    const chosen = zhSlot.values.find((value) => card.question.includes(value));
    const pick = chosen === undefined ? 0 : Math.max(0, zhSlot.values.indexOf(chosen));
    const value = slot.values[pick] ?? slot.values[0] ?? '';
    question = question.split(`{${slot.key}}`).join(value);
  });
  return { name: en.name, question, good: enReading.good, bad: enReading.bad };
}

/** 牌面（翻开后显示在卡上）：罗马数字在顶、像素画居中、牌名与正/逆位在底。 */
export function tarotFaceHtml(card: DrawnCard, lang: UiLang = 'zh'): string {
  const meta = TAROT_BY_ID.get(card.id);
  if (meta === undefined) return '';
  const name = lang === 'en' ? englishReading(card, meta)?.name ?? meta.name : meta.name;
  return `<i class="tc-num">${escapeHtml(
    meta.numeral,
  )}</i><span class="tc-art${card.reversed ? ' rev' : ''}">${tarotArtSvg(card.id)}</span><b class="tc-name">${escapeHtml(
    name,
  )}</b><em class="tc-orient">${orientation(card, lang)}</em>`;
}

/** 阅读块：牌名 · 正逆位、问题、宜/忌、存分享图。 */
export function tarotReadingHtml(
  slot: number,
  card: DrawnCard,
  active: boolean,
  lang: UiLang = 'zh',
): string {
  const meta = TAROT_BY_ID.get(card.id);
  if (meta === undefined) return '';
  const en = lang === 'en' ? englishReading(card, meta) : null;
  const name = en?.name ?? meta.name;
  const question = en?.question ?? card.question;
  const good = en?.good ?? card.good;
  const bad = en?.bad ?? card.bad;
  const orient = orientation(card, lang);
  return `<div class="tarot-read${active ? ' on' : ''}" data-slot="${slot}" data-numeral="${escapeHtml(
    meta.numeral,
  )}" data-name="${escapeHtml(name)}" data-orient="${orient}" data-question="${escapeHtml(
    question,
  )}" data-good="${escapeHtml(good)}" data-bad="${escapeHtml(
    bad,
  )}" data-art="${escapeHtml(tarotArtRects(card.id))}" data-reversed="${card.reversed ? '1' : '0'}">
    <div class="tr-meta"><span class="tr-name">${escapeHtml(name)} · ${orient}</span><button type="button" class="tr-share" data-tarot-share>${tx(
      lang,
      '分享这张',
      'Share this',
    )}</button></div>
    <p class="tr-q">${escapeHtml(question)}</p>
    <div class="tr-tags"><span class="tr-good">${tx(lang, '宜', 'Do')} · ${escapeHtml(
      good,
    )}</span><span class="tr-bad">${tx(lang, '忌', 'Avoid')} · ${escapeHtml(bad)}</span></div>
  </div>`;
}

function tarotNote(
  flippedCount: number,
  totalCollected: number | null,
  lang: UiLang = 'zh',
): string {
  if (flippedCount < TAROT_SLOTS) {
    return tx(
      lang,
      `翻开就收进「我的」 · 今天还有 ${TAROT_SLOTS - flippedCount} 张`,
      `Flipped cards go to Me · ${TAROT_SLOTS - flippedCount} left today`,
    );
  }
  if (totalCollected !== null && totalCollected >= 22) {
    return tx(lang, '今天三张都翻开了 · 22 张已集齐', 'All three flipped today · 22 collected');
  }
  return totalCollected === null
    ? tx(lang, '今天三张都翻开了 · 明天再来', 'All three flipped today · come back tomorrow')
    : tx(
        lang,
        `今天三张都翻开了 · 已解锁 ${totalCollected} / 22`,
        `All three flipped today · ${totalCollected} / 22 collected`,
      );
}

export interface TarotBlockOptions {
  day: TarotDay;
  qr: TarotQr | null;
  /** 已解锁张数（用于全翻完时的尾注）；读不到就传 null。 */
  collected?: number | null;
  lang?: UiLang;
}

/** 机会页顶部的塔罗块（约 290px 高）。 */
export function tarotBlock(options: TarotBlockOptions): string {
  const { day, qr } = options;
  const lang = options.lang ?? 'zh';
  const flipped = day.flipped;
  const lastFlipped = flipped.length > 0 ? flipped[flipped.length - 1] : -1;
  const cards = day.cards
    .map((card, slot) => {
      const isFlipped = flipped.includes(slot);
      return `<button type="button" class="tc${isFlipped ? ' on' : ''}" data-tarot-slot="${slot}" aria-label="${tx(
        lang,
        `翻开第 ${slot + 1} 张`,
        `Flip card ${slot + 1}`,
      )}">
      <span class="tc-back"><svg viewBox="0 0 24 36" preserveAspectRatio="none" shape-rendering="crispEdges" aria-hidden="true"><use href="#tarot-back-sym"/></svg></span>
      <span class="tc-face">${isFlipped ? tarotFaceHtml(card, lang) : ''}</span>
    </button>`;
    })
    .join('');
  const reads = day.cards
    .map((card, slot) =>
      flipped.includes(slot) ? tarotReadingHtml(slot, card, slot === lastFlipped, lang) : '',
    )
    .join('');
  const qrAttrs =
    qr === null
      ? ''
      : ` data-qr-size="${qr.size}" data-qr-path="${qr.path}" data-qr-url="${escapeHtml(qr.url)}"`;
  return `${TAROT_BACK_SYMBOL}
  <section class="tarot-box" id="tarot">
    <div class="tarot-head"><span class="tarot-title">${tx(
      lang,
      '今日塔罗',
      'Daily Tarot',
    )}</span><span class="tarot-sub">${tx(lang, '三张，点开看看', 'Three cards — tap to flip')}</span></div>
    <div class="tarot-row">${cards}</div>
    <div class="tarot-reads">${reads}</div>
    <div class="tarot-note" id="tarot-note">${escapeHtml(
      tarotNote(flipped.length, options.collected ?? null, lang),
    )}</div>
    <div id="tarot-share-data" hidden${qrAttrs}></div>
    <div class="tsheet" id="tarot-sheet" hidden>
      <div class="tsheet-mask" data-sheet-close></div>
      <div class="tsheet-panel" role="dialog" aria-modal="true" aria-label="${tx(
        lang,
        '分享这张塔罗牌',
        'Share this tarot card',
      )}">
        <div class="tsheet-bar"><span class="tsheet-title">${tx(
          lang,
          '这张牌，发出去',
          'Send this card',
        )}</span><button type="button" class="tsheet-close" data-sheet-close aria-label="${tx(
          lang,
          '关闭',
          'Close',
        )}">×</button></div>
        <div class="tsheet-tip" id="tarot-sheet-tip">${tx(
          lang,
          '正在生成分享图…',
          'Generating image…',
        )}</div>
        <div class="tsheet-img"><img id="tarot-share-img" alt="${tx(
          lang,
          '今日塔罗分享图',
          'Daily tarot share image',
        )}"></div>
        <div class="tsheet-acts">
          <button type="button" class="tsheet-share" id="tarot-share" disabled>${tx(
            lang,
            '直接分享',
            'Share',
          )}</button>
        </div>
      </div>
    </div>
  </section>`;
}

/** 我的页：22 张集卡格（11 × 2），锁着的是棕色菱形。 */
export function tarotCollectionBlock(
  collection: TarotCollection,
  lang: UiLang = 'zh',
): string {
  const got = new Set(collection.ids);
  const cells = Array.from({ length: 22 }, (_, id) => {
    const meta = TAROT_BY_ID.get(id);
    const numeral = meta?.numeral ?? String(id);
    const name = lang === 'en' ? TAROT_EN[id]?.name ?? meta?.name ?? '' : meta?.name ?? '';
    return got.has(id)
      ? `<div class="mini got" title="${escapeHtml(name)}">${escapeHtml(numeral)}</div>`
      : `<div class="mini locked" title="${tx(lang, '还没抽到', 'Not collected yet')}">${LOCK_SVG}</div>`;
  }).join('');
  const names = collection.ids
    .map((id) =>
      lang === 'en' ? TAROT_EN[id]?.name ?? '' : TAROT_BY_ID.get(id)?.name ?? '',
    )
    .filter((name) => name !== '')
    .join(tx(lang, '、', ', '));
  return `<div class="info" id="tarot-book">
    <div class="book-head">
      <span class="form-title">${tx(lang, '我的塔罗', 'My tarot')}</span>
      <span class="book-count">${tx(
        lang,
        `已解锁 ${collection.ids.length} / 22`,
        `${collection.ids.length} / 22 collected`,
      )}</span>
    </div>
    <div class="book-grid">${cells}</div>
    <button type="button" class="taste-btn book-fold" data-fold="book-detail" data-open="${tx(
      lang,
      '看看已收集的牌',
      'See collected cards',
    )}" data-close="${tx(lang, '收起', 'Close')}">${tx(
      lang,
      '看看已收集的牌',
      'See collected cards',
    )}</button>
    <div class="fold" id="book-detail">
      <div class="book-names">${
        names === ''
          ? tx(
              lang,
              '还没抽过——去机会页翻开今天的三张。',
              'Nothing yet — flip today’s three on the For you tab.',
            )
          : `${tx(lang, '已收集：', 'Collected: ')}${escapeHtml(names)}`
      }</div>
      <div class="book-note">${tx(
        lang,
        '每天抽 3 张，翻开就收进这里；重复的牌只记一次。',
        'Three cards a day; flipped cards land here, duplicates count once.',
      )}</div>
    </div>
  </div>`;
}

export { tarotScript } from './tarot-script.js';
