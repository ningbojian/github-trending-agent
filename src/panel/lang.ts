/**
 * H5 界面语言：中文（默认）/ 英文。
 *
 * 只做两件事：把语言值规范化，以及给服务端渲染提供一句 `tx`。
 * 语言选择优先读设备 Cookie（切换后立即生效），其次读订阅偏好里的
 * `uiLang`（换设备也能跟上），最后回中文。
 */

export type UiLang = 'zh' | 'en';

/** 设备级语言 Cookie；和面板 token 的 session Cookie 分开。 */
export const UI_LANG_COOKIE = 'pulse_lang';

export function normalizeUiLang(value: unknown): UiLang | null {
  return value === 'en' ? 'en' : value === 'zh' ? 'zh' : null;
}

/** 服务端渲染取词：中文在前、英文在后，调用点保持可读。 */
export function tx(lang: UiLang, zh: string, en: string): string {
  return lang === 'en' ? en : zh;
}

/** 一年有效；HttpOnly 由服务端读取，前端不需要碰它。 */
export function uiLangCookie(lang: UiLang): string {
  return `${UI_LANG_COOKIE}=${lang}; Path=/; Max-Age=31536000; SameSite=Lax; HttpOnly`;
}

/** `<html lang>` 的取值：英文页面写 en，中文写 zh-CN。 */
export function htmlLang(lang: UiLang): string {
  return lang === 'en' ? 'en' : 'zh-CN';
}

/** 方向 key → 英文标签。中文标签仍以 DIRECTIONS 为准。 */
export const DIRECTION_LABELS_EN: Record<string, string> = {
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
