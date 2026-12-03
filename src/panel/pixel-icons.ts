/**
 * 像素图标：点阵矩阵 SVG，H5 面板 / 入口页共用。
 *
 * 为什么不用 emoji：emoji 是圆润矢量，混在硬边框像素风里会破功。
 * 矩阵定义在这里，改一处两页同步。
 * viewBox 按矩阵实际最大宽度生成——person 的鸭舌帽檐右伸一格（9 宽），
 * 写死 8 会把帽檐裁掉。
 */

const PAL: Record<string, Record<string, string>> = {
  gem: { D: '#1e3a8a', A: '#60a5fa', B: '#bfdbfe' },
  fire: { D: '#b45309', A: '#f97316', B: '#fde047' },
  bookmark: { D: '#92400e', A: '#fbbf24', B: '#fef3c7' },
  person: { D: '#1a1c2c', A: '#fcd9b6', B: '#2563eb', H: '#dc2626' },
  wecom: { D: '#1a1c2c', A: '#60a5fa', B: '#bfdbfe' },
  email: { D: '#1a1c2c', A: '#a5b4fc', B: '#e0e7ff' },
};

const ICONS: Record<string, string[]> = {
  gem: ['..DDDD..', '.DABBBAD', 'DABBBBBAD', 'DABBBBBAD', '.DABBABD', '..DABAD.', '...DD...', '........'],
  fire: ['...D....', '..DADD..', '.DABADD.', '.DABBAD.', 'DABBBBAD', 'DABBBAD.', '.DABAD..', '..DD....'],
  bookmark: ['.DDDDDD.', '.DBBBBD.', '.DBAABD.', '.DBAABD.', '.DBBBBD.', '.DAAABD.', '..DDDD..', '...DD...'],
  // 鸭舌帽：帽顶(y=0) + 右伸的帽檐(y=1，9 格宽)；眼睛/嘴用 D 深墨，衣服 B 蓝
  person: ['..HHHH..', '.HHHHHHHH', '.DAAAAD.', '.DADADD.', '.DAAAAD.', '.DADDAD.', 'DBBBBBBD', '.DD..DD.'],
  wecom: ['..DDDD..', '.DABBBAD', 'DABBBBBAD', 'DABBBBBAD', '.DABBABD', '..DABAD.', '...DD...', '........'],
  email: ['DDDDDDDD', 'DBBBBBBD', 'DABBBBAD', 'DABBABAD', 'DABBBBAD', 'DBBBBBBD', 'DDDDDDDD', '........'],
};

export function pixelIcon(name: string, size = 22): string {
  const m = ICONS[name] ?? ICONS.gem!;
  const p = PAL[name] ?? PAL.gem!;
  let rects = '';
  const width = Math.max(...m.map((row) => row.length));
  for (let y = 0; y < m.length; y++) {
    for (let x = 0; x < m[y]!.length; x++) {
      const c = m[y]![x];
      if (c === '.') continue;
      rects += `<rect x="${x}" y="${y}" width="1" height="1" fill="${p[c] ?? '#fff'}"/>`;
    }
  }
  // 帽檐伸出时宽度 > 高度，按比例放大宽度避免小人被压扁
  const h = Math.round((size * m.length) / width);
  return `<svg viewBox="0 0 ${width} ${m.length}" width="${size}" height="${h}" shape-rendering="crispEdges" xmlns="http://www.w3.org/2000/svg">${rects}</svg>`;
}
