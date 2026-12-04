import { writeFileSync } from 'node:fs';
import sharp from 'sharp';

/**
 * 生成 README 里的「系统结构」图（docs/assets/architecture.svg + .png）。
 *
 * 为什么是脚本而不是一张手绘图：这张图每加一个模块就会过时，手改 PNG 改不动，
 * 最后的结果就是 README 里挂着一年前的架构。数据写在这里，跑一次就重生成。
 *
 *   npm run docs:architecture
 *
 * 只依赖 sharp（仓库已有，用于把 SVG 栅格化成 2 倍图）。
 */

type Tone = 'plain' | 'main' | 'warm';

interface Item {
  name: string;
  lines: string[];
  tone?: Tone;
}

interface Layer {
  label: string;
  y: number;
  h: number;
  cols: number;
  gap: number;
  rowGap?: number;
  items: Item[];
}

const W = 1400;
const H = 900;

const C = {
  bg: '#171a21',
  card: '#232833',
  border: '#3b4352',
  title: '#eef1f6',
  sub: '#99a3b4',
  mainCard: '#1e3439',
  mainBorder: '#2f6a63',
  mainTitle: '#63e6d2',
  mainSub: '#9db4b6',
  warmCard: '#2e2a1f',
  warmBorder: '#6d5d33',
  warmTitle: '#e8d29a',
  warmSub: '#b3a887',
  layer: '#5f6b7d',
  rule: '#8b95a7',
  arrow: '#5f6c82',
};

/** 每格内部布局：标题 → 若干行说明。行数不超过 3。 */
const PAD = 14;
const TITLE_DY = 23;
const LINE_DY = 43;
const LINE_H = 15;

function esc(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;');
}

function tones(tone: Tone) {
  if (tone === 'main') {
    return { fill: C.mainCard, stroke: C.mainBorder, title: C.mainTitle, sub: C.mainSub };
  }
  if (tone === 'warm') {
    return { fill: C.warmCard, stroke: C.warmBorder, title: C.warmTitle, sub: C.warmSub };
  }
  return { fill: C.card, stroke: C.border, title: C.title, sub: C.sub };
}

function card(item: Item, x: number, y: number, w: number, h: number): string {
  const t = tones(item.tone ?? 'plain');
  const lines = item.lines
    .slice(0, 3)
    .map(
      (line, i) =>
        `<text x="${x + PAD}" y="${y + LINE_DY + i * LINE_H}" font-size="10.5" fill="${t.sub}">${esc(line)}</text>`,
    )
    .join('');
  return `<g>
    <rect x="${x}" y="${y}" width="${w}" height="${h}" rx="6" fill="${t.fill}" stroke="${t.stroke}" stroke-width="1"/>
    <text x="${x + PAD}" y="${y + TITLE_DY}" font-size="13" font-weight="600" fill="${t.title}">${esc(item.name)}</text>
    ${lines}
  </g>`;
}

function layer(l: Layer, x0: number, width: number): string {
  const rowGap = l.rowGap ?? 10;
  const cellW = (width - (l.cols - 1) * l.gap) / l.cols;
  const rows = Math.ceil(l.items.length / l.cols);
  const parts: string[] = [];
  l.items.forEach((item, i) => {
    const row = Math.floor(i / l.cols);
    const col = i % l.cols;
    const x = x0 + col * (cellW + l.gap);
    const y = l.y + row * (l.h + rowGap);
    parts.push(card(item, x, y, cellW, l.h));
  });
  // 层名竖排：横排会挤掉内容区宽度，竖排正好卡在左边那条留白里
  const chars = [...l.label];
  const cy = l.y + (rows * l.h + (rows - 1) * rowGap) / 2;
  const labelY = cy - ((chars.length - 1) * 15) / 2 + 4;
  const label = chars
    .map(
      (c, i) =>
        `<text x="${x0 - 24}" y="${labelY + i * 15}" font-size="11" letter-spacing="1.5" fill="${C.layer}" text-anchor="middle">${esc(c)}</text>`,
    )
    .join('');
  return `${parts.join('')}${label}`;
}

