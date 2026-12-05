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
  // 卡片按钮：收藏用琥珀书签（实心=已收藏），口味反馈用上下箭头（投票语义）
  bookmarkFill: { D: '#92400e', A: '#fbbf24' },
  // 星形收藏：同一副骨架，只换填充色——未收藏填米白（像空心），已收藏填金黄（像 GitHub 的 star）
  star: { D: '#8a6d1f', A: '#f7f0dd' },
  starFill: { D: '#8a6d1f', A: '#f0b429' },
  arrowUp: { D: '#1a1c2c', A: '#34a853' },
  arrowDown: { D: '#1a1c2c', A: '#9a9a9a' },
  // 口味反馈：实心红心 = 感兴趣，灰色裂心 = 不感兴趣（抖音式语义）。
  // 收藏仍是琥珀星——星是同步 GitHub star，心是告诉推荐器，两个动作不能混。
  heart: { D: '#1a1c2c' },
  heartFill: { D: '#8a1538', A: '#ff2d55' },
  heartBroken: { D: '#4b4b55', A: '#c9c5bd', C: '#2f2f38' },
  // 星露谷风：金币（深棕描边/金黄/浅金高光）+ 农夫（棕帽/肤色/蓝衣/深裤）
  coin: { D: '#6b4a1f', A: '#fbbf24', B: '#fde68a', H: '#fff7cc' },
  farmer: { D: '#3f2a12', A: '#fcd9b6', B: '#2563eb', H: '#dc2626', G: '#166534' },
  // 植物：D 深绿描边 / A 叶 / B 亮叶 / T 树干 / K 树皮暗边 / H 花瓣 / P 花瓣浅 / Y 花心 / F 果实 / S 种子 / W 种子高光
  plant: { D: '#2f5d2f', A: '#4a8f3c', B: '#6cbf4a', T: '#a06a35', K: '#5c3a18', H: '#e2628a', P: '#f6b3c4', Y: '#f2c94c', F: '#d9483b', S: '#d9a441', W: '#f3dfae' },
};

/**
 * 五角星骨架（11×11）：上一竖尖、左右两横臂、下方两条分开的腿。
 * 未收藏与已收藏共用它，只有填充色不同——形状不跳，用户看到的是"同一颗星被点亮"。
 */
const STAR_SHAPE = [
  '......D......',
  '.....DAD.....',
  '.....DAD.....',
  '.....DAD.....',
  'DDDDDAAADDDDD',
  '.DAAAAAAAAAD.',
  '..DAAAAAAAD..',
  '...DAAAAAD...',
  '...DAAAAAD...',
  '..DAAAAAAAD..',
  '..DAAAAAAAD..',
  '.DAD.....DAD.',
  '.D.........D.',
];

