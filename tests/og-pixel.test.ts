import { describe, expect, it, vi } from 'vitest';

const hoisted = vi.hoisted(() => ({
  resizeCalls: [] as unknown[],
  fail: false,
}));

vi.mock('sharp', () => {
  const chain = {
    resize(...args: unknown[]) {
      hoisted.resizeCalls.push(args);
      return chain;
    },
    png() {
      return chain;
    },
    async toBuffer() {
      if (hoisted.fail) throw new Error('sharp down');
      return Buffer.from('PIXELATED-PNG');
    },
  };
  return { default: vi.fn(() => chain) };
});

import { FALLBACK_PNG, pixelateOgImage } from '../src/panel/og-pixel.js';

describe('OG 图像素化（纯逻辑）', () => {
  it('降采样到 16x16 再放大到 128x128，两步都是 nearest', async () => {
    hoisted.resizeCalls = [];
    hoisted.fail = false;
    const out = await pixelateOgImage(Buffer.from('image'));
    expect(out.toString()).toBe('PIXELATED-PNG');
    expect(hoisted.resizeCalls).toHaveLength(2);
    expect(hoisted.resizeCalls[0]).toEqual([16, 16, { kernel: 'nearest', fit: 'cover' }]);
    expect(hoisted.resizeCalls[1]).toEqual([128, 128, { kernel: 'nearest' }]);
  });

  it('失败降级用 1x1 PNG', () => {
    expect(FALLBACK_PNG.subarray(1, 4).toString()).toBe('PNG');
    expect(FALLBACK_PNG.length).toBeLessThan(100);
  });
});
