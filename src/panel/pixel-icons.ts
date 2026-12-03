/**
 * 像素图标：8x8 矩阵 SVG，H5 面板 / 入口页共用。
 *
 * 为什么不用 emoji：emoji 是圆润矢量，混在硬边框像素风里会破功。
 * 矩阵定义在这里，改一处两页同步。
 */

const PAL: Record<string, Record<string, string>> = {
  gem: { D: '#1e3a8a', A: '#60a5fa', B: '#bfdbfe' },
  fire: { D: '#b45309', A: '#f97316', B: '#fde047' },
  bookmark: { D: '#92400e', A: '#fbbf24', B: '#fef3c7' },
  person: { D: '#1a1c2c', A: '#fcd9b6', B: '#2563eb' },
  wecom: { D: '#1a1c2c', A: '#60a5fa', B: '#bfdbfe' },
  email: { D: '#1a1c2c', A: '#a5b4fc', B: '#e0e7ff' },
};

const ICONS: Record<string, string[]> = {
  gem: ['..DDDD..', '.DABBBAD', 'DABBBBBAD', 'DABBBBBAD', '.DABBABD', '..DABAD.', '...DD...', '........'],
  fire: ['...D....', '..DADD..', '.DABADD.', '.DABBAD.', 'DABBBBAD', 'DABBBAD.', '.DABAD..', '..DD....'],
  bookmark: ['.DDDDDD.', '.DBBBBD.', '.DBAABD.', '.DBAABD.', '.DBBBBD.', '.DAAABD.', '..DDDD..', '...DD...'],
  // 眼睛(y=2)和嘴(y=4)用 D 深墨色——之前和衣服同为 B 蓝，五官糊成一片显阴沉
  person: ['..DDDD..', '.DAAAAD.', '.DADADD.', '.DAAAAD.', '.DADDAD.', 'DBBBBBBD', 'DBBBBBBD', '.DD..DD.'],
  wecom: ['..DDDD..', '.DABBBAD', 'DABBBBBAD', 'DABBBBBAD', '.DABBABD', '..DABAD.', '...DD...', '........'],
  email: ['DDDDDDDD', 'DBBBBBBD', 'DABBBBAD', 'DABBABAD', 'DABBBBAD', 'DBBBBBBD', 'DDDDDDDD', '........'],
};

export function pixelIcon(name: string, size = 22): string {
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
  return `<svg viewBox="0 0 8 8" width="${size}" height="${size}" shape-rendering="crispEdges" xmlns="http://www.w3.org/2000/svg">${rects}</svg>`;
}
