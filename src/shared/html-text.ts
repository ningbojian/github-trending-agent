import { parse } from 'node-html-parser';

/**
 * 社区故事文本的清洗：Hacker News 的 story_text 是 HTML，直接入库会在面板里
 * 露出 `<a href="...">`、`&#x2F;` 之类的标签和实体。入库前与渲染前都过一遍，
 * 历史数据也能立刻恢复成纯文本。
 */

/** 块级闭合标签和换行标签在转纯文本时补一个空格，避免相邻段落粘成一个词。 */
const BLOCK_BREAK = /<\/?(?:p|div|li|ul|ol|h[1-6]|blockquote|pre|tr|table)\b[^>]*>|<br\s*\/?>/gi;
const SCRIPT_OR_STYLE = /<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi;

/** HTML → 单行纯文本：去标签、解实体、折叠空白。 */
export function htmlToText(raw: string): string {
  if (!raw) return '';
  const input = raw.replace(SCRIPT_OR_STYLE, ' ').replace(BLOCK_BREAK, ' ');
  return parse(input, { comment: false }).textContent.replace(/\s+/g, ' ').trim();
}

/** 只由 URL / 空白组成的内容不算摘要（HN 有些贴的 story_text 只有一个链接）。 */
function isUrlOnly(text: string): boolean {
  return /^(?:(?:https?:\/\/|www\.)\S+\s*)+$/i.test(text);
}

/**
 * 故事摘要清洗 + 截断。空串、纯链接都返回 null——没有正文时让翻译提示词
 * 按标题生成中文说明，而不是把一条裸链接当摘要展示。
 */
export function cleanStoryDescription(raw: unknown, maxLength = 280): string | null {
  if (typeof raw !== 'string') return null;
  const text = htmlToText(raw);
  if (text === '' || isUrlOnly(text)) return null;
  return Array.from(text).slice(0, maxLength).join('');
}
