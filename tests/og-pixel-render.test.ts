import { describe, expect, it } from 'vitest';
import sharp from 'sharp';
import { identiconPng, pixelate } from '../src/panel/og-pixel.js';

/**
 * 真 sharp 的渲染行为测试——**不 mock**。
 *
 * 为什么需要这一份：`og-pixel.test.ts` 把 sharp 整个替身掉了，只能验证
 * 「resize 被调用了几次、参数是什么」，验证不了**输出长什么样**。
 * 而 pixelete 曾经踩过：两次 resize 写在一条链上，libvips 把中间那步合并掉，
 * 输出变成平滑缩略图，mock 测试全绿但线上配图一直是模糊的。
 */

/** 造一张左红右蓝的渐变图：像素化后颜色应该被压到几十种，且成 6×6 块。 */
async function gradientPng(): Promise<Buffer> {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="200" height="200">
    <defs><linearGradient id="g" x1="0" y1="0" x2="1" y2="1">
      <stop offset="0" stop-color="#ff2d2d"/><stop offset="0.5" stop-color="#2dff67"/>
      <stop offset="1" stop-color="#2d5bff"/>
    </linearGradient></defs>
    <rect width="200" height="200" fill="url(#g)"/>
  </svg>`;
  return sharp(Buffer.from(svg)).png().toBuffer();
}

async function colorsOf(png: Buffer): Promise<{ size: number; width: number; height: number }> {
  const { data, info } = await sharp(png).raw().toBuffer({ resolveWithObject: true });
  const set = new Set<string>();
  for (let i = 0; i < data.length; i += info.channels) {
    set.add(`${data[i]},${data[i + 1]},${data[i + 2]}`);
  }
  return { size: set.size, width: info.width, height: info.height };
}

describe('配图渲染（真 sharp）', () => {
  it('输出 120×120，且真的是像素块不是平滑缩略图', async () => {
    const out = await pixelate(await gradientPng());
    const { size, width, height } = await colorsOf(out);
    expect(width).toBe(120);
    expect(height).toBe(120);
    // 24×24 网格最多 576 种颜色；平滑缩略图会有上千种渐变过渡色
    expect(size).toBeLessThanOrEqual(576);
    expect(size).toBeGreaterThan(1);
  });

  it('块宽是整数倍：同一行相邻 5 个像素同色', async () => {
    const out = await pixelate(await gradientPng());
    const { data, info } = await sharp(out).raw().toBuffer({ resolveWithObject: true });
    const px = (x: number, y: number): string => {
      const o = (y * info.width + x) * info.channels;
      return `${data[o]},${data[o + 1]},${data[o + 2]}`;
    };
    // 120 / 24 = 5：第 0 行的 x=0..4 属于同一格
    const first = px(0, 0);
    for (let x = 1; x < 5; x += 1) expect(px(x, 0)).toBe(first);
    // 垂直方向同理
    for (let y = 1; y < 5; y += 1) expect(px(0, y)).toBe(first);
  });

  it('identicon 是正方形，不会被拉伸变形', async () => {
    const out = await identiconPng('acme/agent-kit');
    const { width, height, size } = await colorsOf(out);
    expect(width).toBe(120);
    expect(height).toBe(120);
    expect(size).toBeLessThanOrEqual(400);
  });
});
