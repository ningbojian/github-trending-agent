import sharp from 'sharp';

/**
 * OG 图像素化：把 GitHub OG 图降到 16x16 再最近邻放大到 128x128。
 *
 * 为什么两步都用 nearest：先降采样取色、再放大保持硬边——
 * 若用默认平滑插值，得到的是模糊缩略图，不是像素画。
 *
 * 端点合并在 api/panel.ts（Hobby 12 函数上限），这里是纯逻辑，便于测试。
 */

const PIXEL_SIZE = 16;
const OUTPUT_SIZE = 128;

/** 1x1 透明 PNG——上游失败时的降级，让 img 显示空框但不破版。 */
export const FALLBACK_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==',
  'base64',
);

/** 拉图 + 像素化。调用方负责 repo 校验与 fetch 超时。 */
export async function pixelateOgImage(input: Buffer): Promise<Buffer> {
  return sharp(input)
    .resize(PIXEL_SIZE, PIXEL_SIZE, { kernel: 'nearest', fit: 'cover' })
    .resize(OUTPUT_SIZE, OUTPUT_SIZE, { kernel: 'nearest' })
    .png()
    .toBuffer();
}
