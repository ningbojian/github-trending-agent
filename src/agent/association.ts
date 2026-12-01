import { z } from 'zod';
import { db } from '../db/client.js';
import { repos } from '../db/schema.js';
import { generateObjectSafe } from './llm.js';
import { loadAttention, type AttentionEntry } from './attention.js';

/**
 * 联想引擎：基于用户 attention 找「同一问题的不同解法」。
 *
 * 核心规则（用户 2026-12-01 亲口验证）：
 * - 有效联想 = 同问题 × 不同解法（codegraph 是"不靠榜单发现代码"的另一条路）；
 * - 无效联想 = 相似仓库 / 更大仓库 / 验证已有方向；
 * - 已收藏/已点击的必须排除——精准推荐最容易推"你正好已有的东西"。
 *
 * 两阶段：
 * 1. 规则层（零成本、可测）：attention 主题 → 候选匹配 → 排除 seen → 排序；
 * 2. LLM 层可选：对 Top-N 判断是否构成"不同解法"并生成解释——本模块只产出
 *    规则层候选 + 证据，解释层由调用方按需加（失败自动降级为规则结果）。
 */

export interface AssociationCandidate {
  fullName: string;
  description: string | null;
  stars: number;
  htmlUrl: string;
  /** 命中的主题（来自 attention 画像的 repo token）。 */
  matchedTheme: string;
  /** 排序分：主题匹配 × 新鲜度，star 只做轻微加权（避免总推大路货）。 */
  score: number;
}

/**
 * 停用词：这些词在仓库名/描述里到处都是，匹配到等于没匹配。
 * 2026-12-02 实测教训：不过滤时 "github" 命中一切，推出 Vue/HelloGitHub 大路货——
 * 正是用户说的「机会推的东西我不点」。联想靠的是有意义的主题，不是字面重叠。
 */
const STOP_TOKENS = new Set([
  'github', 'repo', 'owner', 'project', 'projects', 'awesome', 'free',
  'tool', 'tools', 'code', 'daily', 'notes', 'review', 'master', 'main',
  'v1', 'v2', 'api', 'app', 'web', 'data', 'user', 'users', 'test',
]);

/** 从 attention 里提取主题词：repo 名 + 权重，权重高的主题优先。 */
export function extractThemes(
  attention: Map<string, AttentionEntry>,
  limit = 12,
): Array<{ token: string; weight: number }> {
  const tokens = new Map<string, number>();
  for (const entry of attention.values()) {
    const name = entry.repo.split('/')[1] ?? '';
    for (const part of name.split(/[-._]/)) {
      if (part.length < 3 || STOP_TOKENS.has(part.toLowerCase())) continue;
      tokens.set(part, (tokens.get(part) ?? 0) + entry.weight);
    }
  }
  return [...tokens]
    .sort((a, b) => b[1] - a[1])
    .slice(0, limit)
    .map(([token, weight]) => ({ token, weight }));
}

/** 候选是否构成"不同解法"的启发式：描述里出现主题词，但仓库本身不在 seen 里。 */
function matchesTheme(
  description: string | null,
  fullName: string,
  themes: Array<{ token: string; weight: number }>,
): { token: string; weight: number } | null {
  const hay = `${fullName} ${description ?? ''}`.toLowerCase();
  for (const theme of themes) {
    if (hay.includes(theme.token.toLowerCase())) return theme;
  }
  return null;
}

/**
 * 生成联想候选：从 repos 表取近期高星仓库，按 attention 主题匹配、排除已看过。
 * 不调模型、不联网——纯 SQL + 内存匹配。
 */
