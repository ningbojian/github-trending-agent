import { describe, expect, it } from 'vitest';
import { TAROT_ART, TAROT_ART_PALETTE, tarotArtRects, tarotArtSvg } from '../src/tarot/art.js';
import { TAROT_BACKGROUNDS, TAROT_BG_PALETTE } from '../src/tarot/art-bg.js';
import { TAROT_CARDS } from '../src/tarot/deck.js';
import { tarotFaceHtml, tarotReadingHtml } from '../src/panel/tarot-view.js';

const card = (id: number, reversed = false) => ({
  id,
  reversed,
  question: '今天有没有一件小事，你因为等有空没做？',
  good: '先做十分钟',
  bad: '等准备好',
});

describe('塔罗像素画', () => {
  it('22 张牌都有 16×16 的图，且只用调色板里的字符', () => {
    expect(Object.keys(TAROT_ART)).toHaveLength(22);
    for (const meta of TAROT_CARDS) {
      const rows = TAROT_ART[meta.id];
      expect(rows, `牌 ${meta.id} ${meta.name}`).toBeDefined();
      expect(rows).toHaveLength(16);
      for (const row of rows!) {
        expect(row).toHaveLength(16);
        for (const ch of row) {
          expect(ch === '.' || TAROT_ART_PALETTE[ch] !== undefined, `未知字符 ${ch}`).toBe(true);
        }
      }
    }
  });

  it('每张牌的画都不一样：不是拿一张图复制 22 份', () => {
    const seen = new Set<string>();
    for (const meta of TAROT_CARDS) {
      const art = TAROT_ART[meta.id]!.join('\n');
      expect(seen.has(art), `牌 ${meta.name} 的画重复了`).toBe(false);
      seen.add(art);
    }
  });

  it('22 张牌都有 16×16 的背景，铺满整幅且互不相同', () => {
    expect(Object.keys(TAROT_BACKGROUNDS)).toHaveLength(22);
    const seen = new Set<string>();
    for (const meta of TAROT_CARDS) {
      const rows = TAROT_BACKGROUNDS[meta.id];
      expect(rows, `牌 ${meta.id} ${meta.name} 缺背景`).toBeDefined();
      expect(rows).toHaveLength(16);
      for (const row of rows!) {
        expect(row).toHaveLength(16);
        for (const ch of row) {
          expect(TAROT_BG_PALETTE[ch] !== undefined, `未知背景字符 ${ch}`).toBe(true);
        }
      }
      const key = rows!.join('\n');
      expect(seen.has(key), `牌 ${meta.name} 的背景重复了`).toBe(false);
      seen.add(key);
    }
  });

  it('rect 合并后仍保留颜色与坐标，未知 id 返回空串', () => {
    const rects = tarotArtRects(17);
    expect(rects).toContain('<rect x="0" y="5" width="6" height="1" fill="#1a1c2c"/>');
    expect(rects).not.toContain('undefined');
    expect(tarotArtRects(99)).toBe('');
    expect(tarotArtSvg(99)).toBe('');
  });

  it('背景在下、前景在上，同一张牌两层都画出来', () => {
    const rects = tarotArtRects(17);
    const bgAt = rects.indexOf(`fill="${TAROT_BG_PALETTE.c}"`);
    const fgAt = rects.indexOf('fill="#1a1c2c"');
    expect(bgAt).toBeGreaterThanOrEqual(0);
    expect(fgAt).toBeGreaterThan(bgAt);
    const svg = tarotArtSvg(17);
    expect(svg).toContain(`fill="${TAROT_BG_PALETTE.c}"`);
    expect(svg).toContain('fill="#F2C94C"');
  });

  it('翻开的牌面带上画；逆位时外层加旋转标记', () => {
    const upright = tarotFaceHtml(card(17));
    expect(upright).toContain('<span class="tc-art">');
    expect(upright).toContain('class="tarot-art"');
    expect(upright).toContain('星星');

    const reversed = tarotFaceHtml(card(17, true));
    expect(reversed).toContain('<span class="tc-art rev">');
    expect(reversed).toContain('逆位');
  });

  it('阅读块把画交给分享脚本，逆位也带上', () => {
    const html = tarotReadingHtml(0, card(18, true), true);
    expect(html).toContain('data-art="&lt;rect');
    expect(html).toContain('data-reversed="1"');
  });
});
