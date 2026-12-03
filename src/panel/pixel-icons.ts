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
  // 星露谷风：金币（深棕描边/金黄/浅金高光）+ 农夫（棕帽/肤色/蓝衣/深裤）
  coin: { D: '#6b4a1f', A: '#fbbf24', B: '#fde68a', H: '#fff7cc' },
  farmer: { D: '#3f2a12', A: '#fcd9b6', B: '#2563eb', H: '#dc2626', G: '#166534' },
};

const ICONS: Record<string, string[]> = {
  gem: ['..DDDD..', '.DABBBAD', 'DABBBBBAD', 'DABBBBBAD', '.DABBABD', '..DABAD.', '...DD...', '........'],
  fire: ['...D....', '..DADD..', '.DABADD.', '.DABBAD.', 'DABBBBAD', 'DABBBAD.', '.DABAD..', '..DD....'],
  bookmark: ['.DDDDDD.', '.DBBBBD.', '.DBAABD.', '.DBAABD.', '.DBBBBD.', '.DAAABD.', '..DDDD..', '...DD...'],
  // 鸭舌帽：帽顶(y=0) + 右伸的帽檐(y=1，9 格宽)；眼睛/嘴用 D 深墨，衣服 B 蓝
  person: ['..HHHH..', '.HHHHHHHH', '.DAAAAD.', '.DADADD.', '.DAAAAD.', '.DADDAD.', 'DBBBBBBD', '.DD..DD.'],
  wecom: ['..DDDD..', '.DABBBAD', 'DABBBBBAD', 'DABBBBBAD', '.DABBABD', '..DABAD.', '...DD...', '........'],
  email: ['DDDDDDDD', 'DBBBBBBD', 'DABBBBAD', 'DABBABAD', 'DABBBBAD', 'DBBBBBBD', 'DDDDDDDD', '........'],
  // 星露谷金币：12×12 圆形，深棕描边 D / 金黄 A / 浅金 B / 高光 H，中间星光
  coin: [
    '....DDDD....',
    '..DDAABBDD..',
    '.DAABBHHBAD.',
    'DABBHHBBBBAD',
    'DABBHBBHBBAD',
    'DABBHBBHBBAD',
    'DABBHBBHBBAD',
    'DABBHBBHBBAD',
    'DABBHHBBBBAD',
    '.DAABBHHBAD.',
    '..DDAABBDD..',
    '....DDDD....',
  ],
  // 星露谷农夫：12×14，棕帽 D / 肤色脸 A / 蓝衣 B / 红帽带 H / 绿裤 G
  farmer: [
    '...DDDDDD...',
    '..DDDDDDDD..',
    '.DDHHHHHHDD.',
    '.DAAAAAAAAD.',
    '.DADAADAAD.',
    '.DAAAAAAAAD.',
    '..DAAAAAD...',
    '..DBBBBBD...',
    '.DBBBBBBBD..',
    '.DBBBBBBBD..',
    '..DBBBBBD...',
    '..DGGGGD....',
    '..DGGGGD....',
    '..DD..DD....',
  ],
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