/** 层与层之间的短箭头，落在中间那条竖线上。间隙只有 14px，画细一点。 */
function arrow(y1: number, y2: number): string {
  const x = W / 2;
  return `<g stroke="${C.arrow}" stroke-width="1.6" fill="none">
    <line x1="${x}" y1="${y1 + 1}" x2="${x}" y2="${y2 - 6}"/>
    <path d="M${x - 4} ${y2 - 6.5} L${x} ${y2 - 1} L${x + 4} ${y2 - 6.5}" fill="${C.arrow}" stroke="none"/>
  </g>`;
}

const layers: Layer[] = [
  {
    label: '外部世界',
    y: 78,
    h: 62,
    cols: 5,
    gap: 12,
    items: [
      { name: '企业微信 / 个人微信', lines: ['回调消息 · message/send 主动推送'] },
      { name: 'GitHub', lines: ['trending 页面 · REST API · OAuth'] },
      { name: '多源', lines: ['Hugging Face · HN · Lobsters'] },
      { name: 'Resend', lines: ['邮件发送 · 确认 / 退订'] },
      { name: 'LLM 网关', lines: ['运营方 Key（推送）', '用户 Key（互动）'] },
    ],
  },
  {
    label: '入口层',
    y: 154,
    h: 62,
    cols: 6,
    gap: 13,
    items: [
      { name: 'wecom-callback', lines: ['消息解密 → 路由', '5 秒内应答'], tone: 'main' },
      { name: 'cron-push-digest', lines: ['定时推送 · 心跳', '240 秒预算'], tone: 'main' },
      { name: 'panel', lines: ['H5 面板 SSR · 点击短链', '像素配图 · 领奖接口'], tone: 'main' },
      { name: 'join', lines: ['落地页 / 订阅入口', '名额满时换位'] },
      { name: 'subscribe', lines: ['邮箱双重确认'] },
      { name: 'email-confirm', lines: ['确认后立即发简报'] },
      { name: 'email-settings', lines: ['时间 / 方向 / 条数'] },
      { name: 'email-unsubscribe', lines: ['确认页 + RFC 8058'] },
      { name: 'oauth-github', lines: ['一次性 state 回调'] },
      { name: 'set-key', lines: ['用户 AI Key 表单', 'H5 与老页面双壳'] },
      { name: 'metrics', lines: ['运营指标（只读）'] },
      { name: 'trace', lines: ['运行日志（只读）'] },
    ],
  },
  {
    label: '业务核心',
    y: 302,
    h: 66,
    cols: 4,
    gap: 16,
    items: [
      {
        name: 'digest.ts',
        lines: ['选择 · 跳过 · 口味 · 7 天去重', '企微 1900B 截断，邮件不截断'],
        tone: 'main',
      },
      {
        name: 'digest-snapshot.ts',
        lines: ['当日快照：候选池 + 一次模型摘要', '只读缓存，不重建'],
        tone: 'main',
      },
      {
        name: 'tools + tool-loop',
        lines: ['工具循环：搜索 / 深挖 / 健康度', '最多 3 步，普通搜索不进链'],
        tone: 'main',
      },
      {
        name: 'parse-query',
        lines: ['意图与检索参数', 'LLM 解析，规则兜底；30 天缓存'],
        tone: 'main',
      },
      {
        name: 'attention',
        lines: ['点击 + 收藏 → 权重表', '0.5^(天数/30)，现场算不落库'],
        tone: 'main',
      },
      {
        name: 'association',
        lines: ['缓存 → 规则 → 可选 LLM 重排', 'Top-20 交模型，失败降级规则'],
        tone: 'main',
      },
      {
        name: 'opportunity-claim',
        lines: ['领奖原子 claim，防重入', '奖品服务端锁定，前端只揭晓'],
        tone: 'main',
      },
      {
        name: 'opportunity-shuffle',
        lines: ['换一批：10 分钟冷却 + 每天 3 次', '绕开缓存重跑联想'],
        tone: 'main',
      },
      {
        name: 'growth',
        lines: ['连续天数 → 五档成长', '数 opp-claim 记录，零新表'],
        tone: 'main',
      },
      {
        name: 'profile · taste',
        lines: ['长期记忆只影响措辞', '收藏 + 反馈 → 口味排序'],
        tone: 'main',
      },
      {
        name: 'push-history · sent-digest',
        lines: ['7 天仓库去重（渠道各自独立）', '按人按天存根，TTL 30 天'],
        tone: 'main',
      },
      {
        name: 'rate-limit · key-hint',
        lines: ['限流 · Key 提示 · 短期仓库记忆'],
        tone: 'main',
      },
    ],
  },
  {
    label: '通道适配',
    y: 534,
    h: 62,
    cols: 6,
    gap: 13,
    items: [
      { name: 'wecom/', lines: ['router · reply · news', 'onboarding · more-digest'], tone: 'main' },
      { name: 'email/', lines: ['render（浅色纸）· push', 'send · tokens'], tone: 'main' },
      { name: 'panel/', lines: ['mobile-view · shell', 'pixel-icons · pixel-sign'], tone: 'main' },
      { name: 'github/', lines: ['client · oauth · stars', 'enrich · run-enrich'], tone: 'main' },
      { name: 'scraper + sources', lines: ['trending 抓取 · HF / HN', '/ Lobsters 多源入库'], tone: 'main' },
      { name: 'ui/', lines: ['品牌壳 · 共享样式', '设计 token'], tone: 'main' },
    ],
  },
  {
    label: '存储',
    y: 610,
    h: 86,
    cols: 3,
    gap: 20,
    items: [
      {
        name: 'Neon Postgres',
        lines: [
          'repos · trending_entries · source_items · subscribers',
          'favorites · tracked_items · email_subscribers · repo_clicks',
          'agent_runs · tool_calls · search_caches',
        ],
        tone: 'main',
      },
      {
        name: 'kv 缓存',
        lines: [
          '当日快照 · 解析缓存 · 联想结果 · 领奖记录',
          '换一批闸门 · 简报存根 · 限流漏桶',
          '心跳 · 多轮澄清状态',
        ],
        tone: 'main',
      },
      { name: 'drizzle 迁移', lines: ['0000–0008，只做迁移', '绝不 drizzle push'] },
    ],
  },
  {
    label: '调度',
    y: 710,
    h: 62,
    cols: 4,
    gap: 16,
    items: [
      { name: 'GitHub Actions', lines: ['每天 08:30 抓取 + 补全 topics + 多源'], tone: 'warm' },
      { name: 'Vercel Cron', lines: ['09:00 / 10:00 准点兜底'], tone: 'warm' },
      { name: 'Cloudflare Worker', lines: ['每 30 分钟调推送端点（主触发）'], tone: 'warm' },
      { name: 'eval workflow', lines: ['评测门禁：规则 / 解析回归'], tone: 'warm' },
    ],
  },
];

