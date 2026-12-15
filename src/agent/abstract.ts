import { z } from 'zod';
import { generateObjectSafe, type GenerateOptions } from './llm.js';

/**
 * 每日简报开头的 Abstract：把当天榜单整合成一段 2–3 句的概览。
 *
 * - 快照构建（digest-snapshot）与快照不可用时的回退构建（digest）共用这一份
 *   提示词、截断口径与失败语义，避免两条路径写出两种风格。
 * - 一次小调用；任何失败返回 null —— 简报照常发送，绝不因为缺一段概览而丢列表。
 * - 上限按**码点**截断，不按字节：企微的 2048 字节限制由 assemble 统一兜底。
 */

/** Abstract 上限（按码点）。邮件版没有行数/字节硬限制，320 字约 4–5 行。 */
export const ABSTRACT_MAX_CHARS = 320;

const abstractSchema = z.object({ abstract: z.string() });

/** 可选调用预算：快照构建用它把可选字段（概览）限制在总时限内。 */
export interface AbstractCallOptions {
  deadlineMs?: number;
  callBudgetMs?: number;
  circuit?: { open: boolean };
}

/** 把构建预算折算成一次 generateObjectSafe 的选项；已超时/熔断返回 null。 */
function resolveAbstractCall(
  options: AbstractCallOptions,
  now: number = Date.now(),
): GenerateOptions | null {
  if (options.circuit?.open) return null;
  if (options.deadlineMs !== undefined && now >= options.deadlineMs) return null;
  const deadlines: number[] = [];
  if (options.deadlineMs !== undefined) deadlines.push(options.deadlineMs);
  if (options.callBudgetMs !== undefined && options.callBudgetMs > 0) {
    deadlines.push(now + options.callBudgetMs);
  }
  const out: GenerateOptions = {};
  if (deadlines.length > 0) out.deadlineMs = Math.min(...deadlines);
  if (options.circuit !== undefined) out.circuit = options.circuit;
  return out;
}

/** 参与概览的最小条目形状（仓库名 + 可选中文简介都由 summaries 提供）。 */
export interface AbstractSourceItem {
  fullName: string;
}

/** 按码点截断（不会把代理对切成半个字符），并去掉首尾空白。 */
export function truncateChars(text: string, max: number): string {
  const chars = Array.from(text.trim());
  return chars.length <= max ? chars.join('') : chars.slice(0, max).join('');
}

/**
 * 概览提示词：只要求概括共同主题/方向，**不逐个列举仓库**——
 * 列表紧跟在这一段后面，逐条复述会让第一屏变成两份榜单。
 *
 * 有前几日的概览就一并给模型（否则它只能在结尾写「列表未提供前几日数据，
 * 无法核对变化」）。同时明确禁止重复和免责声明。
 */
export function buildAbstractPrompt(
  items: AbstractSourceItem[],
  summaries: Map<string, string>,
  previousAbstracts: string[] = [],
): string {
  const lines = items.map((item) => {
    const zh = summaries.get(item.fullName)?.trim();
    return `- ${item.fullName}${zh ? `：${zh}` : ''}`;
  });
  const hasHistory = previousAbstracts.length > 0;
  return [
    `下面是今天 GitHub 热榜的仓库列表。请写 3 到 4 句话、不超过 ${ABSTRACT_MAX_CHARS} 个汉字的今日概览：`,
    '1. 概括共同主题或方向，可以点名 2–3 个代表仓库作为证据，但不要逐个列举；',
    hasHistory
      ? '2. 说清楚这些项目在集中解决什么问题，并对比前几日的方向变化（只讲变化，不要复述旧内容）；'
      : '2. 说清楚这些项目在集中解决什么问题；',
    '3. 每句话讲一个不同的方面，不要重复同一句话或同义反复；',
    '4. 不要写「列表未提供前几日数据」「无法核对变化」这类免责声明；没有历史就只写今天；',
    '5. 只使用列表里的事实，不编造；语气客观中性，不用营销词、不用 emoji；',
    '6. 以 JSON 输出：{"abstract":"..."}。',
    ...(hasHistory
      ? ['', '前几日概览（只用于对比，不要复述）：', ...previousAbstracts.map((text) => `- ${text}`)]
      : []),
    '',
    '仓库列表：',
    ...lines,
  ].join('\n');
}

/** 去掉模型偶尔逐字重复的句子（保留首次出现的顺序）。 */
export function dedupeSentences(text: string): string {
  const parts = text.match(/[^。！？!?]+[。！？!?]?/gu) ?? [];
  const seen = new Set<string>();
  const kept: string[] = [];
  for (const part of parts) {
    const sentence = part.trim();
    if (sentence === '') continue;
    const key = sentence.replace(/\s+/g, '');
    if (seen.has(key)) continue;
    seen.add(key);
    kept.push(sentence);
  }
  return kept.join('');
}

/**
 * 生成概览；空列表 / 模型失败 / 空白结果一律返回 null。
 * 空列表这一条尤其重要：没有可概括的内容时不该发起调用。
 */
export async function loadAbstractSafe(
  items: AbstractSourceItem[],
  summaries: Map<string, string>,
  previousAbstracts: string[] = [],
  options: AbstractCallOptions = {},
): Promise<string | null> {
  if (items.length === 0) {
    return null;
  }
  const call = resolveAbstractCall(options);
  if (call === null) return null;
  try {
    const prompt = buildAbstractPrompt(items, summaries, previousAbstracts);
    const out =
      call.deadlineMs !== undefined || call.circuit !== undefined
        ? await generateObjectSafe(abstractSchema, prompt, undefined, call)
        : await generateObjectSafe(abstractSchema, prompt);
    const text = dedupeSentences(out?.abstract?.trim() ?? '');
    if (!text) return null;
    return truncateChars(text, ABSTRACT_MAX_CHARS);
  } catch {
    return null;
  }
}