export async function buildAssociations(
  userid: string,
  options: { limit?: number; now?: Date } = {},
): Promise<AssociationCandidate[]> {
  const limit = options.limit ?? 3;
  const attention = await loadAttention(userid, options.now);
  const themes = extractThemes(attention);
  if (themes.length === 0) return [];

  // 候选池：全表扫描后按主题匹配筛，而不是先按 star 取前 400——
  // 后者会让 79k★ 的 codegraph 这种"正好合适"的中长尾永远进不了池。
  // 实测教训：按 star 截断推出的全是 300k+ 大路货（用户明确说不会点）。
  const pool = await db()
    .select({
      fullName: repos.fullName,
      description: repos.description,
      stars: repos.stars,
      htmlUrl: repos.htmlUrl,
    })
    .from(repos);

  const candidates: AssociationCandidate[] = [];
  for (const row of pool) {
    const key = row.fullName.toLowerCase();
    if (attention.has(key)) continue; // 曝光去重：已收藏/已点击的不推
    const theme = matchesTheme(row.description, row.fullName, themes);
    if (theme === null) continue;
    // 大路货惩罚：>200k★ 降权（用户明确说 330k 的 superpowers 他早装过、不会点）。
    // 但完全不加权也不行——极冷门的仓库没有验证价值。用一个温和的钟形曲线。
    const stars = Math.max(1, row.stars);
    const starFactor = stars > 200_000 ? 0.7 : stars < 1_000 ? 0.85 : 1;
    candidates.push({
      fullName: row.fullName,
      description: row.description,
      stars: row.stars,
      htmlUrl: row.htmlUrl,
      matchedTheme: theme.token,
      score: theme.weight * starFactor,
    });
  }

  const ranked = candidates.sort((a, b) => b.score - a.score);

  // 第二阶段：LLM 语义重排。关键——把「用户收藏/点击过的 repo 列表」和
  // 「全候选池（未做字面过滤）」都给模型，让它自己归纳关注点、自己挑不同解法。
  // 字面匹配只是降级路径 & 给模型提供候选顺序的先验。
  // 模型不可用/超时 → 回退规则排序，功能不崩。
  if (ranked.length === 0) return [];
  const seenRepos = [...attention.values()]
    .sort((a, b) => b.weight - a.weight)
    .slice(0, 25)
    .map((e) => e.repo);
  // 给模型的候选：字面命中的优先 + 全表里有描述的中长尾补足到 120 个
  const semanticPool = [
    ...ranked,
    ...pool
      .filter((r) => !attention.has(r.fullName.toLowerCase()) && r.description)
      .filter((r) => !ranked.some((c) => c.fullName === r.fullName))
      .slice(0, 120)
      .map((r) => ({
        fullName: r.fullName,
        description: r.description,
        stars: r.stars,
        htmlUrl: r.htmlUrl,
        matchedTheme: '',
        score: 0,
      })),
  ];
  return (
    (await rerankBySemantics(semanticPool, seenRepos, limit)) ?? ranked.slice(0, limit)
  );
}

const associationSchema = z.object({
  picks: z.array(
    z.object({
      repo: z.string().describe('候选列表里的完整 owner/repo，必须原样来自候选'),
      reason: z.string().describe('一句话：它和用户的关注点构成「同一问题的不同解法」在哪里'),
    }),
  ),
});

/** 让模型从候选里挑真正构成「不同解法」的，并给理由。失败返回 null（降级）。 */
async function rerankBySemantics(
  candidates: AssociationCandidate[],
  seenRepos: string[],
  limit: number,
): Promise<AssociationCandidate[] | null> {
  const candidateList = candidates
    .slice(0, 120)
    .map((c) => `- ${c.fullName}: ${(c.description ?? '(无描述)').slice(0, 140)}`)
    .join('\n');
  const prompt = [
    '你在帮一位开发者发现「他关注的问题的另一种解法」。',
    '他收藏/点击过的仓库（代表他的关注方向，不要重复推这些）：',
    seenRepos.map((r) => `- ${r}`).join('\n'),
    '',
    '候选仓库：',
    candidateList,
    '',
    '严格按以下规则挑选：',
    '1. 先从他的收藏里归纳出他真正在意的方向（例如 agent skills、长期记忆、代码理解）；',
    '2. 再挑「同一个问题、不同解决路径」的仓库——比如他关注“从趋势榜发现项目”，那么“用代码图谱理解项目”算不同解法；',
    '3. 不要选他已有的、更大更热门的、或者只是同一类工具的重复（他明确说过 330k 大路货不会点）；',
    `4. 最多挑 ${limit} 个，宁缺毋滥；`,
    '5. repo 必须原样来自候选列表，reason 用一句中文说清差异点。',
  ].join('\n');

  const out = await generateObjectSafe(associationSchema, prompt);
  if (out === null || !Array.isArray(out.picks)) return null;
  const byName = new Map(candidates.map((c) => [c.fullName.toLowerCase(), c]));
  const picked: AssociationCandidate[] = [];
  for (const pick of out.picks) {
    const found = byName.get(pick.repo.trim().toLowerCase());
    if (found !== undefined && !picked.includes(found)) {
      // 把模型的理由挂到 description 前缀，前端卡片直接显示。
      picked.push({ ...found, description: `${pick.reason}｜${found.description ?? ''}` });
    }
  }
  return picked.length > 0 ? picked : null;
}