const ICONS: Record<string, string[]> = {
  gem: ['..DDDD..', '.DABBBAD', 'DABBBBBAD', 'DABBBBBAD', '.DABBABD', '..DABAD.', '...DD...', '........'],
  fire: ['...D....', '..DADD..', '.DABADD.', '.DABBAD.', 'DABBBBAD', 'DABBBAD.', '.DABAD..', '..DD....'],
  bookmark: ['.DDDDDD.', '.DBBBBD.', '.DBAABD.', '.DBAABD.', '.DBBBBD.', '.DAAABD.', '..DDDD..', '...DD...'],
  // 已收藏：同轮廓实心，一眼能看出「这个动作已经做过了」
  bookmarkFill: ['.DDDDDD.', '.DAAAAD.', '.DAAAAD.', '.DAAAAD.', '.DAAAAD.', '.DAAAAD.', '..DDDD..', '...DD...'],
  star: STAR_SHAPE,
  starFill: STAR_SHAPE,
  // 感兴趣 / 不感兴趣：上下箭头（三角头 + 3 格粗杆），8 格画出来像十字，9 格才认得出
  arrowUp: [
    '....D....',
    '...DAD...',
    '..DAAAD..',
    '.DAAAAAAD.',
    'DAAAAAAAAD',
    '...AAA...',
    '...AAA...',
    '...AAA...',
    '...DDD...',
  ],
  arrowDown: [
    '...DDD...',
    '...AAA...',
    '...AAA...',
    '...AAA...',
    'DAAAAAAAAD',
    '.DAAAAAAD.',
    '..DAAAD..',
    '...DAD...',
    '....D....',
  ],
  // 空心心形轮廓：未表态时的静止态；和实心红心共用同一副 11×9 外形
  heart: [
    '.DDD...DDD.',
    'D...D.D...D',
    'D.........D',
    'D.........D',
    '.D.......D.',
    '..D.....D..',
    '...D...D...',
    '....D.D....',
    '.....D.....',
  ],
  // 红心：11×9，双圆弧顶 + 尖底；实心红 = 感兴趣
  heartFill: [
    '.DDD...DDD.',
    'DAAAD.DAAAD',
    'DAAAAAAAAAD',
    'DAAAAAAAAAD',
    '.DAAAAAAAD.',
    '..DAAAAAD..',
    '...DAAAD...',
    '....DAD....',
    '.....D.....',
  ],
  // 灰心 + 中间一道深色裂缝：同一副轮廓，只换填充色和裂纹
  heartBroken: [
    '.DDD...DDD.',
    'DAAAD.DAAAD',
    'DAAADCDAAAD',
    'DAAADCDAAAD',
    '.DAAACDCAD.',
    '..DAAADCAD.',
    '...DAACAD..',
    '....DCD....',
    '.....D.....',
  ],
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

/** 一帧点阵 → `<rect>` 串。ox/oy 用来把多张图拼进同一块画布。 */
function rectsOf(m: string[], p: Record<string, string>, ox = 0, oy = 0): string {
  let rects = '';
  for (let y = 0; y < m.length; y++) {
    for (let x = 0; x < m[y]!.length; x++) {
      const c = m[y]![x];
      if (c === '.') continue;
      rects += `<rect x="${x + ox}" y="${y + oy}" width="1" height="1" fill="${p[c] ?? '#fff'}"/>`;
    }
  }
  return rects;
}

export function pixelIcon(name: string, size = 22): string {
  const m = ICONS[name] ?? ICONS.gem!;
  const p = PAL[name] ?? PAL.gem!;
  const width = Math.max(...m.map((row) => row.length));
  // 帽檐伸出时宽度 > 高度，按比例放大宽度避免小人被压扁
  const h = Math.round((size * m.length) / width);
  const rects = rectsOf(m, p);
  return `<svg viewBox="0 0 ${width} ${m.length}" width="${size}" height="${h}" shape-rendering="crispEdges" xmlns="http://www.w3.org/2000/svg">${rects}</svg>`;
}

/**
 * 成长五档：种子 → 小苗 → 开花 → 小树 → 结果。
 *
 * 五种**形态**，不是同一棵树的五个尺寸——只看大小的话，
 * 成长条里 24px 的「花」和「小树」本来就是两团分不清的绿。
 *
 * 用「植物长高」而不是「小人换装备」表达连续领奖天数，两个理由：
 * 1. 高度天然可比——5 档株高从 8px 到 48px，一眼看得出谁高谁低；
 *    换装（芯片/终端/机柜）体积差做不出来，缩到 28px 后只剩一团色块。
 * 2. 小人不用动。它是全站的品牌符号（金币游戏中同一个 farmer），
 *    旁边多一株植物不改变它，省掉「每个等级都要把小人重画一遍」。
 *
 * 1 格 = 1 像素块，unit 决定渲染缩放（H5 里 unit=2，即 1 格 2px）。
 */
const SEED = [
  '.............',
  '.....SSSS....',
  '....SSSWSS...',
  '...SSSWWSSS..',
  '...SSSSSSSS..',
  '..TTTTTTTTT..',
];

const SPROUT = [
  '...........',
  '..BB...BB..',
  '.BAAB.BAAB.',
  '.BAAABBAAB.',
  '..BAAAAB...',
  '....BTTB...',
  '.....TT....',
  '.....TT....',
  '....TTTT...',
];

/**
 * 第三档：一株开花的草本。
 *
 * 原本这档是小树，但小树和大树只差一个尺寸，缩到成长条里（24px）根本分不出。
 * 换成「花」是质变：粉花冠 + 细绿茎，颜色和轮廓都跟树不一样，一眼就知道是两档。
 */
const BLOOM = [
  '...........',
  '....HHH....',
  '...HPPPH...',
  '..HPPYPPH..',
  '...HPPPH...',
  '....HHH....',
  '.....T.....',
  '.....T.....',
  '..B..T..B..',
  '.BAB.T.BAB.',
  '..B..T..B..',
  '....TTT....',
];

/**
 * 极简树：三团椭圆叠成不规则冠（D 描边 / A 主体 / B 亮心）+ 三格宽树干 + 五格宽根。
 * 单个椭圆画出来是「棒棒糖」，叠两团侧枝才像一丛叶。
 */
function growTree(
  rx: number,
  ry: number,
  trunk: number,
  fruit: boolean,
  spread = 0.45,
): string[] {
  const w = rx * 2 + 1;
  const crown = ry * 2 + 1;
  const h = crown + trunk;
  const grid: string[][] = Array.from({ length: h }, () =>
    Array.from({ length: w }, () => '.'),
  );
  const cx = rx;
  const cy = ry;
  // [圆心x, 圆心y, 半径x, 半径y]；后两团是左右支，偏移+半径合计正好 1 个 rx，不撑破网格
  const lobes: Array<[number, number, number, number]> = [
    [cx, cy, rx, ry],
    [cx - rx * spread, cy + ry * 0.26, rx * (1 - spread), ry * 0.7],
    [cx + rx * spread, cy + ry * 0.18, rx * (1 - spread), ry * 0.74],
  ];
  for (let y = 0; y < crown; y++) {
    for (let x = 0; x < w; x++) {
      let d = Infinity;
      for (const [ox, oy, orx, ory] of lobes) {
        const dx = (x - ox) / orx;
        const dy = (y - oy) / ory;
        d = Math.min(d, dx * dx + dy * dy);
      }
      if (d > 1) continue;
      // 高光偏左上，像光从左上方打过来；放正中间会变成一颗乒乓球
      const hx = (x - (cx - rx * 0.3)) / (rx * 0.66);
      const hy = (y - (cy - ry * 0.34)) / (ry * 0.66);
      grid[y]![x] = d > 0.82 ? 'D' : hx * hx + hy * hy < 1 ? 'B' : 'A';
    }
  }
  // 冠底→地面的树干；左右各一格深棕描边，避免细到看不见。
  // 大树的干要更粗（5 格），否则 Lv.5 只是 Lv.4 放大一圈，还是一家人。
  const half = rx >= 10 ? 2 : 1;
  for (let y = crown - 1; y < h - 1; y++) {
    for (let x = cx - half; x <= cx + half; x++) {
      grid[y]![x] = x === cx ? 'T' : 'K';
    }
  }
  for (let x = cx - half - 1; x <= cx + half + 1; x++) {
    grid[h - 1]![x] = x === cx ? 'T' : 'K';
  }
  if (fruit) {
    // 满树挂果：每颗占 2×2，左上一格加深做阴影——一格的红点在 2x 下就是根红线，认不出
    const spots: Array<[number, number]> = [
      [-6, -5], [-2, -7], [3, -6], [6, -2],
      [-7, 0], [-1, -1], [4, 1], [1, 4],
      [-4, 5], [5, 5],
    ];
    for (const [dx, dy] of spots) {
      const y = cy + dy;
      const x = cx + dx;
      const c = grid[y]?.[x];
      if (c !== 'A' && c !== 'B') continue;
      for (let oy = 0; oy < 2; oy++) {
        for (let ox = 0; ox < 2; ox++) {
          const cc = grid[y + oy]?.[x + ox];
          if (cc === 'A' || cc === 'B') grid[y + oy]![x + ox] = oy === 0 && ox === 0 ? 'K' : 'F';
        }
      }
    }
  }
  return grid.map((row) => row.join(''));
}

export const GROWTH_MAX = 5;

/**
 * 某一档的点阵。越界夹到 1..5，调用方不必自己兜。
 *
 * 五档刻意做成五种**形态**而不是五个尺寸：种子 / 苗 / 花 / 小树 / 结果大树。
 * 只缩放的话，24px 的成长条里 Lv.3 和 Lv.4 看起来是同一棵树。
 */
export function plantMatrix(level: number): string[] {
  const lv = Math.min(GROWTH_MAX, Math.max(1, Math.round(level)));
  if (lv === 1) return SEED;
  if (lv === 2) return SPROUT;
  if (lv === 3) return BLOOM;
  if (lv === 4) return growTree(8, 6, 7, false);
  return growTree(11, 9, 10, true);
}

/** 单株植物。width 按点阵宽度算，高度随株高变——高度就是等级。 */
export function plantIcon(level: number, unit = 2): string {
  const m = plantMatrix(level);
  const width = Math.max(...m.map((row) => row.length));
  const rects = rectsOf(m, PAL.plant!);
  return `<svg viewBox="0 0 ${width} ${m.length}" width="${width * unit}" height="${
    m.length * unit
  }" shape-rendering="crispEdges" xmlns="http://www.w3.org/2000/svg">${rects}</svg>`;
}

/**
 * 成长场景：小人站在植物右边，两者踩同一条地线。
 * 用同一个 farmer（金币游戏里那只），等级只体现在植物身上。
 */
export function growthScene(level: number, unit = 2): string {
  const plant = plantMatrix(level);
  const farmer = ICONS.farmer!;
  const pw = Math.max(...plant.map((row) => row.length));
  const fw = Math.max(...farmer.map((row) => row.length));
  const gap = 2;
  const w = pw + gap + fw;
  const h = Math.max(plant.length, farmer.length);
  const rects =
    rectsOf(plant, PAL.plant!, 0, h - plant.length) +
    rectsOf(farmer, PAL.farmer!, pw + gap, h - farmer.length);
  return `<svg viewBox="0 0 ${w} ${h}" width="${w * unit}" height="${
    h * unit
  }" shape-rendering="crispEdges" xmlns="http://www.w3.org/2000/svg">${rects}</svg>`;
}