const X0 = 120;
const CONTENT_W = W - X0 - 40;

const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" font-family="Inter, 'PingFang SC', 'Microsoft YaHei', 'Noto Sans SC', sans-serif">
  <rect width="${W}" height="${H}" fill="${C.bg}"/>
  <text x="40" y="50" font-size="26" font-weight="700" fill="${C.title}">GitHub 热榜 Agent · 系统结构</text>
  <text x="536" y="49" font-size="12.5" fill="${C.layer}">12 个 Vercel 函数 · Neon + kv · 企微 / 邮件双通道</text>
  ${layers.map((l) => layer(l, X0, CONTENT_W)).join('\n  ')}
  ${arrow(140, 154)}
  ${arrow(288, 302)}
  ${arrow(512, 534)}
  ${arrow(596, 610)}
  ${arrow(696, 710)}
  <text x="40" y="828" font-size="11.5" fill="${C.rule}">Agent 原则：事实由代码提供（SQL / GitHub API），模型只负责选词与措辞；推送走运营方 Key，互动只走用户自己的 Key。</text>
  <text x="40" y="848" font-size="11.5" fill="${C.rule}">机会不靠近 attention 就只是噪音：点击与收藏合成画像，找「相关且未知」的仓库，而不是再推一份榜单。</text>
</svg>
`;

writeFileSync('docs/assets/architecture.svg', svg);

// 2 倍图：README 里 1400 宽显示、Retina 下不糊。density 144 = 72 × 2。
const png = await sharp(Buffer.from(svg), { density: 144 }).png({ compressionLevel: 9 }).toBuffer();
writeFileSync('docs/assets/architecture.png', png);

const meta = await sharp(png).metadata();
console.log(`architecture.svg ${W}×${H}`);
console.log(`architecture.png ${meta.width}×${meta.height} · ${(png.length / 1024).toFixed(0)} KB`);
