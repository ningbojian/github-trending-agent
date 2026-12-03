import { describe, expect, it } from 'vitest';
import { pixelIcon } from '../src/panel/pixel-icons.js';

describe('pixelIcon — 点阵图标', () => {
  it('person 鸭舌帽右伸一格，viewBox 按实际宽度 9 生成，帽檐不被裁', () => {
    const svg = pixelIcon('person', 48);
    expect(svg).toContain('viewBox="0 0 9 8"');
    // 帽檐最右格是红色 H
    expect(svg).toContain('<rect x="8" y="1" width="1" height="1" fill="#dc2626"/>');
  });

  it('按宽高比缩放，9x8 的图标不会被压扁', () => {
    const svg = pixelIcon('person', 48);
    expect(svg).toContain('width="48" height="43"');
  });

  it('眼睛和嘴是深墨色，和蓝衣服区分', () => {
    const svg = pixelIcon('person', 48);
    expect(svg).toContain('<rect x="3" y="3" width="1" height="1" fill="#1a1c2c"/>');
    expect(svg).toContain('<rect x="3" y="5" width="1" height="1" fill="#1a1c2c"/>');
  });

  it('8 格宽的图标仍是正方形 viewBox', () => {
    expect(pixelIcon('bookmark', 22)).toContain('viewBox="0 0 8 8"');
  });

  it('星露谷金币/农夫是点阵 SVG，不是矢量圆/emoji', () => {
    const coin = pixelIcon('coin', 18);
    const farmer = pixelIcon('farmer', 28);
    expect(coin).toContain('shape-rendering="crispEdges"');
    expect(coin).toContain('viewBox="0 0 12 12"');
    expect(coin).not.toContain('border-radius'); // 不是 CSS 圆
    expect(coin).toContain('fill="#fbbf24"'); // 金黄
    expect(farmer).toContain('viewBox="0 0 12 14"');
    expect(farmer).toContain('fill="#2563eb"'); // 蓝衣
    expect(farmer).toContain('fill="#166534"'); // 绿裤
  });
});
