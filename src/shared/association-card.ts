import { deriveShort } from './news.js';

/**
 * 联想条目的 description 形如「推荐理由｜仓库原始描述」。
 * 卡片标题只能放得下 ≤18 字的完整短句；整句塞进 short 会被
 * normalizeShort 判定超宽后丢弃，标题就只剩仓库名——用户看到的
 * 就是「这条没有 Description」。正文则应该放仓库描述，而不是理由。
 * 按第一个「｜」拆开，两处各取所需。
 *
 * 放 shared：企微简报（agent/digest）与 H5 机会卡（panel/mobile-view）
 * 都要做同一件事，两处各写一遍迟早漂。
 */
export function splitAssociationCard(description: string | null): {
  /** 「为什么推给你」——卡片上单独一行，不再挤进标签。 */
  reason?: string;
  short?: string;
  cardDescription?: string;
} {
  const text = (description ?? '').trim();
  if (text === '') return {};
  const separator = text.indexOf('｜');
  if (separator < 0) {
    return { short: deriveShort(text) || undefined, cardDescription: text };
  }
  const reason = text.slice(0, separator).trim();
  const repo = text.slice(separator + 1).trim();
  return {
    reason: reason === '' ? undefined : reason,
    short: reason === '' ? undefined : deriveShort(reason) || undefined,
    cardDescription: repo === '' ? undefined : repo,
  };
}

/**
 * 旧规则层的理由只有一句「与你关注的 X 相关」，所有卡片一个样；读到就重算。
 * 兼容历史上的几种写法：带不带「」、写「与/和」、带不带「方向」。
 */
const GENERIC_REASON =
  /^(?:与|和)你的?关注的?\s*[「“]?[^」”]{1,30}[」”]?\s*(?:方向)?\s*相关$/;

export function isGenericAssociationReason(reason: string): boolean {
  return GENERIC_REASON.test(reason.trim());
}

export interface AssociationReasonInput {
  fullName: string;
  matchedTheme: string;
  language?: string | null;
  topics?: string[];
  stars?: number;
}

function reasonVariant(text: string, modulo: number): number {
  let hash = 0;
  for (let i = 0; i < text.length; i += 1) hash = (hash * 31 + text.charCodeAt(i)) >>> 0;
  return hash % modulo;
}

/**
 * 规则层的「为什么推给你」：主题 + 语言 + 话题 + 星数，按仓库名固定挑一种说法。
 *
 * 不再只写「与你的关注「Cloud」相关」——同一方向下每条都一样，用户会觉得
 * 推荐没看内容。这里把候选自己的证据（Go / kubernetes / 18k★）带出来；
 * 模型重排能跑时仍优先用模型写的具体理由。
 */
export function associationRuleReason(input: AssociationReasonInput): string {
  const theme = input.matchedTheme.trim();
  const themeKey = theme.toLowerCase();
  // 语言、话题和主题同名时只留一份，别写出「你在看「Rust」，它是 Rust」。
  const seen = new Set<string>([themeKey]);
  const pick = (value: string): string => {
    const text = value.trim();
    const key = text.toLowerCase();
    if (text === '' || seen.has(key)) return '';
    seen.add(key);
    return text;
  };
  const language = pick(input.language ?? '');
  const topics = (input.topics ?? [])
    .map((topic) => pick(topic))
    .filter((topic) => topic !== '')
    .slice(0, 2);
  const detail = [language, topics.join(' / ')].filter((part) => part !== '').join(' · ');
  const stars = input.stars ?? 0;
  const starText =
    stars >= 1000 ? `${Math.round(stars / 1000)}k★` : stars > 0 ? `${stars}★` : '';
  const facts = detail !== '' ? detail : starText;
  if (theme === '共现') {
    return facts === '' ? '和你最近关注的项目一起上过榜' : `和你最近关注的项目一起上过榜 · ${facts}`;
  }
  if (theme === '') {
    return facts === '' ? '和你的关注方向相关' : `和你的关注方向相关 · ${facts}`;
  }
  const variants =
    facts === ''
      ? [
          `你关注「${theme}」`,
          `同属「${theme}」方向`,
          `你在看「${theme}」`,
          `和你的「${theme}」关注相关`,
        ]
      : [
          `你关注「${theme}」 · ${facts}`,
          `同属「${theme}」方向 · ${facts}`,
          `你在看「${theme}」 · ${facts}`,
          `和你的「${theme}」关注相关 · ${facts}`,
        ];
  return variants[reasonVariant(input.fullName, variants.length)]!;
}

/** 方向中文标签 → 英文；英文界面里理由不能夹中文方向名。 */
const THEME_LABELS_EN: Record<string, string> = {
  'AI / Agent': 'AI / Agents',
  前端: 'Frontend',
  后端: 'Backend',
  数据库: 'Databases',
  开发工具: 'Dev tools',
  '图像 / 音视频': 'Image / Audio / Video',
  '嵌入式 / IoT': 'Embedded / IoT',
  安全: 'Security',
  '数据 / 分析': 'Data / Analytics',
  游戏: 'Games',
  '系统 / 编译器': 'Systems / Compilers',
  '量化 / 金融': 'Quant / Finance',
  // 旧归档/测试里 matchedTheme 可能直接是方向 key，和中文标签同权。
  agent: 'AI / Agents',
  frontend: 'Frontend',
  backend: 'Backend',
  database: 'Databases',
  devtools: 'Dev tools',
  media: 'Image / Audio / Video',
  embedded: 'Embedded / IoT',
  security: 'Security',
  data: 'Data / Analytics',
  game: 'Games',
  systems: 'Systems / Compilers',
  quant: 'Quant / Finance',
};

/**
 * 英文版「Why this is for you」：和中文版同一套事实，只换措辞。
 * matchedTheme 可能是方向中文标签、话题或「共现」，认不出的原样保留。
 */
export function associationRuleReasonEn(input: AssociationReasonInput): string {
  const rawTheme = input.matchedTheme.trim();
  const theme = THEME_LABELS_EN[rawTheme] ?? rawTheme;
  const seen = new Set<string>([rawTheme.toLowerCase()]);
  const pick = (value: string): string => {
    const text = value.trim();
    const key = text.toLowerCase();
    if (text === '' || seen.has(key)) return '';
    seen.add(key);
    return text;
  };
  const language = pick(input.language ?? '');
  const topics = (input.topics ?? [])
    .map((topic) => pick(topic))
    .filter((topic) => topic !== '')
    .slice(0, 2);
  const detail = [language, topics.join(' / ')].filter((part) => part !== '').join(' · ');
  const stars = input.stars ?? 0;
  const starText =
    stars >= 1000 ? `${Math.round(stars / 1000)}k★` : stars > 0 ? `${stars}★` : '';
  const facts = detail !== '' ? detail : starText;
  if (rawTheme === '共现') {
    return facts === ''
      ? 'Also appeared alongside projects you recently viewed'
      : `Also appeared alongside projects you recently viewed · ${facts}`;
  }
  if (rawTheme === '') {
    return facts === ''
      ? 'Related to the areas you follow'
      : `Related to the areas you follow · ${facts}`;
  }
  const variants =
    facts === ''
      ? [
          `You follow “${theme}”`,
          `In the “${theme}” space`,
          `You’ve been watching “${theme}”`,
          `Related to your interest in “${theme}”`,
        ]
      : [
          `You follow “${theme}” · ${facts}`,
          `In the “${theme}” space · ${facts}`,
          `You’ve been watching “${theme}” · ${facts}`,
          `Related to your interest in “${theme}” · ${facts}`,
        ];
  return variants[reasonVariant(input.fullName, variants.length)]!;
}
