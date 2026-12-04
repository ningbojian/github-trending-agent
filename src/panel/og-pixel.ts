import sharp from 'sharp';

/**
 * 卡片配图：把仓库「主人头像」像素化。
 *
 * 曾经用过 GitHub 的 OG 卡片（opengraph.githubassets.com）：那张图是为 1200×630
 * 分享卡设计的——大色块背景 + 一行小字仓库名。降到 16×16 之后，字变成噪点、
 * 背景色变成一整块红/紫，用户看到的就是「红色方块」或「仓库名的糊截图」。
 * 头像不一样：它是主人真实上传的 logo，缩到像素尺度仍然保留形状与主色。
 *
 * 两步都用 nearest：先降采样取色、再放大保持硬边。默认平滑插值得到的是模糊
 * 缩略图，不是像素画。
 *
 * 端点头像也拿不到时，用仓库名哈希生成 identicon（GitHub 同款镜像格）——
 * 它永远画得出来，且同一仓库每次都一样，比「裂图」诚实。
 */

/**
 * 头像降采样后的格子数。
 *
 * 20 格太粗：细节型 logo（openai 的六瓣结）缩到 20×20 会糊成一团黑块，
 * 60px 卡片里认不出是什么。24 格多留 44% 的信息，形状能看懂，
 * 而 120 / 24 = 5，每格正好 5 个物理像素，块仍然硬朗。
 */
const PIXEL_SIZE = 24;
/**
 * 输出边长，必须是 PIXEL_SIZE 的整数倍（120 = 24 × 5）。
 *
 * 卡片里图片显示 60×60，手机上 devicePixelRatio 通常是 2 → 正好 1:1 落在 120
 * 物理像素上，块不会被浏览器的缩放插值糊掉。早先取 128，20→128 是 6.4 倍，
 * 块宽 6/7 px 交替，斜线会出现「台阶不齐」。
 */
const OUTPUT_SIZE = 120;

/** 1×1 透明 PNG——极端降级（sharp 也不可用时），让 img 显示空框但不破版。 */
export const FALLBACK_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8DwHwAFAAH/q842iQAAAABJRU5ErkJggg==',
  'base64',
);

/**
 * 任意位图 → 20×20 取色 → 120×120 最近邻放大。
 *
 * ⚠️ 两次 resize **必须分开落地**：写在一条链上时 libvips 会把首尾两次缩放
 * 合并成一次（中间那个 20×20 被优化掉），输出直接是原图的平滑缩略图——
 * 颜色数从 32 涨到 226，看着就是「模糊小图标」而不是像素画。
 * 这个坑在 mock 掉 sharp 的单测里完全看不出来，只能拿真图数颜色。
 */
export async function pixelate(input: Buffer): Promise<Buffer> {
  const small = await sharp(input)
    .resize(PIXEL_SIZE, PIXEL_SIZE, { kernel: 'nearest', fit: 'cover' })
    .png()
    .toBuffer();
  return sharp(small)
    .resize(OUTPUT_SIZE, OUTPUT_SIZE, { kernel: 'nearest' })
    .png()
    .toBuffer();
}

/** FNV-1a：稳定、无依赖，同一仓库名永远得到同一张图。 */
function hash32(text: string): number {
  let hash = 2166136261;
  for (let i = 0; i < text.length; i += 1) {
    hash ^= text.charCodeAt(i);
    hash = Math.imul(hash, 16777619);
  }
  return hash >>> 0;
}

/**
 * GitHub 风格 identicon：5 列图案左右镜像成 9 列，每格 2×2 像素。
 * 颜色由哈希派生，同一仓库固定不变。
 *
 * 画布是**正方形**（9 列宽 = 9 列高），5 行图案上下留白——
 * 早先按 9×5 出图，再 resize 成方形时被纵向拉长 1.8 倍，看着像被压扁的条形码。
 */
export function identiconSvg(seed: string): string {
  const hash = hash32(seed.toLowerCase());
  const hue = hash % 360;
  const bg = `hsl(${(hue + 180) % 360} 32% 92%)`;
  const fg = `hsl(${hue} 58% 46%)`;
  const cell = 2;
  const cols = 5;
  const rows = 5;
  const width = (cols * 2 - 1) * cell;
  const height = width;
  const offsetY = (height - rows * cell) / 2;
  const rects: string[] = [];
  for (let y = 0; y < rows; y += 1) {
    for (let x = 0; x < cols; x += 1) {
      // 每格 2 bit（4 种填充概率），镜像列复用同一 bit
      const bit = (hash >>> ((y * cols + x) % 28)) & 3;
      if (bit === 0) continue;
      const left = x * cell;
      const top = offsetY + y * cell;
      const mirrored = width - cell - left;
      rects.push(`<rect x="${left}" y="${top}" width="${cell}" height="${cell}" fill="${fg}"/>`);
      if (mirrored !== left) {
        rects.push(`<rect x="${mirrored}" y="${top}" width="${cell}" height="${cell}" fill="${fg}"/>`);
      }
    }
  }
  return `<svg xmlns="http://www.w3.org/2000/svg" width="${width}" height="${height}" viewBox="0 0 ${width} ${height}" shape-rendering="crispEdges"><rect width="100%" height="100%" fill="${bg}"/>${rects.join('')}</svg>`;
}

/** identicon 位图版（与头像同尺寸，卡片里两路配图长得一致）。 */
export async function identiconPng(seed: string): Promise<Buffer> {
  return sharp(Buffer.from(identiconSvg(seed)))
    .resize(OUTPUT_SIZE, OUTPUT_SIZE, { kernel: 'nearest' })
    .png()
    .toBuffer();
}
