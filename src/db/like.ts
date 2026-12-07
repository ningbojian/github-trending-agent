/**
 * LIKE 模式转义。
 *
 * key 前缀查询是「按 userid 取自己那几行」，不是模糊搜索：userid 里的
 * `_` / `%` / `\` 必须当普通字符。企业微信 UserID 允许 `_`，不转义时
 * `a_b` 会匹配到 `axb` 的 key，直接跨用户读到别人的归档/简报/领取记录。
 *
 * PostgreSQL 的 LIKE 默认转义符是反斜杠，所以这里用反斜杠转义即可；
 * 顺序必须先转义反斜杠本身，再转义通配符。
 */
export function escapeLike(value: string): string {
  return value.replace(/[\\%_]/g, (char) => `\\${char}`);
}
