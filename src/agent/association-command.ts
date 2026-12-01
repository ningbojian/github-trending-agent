import type { NewsArticle } from '../shared/wecom-types.js';
import { NEWS_MAX_ARTICLES } from '../shared/news.js';
import { buildAssociations, type AssociationCandidate } from './association.js';
import { sendWeComNews, sendWeComText } from '../shared/wecom-api.js';
import type { InboundMessage } from '../wecom/router.js';

/**
 * 「机会」命令的新前端：基于用户 attention 的联想（同问题 × 不同解法）。
 *
 * 旧机会池代码全部保留不删——作为联想为空时的兜底（由调用方 handleOpportunities
 * 内部降级，见 router 的 dispatch）。本模块只负责"有 attention 信号时"的新路径。
 */

const EMPTY_REPLY =
  '还没摸索出你关注的方向——先点开几条推送、收藏几个仓库，我再帮你找「同一个问题的另一条路」。';

/** 字节截断：企微标题 ≤128 字节。 */
function clipTitle(text: string, maxBytes = 120): string {
  const bytes = Buffer.byteLength(text, 'utf8');
  if (bytes <= maxBytes) return text;
  let out = text;
  while (Buffer.byteLength(out, 'utf8') > maxBytes - 3) {
    out = Array.from(out).slice(0, -1).join('');
  }
  return `${out}…`;
}

/** 联想结果 → news 卡片：标题带主题与简短理由，第一张带 OG 图。 */
export function buildAssociationArticles(
  candidates: AssociationCandidate[],
): NewsArticle[] {
  return candidates.slice(0, NEWS_MAX_ARTICLES).map((item, index) => ({
    title: clipTitle(`${item.fullName}｜另一种做法·${item.matchedTheme}`),
    ...(item.description ? { description: item.description.slice(0, 100) } : {}),
    url: item.htmlUrl,
    ...(index === 0
      ? { picurl: `https://opengraph.githubassets.com/1/${item.fullName}` }
      : {}),
  }));
}

/** 命令入口：有 attention 信号就发联想卡片；没有就返回 false 让旧机会兜底。 */
export async function handleAssociation(
  msg: InboundMessage,
): Promise<boolean> {
  try {
    const candidates = await buildAssociations(msg.fromUserName, { limit: 3 });
    if (candidates.length === 0) {
      await sendWeComText(msg.fromUserName, EMPTY_REPLY);
      return true;
    }
    await sendWeComNews(msg.fromUserName, buildAssociationArticles(candidates));
    return true;
  } catch (err) {
    console.error('[association] failed, falling back to opportunities:', err);
    return false; // 降级：交给旧机会 handler
  }
}
