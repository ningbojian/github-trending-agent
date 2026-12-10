import { describe, expect, it } from 'vitest';
import { renderAppPage, renderMessagePage } from '../src/panel/pixel-page';
/**
 * 公开附属页的像素页壳：回执文案必须转义，页面必须是浅色纸感，
 * 不再把用户带回已删除的深色玻璃主题。
 */
describe('pixel-page', () => {
  it('message page escapes the message and keeps the tone class', () => {
    const html = renderMessagePage({
      title: '链接无效',
      message: '<script>alert(1)</script>',
      tone: 'err',
    });
    expect(html).toContain('p-banner err');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(html).not.toContain('<script>alert(1)</script>');
    expect(html).toContain('链接无效');
  });
  it('renders the subtitle and the wide shell for internal dashboards', () => {
    const html = renderAppPage({
      title: '度量看板',
      subtitle: '最近 7 天',
      body: '<div class="p-table-wrap">x</div>',
      wide: true,
    });
    expect(html).toContain('px-wrap wide');
    expect(html).toContain('最近 7 天');
    expect(html).toContain('p-table-wrap');
    expect(html).toContain('data-brand="logo"');
  });
  it('uses the light pixel palette, not the glass dark page', () => {
    const html = renderAppPage({ title: 'x', body: '' });
    expect(html).toContain('--page:#FAFAF9');
    expect(html).not.toContain('backdrop-filter');
  });
});
