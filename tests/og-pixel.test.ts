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

import {
  FALLBACK_PNG,
  identiconPng,
  identiconSvg,
  pixelate,
} from '../src/panel/og-pixel.js';

describe('头像像素化（纯逻辑）', () => {
  it('降采样到 24x24 再放大到 120x120，两步都是 nearest', async () => {
    hoisted.resizeCalls = [];
    hoisted.fail = false;
    const out = await pixelate(Buffer.from('image'));
    expect(out.toString()).toBe('PIXELATED-PNG');
    expect(hoisted.resizeCalls).toHaveLength(2);
    expect(hoisted.resizeCalls[0]).toEqual([24, 24, { kernel: 'nearest', fit: 'cover' }]);
    expect(hoisted.resizeCalls[1]).toEqual([120, 120, { kernel: 'nearest' }]);
  });

  it('头像拿不到时画 identicon：同一仓库永远同一张，且左右镜像', () => {
    const a = identiconSvg('vercel/next.js');
    const b = identiconSvg('vercel/next.js');
    const c = identiconSvg('facebook/react');
    expect(a).toBe(b); // 稳定
    expect(a).not.toBe(c); // 不同仓库不同图
    expect(a).toContain('shape-rendering="crispEdges"');
    // 镜像：每个 x 都能找到关于中线对称的另一个 x（宽 18，格 2）
    const xs = new Set(
      [...a.matchAll(/<rect x="(\d+)"/g)].map((m) => Number(m[1])),
    );
    expect(xs.size).toBeGreaterThan(0);
    for (const x of xs) expect(xs.has(18 - 2 - x)).toBe(true);
  });

  it('identicon 能出位图（卡片里两路配图同尺寸）', async () => {
    hoisted.resizeCalls = [];
    hoisted.fail = false;
    const out = await identiconPng('o/r');
    expect(out.toString()).toBe('PIXELATED-PNG');
    expect(hoisted.resizeCalls[0]).toEqual([120, 120, { kernel: 'nearest' }]);
  });

  it('失败降级用 1x1 PNG', () => {
    expect(FALLBACK_PNG.subarray(1, 4).toString()).toBe('PNG');
    expect(FALLBACK_PNG.length).toBeLessThan(100);
  });
});
