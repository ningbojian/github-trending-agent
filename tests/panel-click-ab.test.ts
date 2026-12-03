import { describe, expect, it, vi } from 'vitest';

const hoisted = vi.hoisted(() => ({
  db: vi.fn(() => ({})),
}));

vi.mock('../src/db/client', () => ({ db: hoisted.db }));

import { renderJsRedirect } from '../src/panel/click.js';

describe('A/B mode=js 跳转页（纯函数）', () => {
  it('含 meta refresh + JS 跳转 + 手动链接，三处目标一致', () => {
    const html = renderJsRedirect('https://github.com/owner/repo', 'owner/repo');
    expect(html).toContain('http-equiv="refresh"');
    expect(html).toContain('0;url=https://github.com/owner/repo');
    expect(html).toContain('location.replace("https://github.com/owner/repo")');
    expect(html).toContain('href="https://github.com/owner/repo"');
  });

  it('含中文标题与兜底提示', () => {
    const html = renderJsRedirect('https://github.com/owner/repo', 'owner/repo');
    expect(html).toContain('正在打开');
    expect(html).toContain('如果没有自动跳转');
  });

  it('对 repo 里的特殊字符做 HTML 转义（防注入）', () => {
    const html = renderJsRedirect('https://github.com/a/b', 'a/b"><script>evil()</script>');
    // 注入的 repo 只能作为转义后的文本出现，不能生成第二个可执行 script
    expect(html).toContain('&lt;script>evil()&lt;/script>');
    expect(html).not.toContain('<script>evil()');
    // 页面自带的跳转脚本仍在
    expect(html).toContain('location.replace("https://github.com/a/b")');
  });
});
