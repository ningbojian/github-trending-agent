import { describe, expect, it } from 'vitest';
import { escapeLike } from '../src/db/like.js';

describe('escapeLike — 按 userid 取 KV 前缀时的 LIKE 转义', () => {
  it('转义下划线：a_b 不能匹配 axb', () => {
    expect(escapeLike('a_b')).toBe('a\\_b');
  });

  it('转义百分号', () => {
    expect(escapeLike('a%b')).toBe('a\\%b');
  });

  it('先转义反斜杠本身，避免二次转义', () => {
    expect(escapeLike('a\\b')).toBe('a\\\\b');
  });

  it('普通企微 userid 保持不变', () => {
    expect(escapeLike('zhangsan@corp')).toBe('zhangsan@corp');
    expect(escapeLike('li-si.01')).toBe('li-si.01');
  });
});
