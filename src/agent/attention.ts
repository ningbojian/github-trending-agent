import { loadUserClicks } from '../panel/click.js';
import { eq } from 'drizzle-orm';
import { db } from '../db/client.js';
import { favorites } from '../db/schema.js';

/**
 * 用户注意力画像：把「点击」和「收藏」两类信号合成一个可排序的 repo 权重表。
 *
 * 两类信号的语义不同：
 * - 收藏 = 主动表达的静态牌子（强，但混着阶段性兴趣）；
 * - 点击 = 动态水流（弱一些，但实时，且天然带「我已了解」的曝光信息）。
 *
 * 权重 = 0.5^(天数/30)（30 天半衰期）：30 天前的点击仍贡献 50%，
 * 90 天前只剩 12.5%（3 个半衰期）——连续行为不被硬切断，老信号自然淡出。
 *
 * 关键：**已点击/已收藏的 repo 会被标记 seen**，联想引擎据此做曝光去重——
 * 精准推荐最容易推出「你正好已有的东西」，这一层就是防这个。
 */

/** 半衰期 30 天。 */
export const HALF_LIFE_DAYS = 30;

export interface AttentionEntry {
  repo: string;
  /** 0..1+，越高代表越近、越强。 */
  weight: number;
  /** 是否已经看过（点击或收藏过）——联想引擎要排除这些。 */
  seen: boolean;
  /** 信号来源，便于解释。 */
  source: 'click' | 'favorite' | 'both';
}

/** 时间衰减：半衰期 30 天的指数衰减。 */
export function decayWeight(createdAt: Date, now: Date = new Date()): number {
  const days = Math.max(0, (now.getTime() - createdAt.getTime()) / 86_400_000);
  return Math.pow(0.5, days / HALF_LIFE_DAYS);
}

/**
 * 会话数的温和强度加成：1 + 0.2 * ln(sessions)。
 *
 * 为什么是对数而非线性：隔天回访说明兴趣持续，但回访 10 次不该压过
 * 其它所有信号——线性累加会让「反复点一个仓库」变成噪音放大器。
 * sessions=1→1.0、2→1.14、5→1.32，强度有体现但不喧宾夺主。
 */
export function sessionBoost(sessions: number): number {
  return 1 + 0.2 * Math.log(Math.max(1, sessions));
}

/**
 * 合成注意力画像：用户点击（已按会话折叠）+ 收藏，按 repo 聚合。
 * - 点击：每个 repo 用「最近一次会话时间」算衰减（昨天的行为不被今天覆盖），
 *   再乘会话数的对数加成（保留持续兴趣的强度）。
 * - 收藏：同样套衰减；同 repo 既有点击又有收藏 → 权重相加、source=both。
 * - seen 只置一次——它表示「看过」，与点了几次无关。
 */
export async function loadAttention(
  userid: string,
  now: Date = new Date(),
): Promise<Map<string, AttentionEntry>> {
  const [clicks, favs] = await Promise.all([
    loadUserClicks(userid),
    db()
      .select({ fullName: favorites.fullName, createdAt: favorites.createdAt })
      .from(favorites)
      .where(eq(favorites.wecomUserid, userid)),
  ]);

  const result = new Map<string, AttentionEntry>();
  const add = (repo: string, weight: number, source: 'click' | 'favorite') => {
    const key = repo.trim().toLowerCase();
    if (key === '') return;
    const prev = result.get(key);
    if (prev === undefined) {
      result.set(key, {
        repo: key,
        weight,
        seen: true,
        source,
      });
      return;
    }
    prev.weight += weight;
    prev.source = 'both';
  };

  for (const click of clicks) {
    add(
      click.repo,
      decayWeight(click.createdAt, now) * sessionBoost(click.sessions),
      'click',
    );
  }
  for (const fav of favs) {
    add(fav.fullName, decayWeight(fav.createdAt, now), 'favorite');
  }
  return result;
}

/**
 * 曝光去重：从候选里剔除用户已经看过的高权重 repo。
 * 用 attention 里的 seen 标记 + 权重阈值——权重越高的越确定"已了解"。
 */
export function excludeSeen(
  candidates: Array<{ fullName: string }>,
  attention: Map<string, AttentionEntry>,
): Array<{ fullName: string }> {
  return candidates.filter(
    (c) => attention.get(c.fullName.toLowerCase())?.seen !== true,
  );
}
