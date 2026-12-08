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
