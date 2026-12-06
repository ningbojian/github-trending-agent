import type { NewsArticle } from '../shared/wecom-types.js';
import { NEWS_MAX_ARTICLES } from '../shared/news.js';
import { buildAssociations, type AssociationCandidate } from './association.js';
import { sendWeComNews, sendWeComText } from '../shared/wecom-api.js';
import type { InboundMessage } from '../wecom/router.js';
import { parseInterest, setPending } from './pending.js';

/**
 * 「机会」命令的新前端：基于用户 attention 的联想（相关且未知）。
 *
 * 旧机会池代码全部保留不删——作为联想为空时的兜底（由调用方 handleOpportunities
 * 内部降级，见 router 的 dispatch）。本模块只负责"有 attention 信号时"的新路径。
 */

const ASK_INTEREST_REPLY =
  '还没摸索出你关注的方向——直接告诉我你在关注什么（比如「Agent 记忆」「前端工具」），或者先点开几条推送、收藏几个仓库，我再帮你找相关的项目。';

const UNRECOGNIZED_REPLY =
  '没认出这个方向，换个说法试试——比如「Agent」「数据库」「图像」，或者直接点开几条推送、收藏几个仓库。';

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
  return candidates.slice(0, NEWS_MAX_ARTICLES).map((item, index) => {
    // 优先中文简介：机会卡是中文产品，仓库原始描述是英文时只作兜底。
    const description = item.summaryZh ?? item.description;
    return {
      title: clipTitle(`${item.fullName}｜相关·${item.matchedTheme}`),
      ...(description ? { description: description.slice(0, 100) } : {}),
      url: item.htmlUrl,
      ...(index === 0
        ? { picurl: `https://opengraph.githubassets.com/1/${item.fullName}` }
        : {}),
    };
  });
}

/**
 * 命令入口：有 attention 信号就发联想卡片；没有就反问一个关注方向（单槽 pending）。
 * 返回 false 只在真正出错时——交给旧机会 handler 兜底。
 */
export async function handleAssociation(
  msg: InboundMessage,
): Promise<boolean> {
  try {
    const candidates = await buildAssociations(msg.fromUserName, { limit: 3 });
    if (candidates.length === 0) {
      await sendWeComText(msg.fromUserName, ASK_INTEREST_REPLY);
      await setPending(msg.fromUserName, { kind: 'interest', at: new Date().toISOString() });
      return true;
    }
    await sendWeComNews(msg.fromUserName, buildAssociationArticles(candidates));
    return true;
  } catch (err) {
    console.error('[association] failed, falling back to opportunities:', err);
    return false; // 降级：交给旧机会 handler
  }
}

/**
 * 消费「interest」待办：把用户回答解析成主题词，直接发联想卡片。
 * 认不出来就明确提示重说——绝不静默丢弃（见 directions.ts 的约束）。
 */
export async function handleInterestReply(
  msg: InboundMessage,
  text: string,
): Promise<void> {
  const themes = parseInterest(text);
  if (themes.length === 0) {
    await sendWeComText(msg.fromUserName, UNRECOGNIZED_REPLY);
    return;
  }
  const candidates = await buildAssociations(msg.fromUserName, {
    limit: 3,
    extraThemes: themes,
  });
  if (candidates.length === 0) {
    await sendWeComText(msg.fromUserName, UNRECOGNIZED_REPLY);
    return;
  }
  await sendWeComNews(msg.fromUserName, buildAssociationArticles(candidates));
}
