import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const state = vi.hoisted(() => ({
  accepting: true,
  emailReady: true,
  joinQrUrl: null as string | null,
}));

vi.mock('../src/wecom/capacity', () => ({
  isWeComAccepting: async () => state.accepting,
}));

vi.mock('../src/wecom/join-qr', () => ({
  getJoinQrUrl: async () => state.joinQrUrl,
}));

vi.mock('../src/email/send', () => ({
  emailConfigured: () => state.emailReady,
}));

import handler, { renderJoinPage } from '../api/join';
import { BRAND } from '../src/brand';

interface MockRes {
  statusCode: number;
  headers: Record<string, string>;
  body: string;
  status(code: number): MockRes;
  setHeader(name: string, value: string): MockRes;
  send(body: string | Buffer): MockRes;
}

function mockRes(): MockRes {
  return {
    statusCode: 0,
    headers: {},
    body: '',
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    setHeader(name: string, value: string) {
      this.headers[name] = value;
      return this;
    },
    send(body: string | Buffer) {
      this.body = Buffer.isBuffer(body) ? body.toString('latin1') : body;
      return this;
    },
  };
}

const WECOM_TITLE = '在微信里每天收简报、随时提问';
const EMAIL_TITLE = '只想收邮件？';

beforeEach(() => {
  state.accepting = true;
  state.emailReady = true;
  state.joinQrUrl = null;
  delete process.env.WECOM_JOIN_QR_URL;
  delete process.env.WECOM_PLUGIN_QR_URL;
  delete process.env.WECOM_APP_NAME;
});

afterEach(() => {
  delete process.env.WECOM_JOIN_QR_URL;
  delete process.env.WECOM_PLUGIN_QR_URL;
  delete process.env.WECOM_APP_NAME;
});

describe('renderJoinPage', () => {
  it('puts WeCom first with the 推荐 badge while accepting', () => {
    const html = renderJoinPage({
      accepting: true,
      emailReady: true,
      appName: 'Pulse',
    });
    expect(html.indexOf(WECOM_TITLE)).toBeGreaterThan(-1);
    expect(html.indexOf(WECOM_TITLE)).toBeLessThan(html.indexOf(EMAIL_TITLE));
    // 推荐标记只出现一次，且位于企微卡（在邮箱卡标题之前）。
    expect(html.split('推荐').length - 1).toBe(1);
    expect(html.indexOf('推荐')).toBeLessThan(html.indexOf(EMAIL_TITLE));
  });

  it('keeps the email entry visible whether or not WeCom is accepting', () => {
    const accepting = renderJoinPage({
      accepting: true,
      emailReady: true,
      appName: 'Pulse',
    });
    expect(accepting).toContain('/api/subscribe');
    expect(accepting).toContain('用邮箱订阅');
    expect(accepting).not.toContain('企微名额已满');

    const full = renderJoinPage({
      accepting: false,
      emailReady: true,
      appName: 'Pulse',
    });
    expect(full).toContain('/api/subscribe');
    expect(full).toContain('企微名额已满，暂不开放；邮箱订阅照常。');
  });

  it('promotes email and marks WeCom as full when capacity is exhausted', () => {
    const html = renderJoinPage({
      accepting: false,
      emailReady: true,
      appName: 'Pulse',
    });
    expect(html.indexOf(EMAIL_TITLE)).toBeLessThan(html.indexOf(WECOM_TITLE));
    expect(html).toContain('企微名额已满，暂不开放；邮箱订阅照常。');
    expect(html.split('推荐').length - 1).toBe(1);
    expect(html.indexOf('推荐')).toBeLessThan(html.indexOf(WECOM_TITLE));
  });

  it('degrades the email card when Resend is not configured yet', () => {
    const html = renderJoinPage({
      accepting: true,
      emailReady: false,
      appName: 'Pulse',
    });
    expect(html).toContain('邮箱订阅即将开放');
    // 企微卡的兜底文案里含有「用邮箱订阅」这几个字，所以按按钮锚点断言而不是按文案。
    expect(html).not.toContain('href="/api/subscribe"');
  });

  it('lists advantages only（不贬低任何一方，不提企业微信下载）', () => {
    const html = renderJoinPage({
      accepting: true,
      emailReady: true,
      appName: 'Pulse',
    });
    expect(html).toContain('每天自动收到简报');
    expect(html).toContain('直接在微信里提问');
    expect(html).toContain('全程在微信内完成，无需下载企业微信');
    expect(html).toContain('不用加入企业，任何邮箱都行');
    expect(html).toContain('方便转发给同事');
  });

  it('renders the WeCom steps with the app name', () => {
    const html = renderJoinPage({
      accepting: true,
      emailReady: true,
      appName: '热榜助手',
      joinQrUrl: '/join.png',
      pluginQrUrl: '/plugin.png',
    });
    expect(html).toContain('扫码加入企业');
    expect(html).toContain('企业微信插件');
    expect(html).toContain('给「热榜助手」发一句「你好」');
  });

  it('labels each QR so users know which one to scan', () => {
    const html = renderJoinPage({
      accepting: true,
      emailReady: true,
      appName: 'Pulse',
      joinQrUrl: '/join.png',
      pluginQrUrl: '/plugin.png',
    });
    expect(html).toContain('alt="加入企业二维码"');
    expect(html).toContain('alt="微信插件二维码"');
  });

  it('never tells users to scan a QR that is not rendered', () => {
    // 没配二维码时旧版仍然写着「扫码加入企业」，下面却一片空白 —— 死路。
    const html = renderJoinPage({ accepting: true, emailReady: true, appName: 'Pulse' });
    expect(html).not.toContain('扫码加入企业');
    expect(html).not.toContain('<img');
    expect(html).toContain('向管理员索要企业邀请链接');
  });

  it('只配了一个二维码时，另一张不会留下空占位', () => {
    const html = renderJoinPage({
      accepting: true,
      emailReady: true,
      appName: 'Pulse',
      pluginQrUrl: '/plugin.png',
    });
    expect(html).toContain('src="/plugin.png"');
    expect(html).not.toContain('alt="加入企业二维码"');
  });

  it('escapes the app name', () => {
    const html = renderJoinPage({
      accepting: true,
      emailReady: true,
      appName: '<script>x</script>',
    });
    expect(html).not.toContain('<script>x</script>');
  });
  it('shares a real card：描述 + 绝对 og:image + 正文首图', () => {
    const html = renderJoinPage({
      accepting: true,
      emailReady: true,
      appName: 'Pulse',
      shareBaseUrl: 'https://ghtrending.cyou/',
    });
    expect(html).toContain(
      '<meta name="description" content="每天从 GitHub 热榜里挑几条值得看的项目',
    );
    expect(html).toContain(
      '<meta property="og:title" content="Pulse · 每天一份中文 GitHub 热榜简报">',
    );
    expect(html).toContain(
      '<meta property="og:url" content="https://ghtrending.cyou/api/join">',
    );
    expect(html).toContain(
      '<meta property="og:image" content="https://ghtrending.cyou/api/join?asset=avatar&amp;v=1">',
    );
    // 微信内置浏览器可能忽略 og：正文首图才是朋友圈封面的兜底
    expect(html).toContain(
      '<img class="buddy" src="https://ghtrending.cyou/api/join?asset=avatar&amp;v=1"',
    );
  });
  it('没有站点地址时只输出文字元信息，不写相对/假图片地址', () => {
    const html = renderJoinPage({ accepting: true, emailReady: true, appName: 'Pulse' });
    expect(html).toContain('<meta name="description"');
    expect(html).toContain('<meta property="og:title"');
    expect(html).not.toContain('property="og:image"');
    expect(html).not.toContain('<img class="buddy"');
  });

  it('uses the brand accent for the primary CTA（防止再次写死绿色）', () => {
    const html = renderJoinPage({
      accepting: true,
      emailReady: true,
      appName: 'Pulse',
    });
    // 新落地页用像素风主题：主 CTA 是深墨底（--ink），不是写死的绿色
    expect(html).toContain('--ink:#1a1c2c');
    expect(html).toContain('class="go"');
    expect(html).not.toContain(`background:${BRAND.colors.growth}`);
    expect(html).not.toContain(`background:${BRAND.colors.growthBg}`);
  });
});

describe('GET /api/join', () => {
  it('renders the page with QR images when the env is set', async () => {
    process.env.WECOM_JOIN_QR_URL = 'https://cdn.example.com/join.png';
    process.env.WECOM_PLUGIN_QR_URL = 'https://cdn.example.com/plugin.png';
    process.env.WECOM_APP_NAME = '热榜助手';
    const res = mockRes();

    await handler({ method: 'GET' }, res);

    expect(res.statusCode).toBe(200);
    expect(res.headers['content-type']).toContain('text/html');
    expect(res.body).toContain('src="https://cdn.example.com/join.png"');
    expect(res.body).toContain('src="https://cdn.example.com/plugin.png"');
    expect(res.body).toContain('给「热榜助手」发一句「你好」');
  });

  it('uses the freshly fetched join QR when no env override is set', async () => {
    state.joinQrUrl = 'https://wework.qpic.cn/fresh.png';
    const res = mockRes();
    await handler({ method: 'GET' }, res);
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain('src="https://wework.qpic.cn/fresh.png"');
    // 插件码默认隐藏，不再渲染仓库里的过期图。
    expect(res.body).not.toContain('/docs/assets/wecom-plugin-qr.png');
  });

  it('allows a short CDN cache for the public page', async () => {
    const res = mockRes();
    await handler({ method: 'GET' }, res);
    expect(res.headers['cache-control']).toContain('public');
    expect(res.headers['cache-control']).toContain('s-maxage=60');
  });
  it('serves the share avatar as a real PNG from the function', async () => {
    const res = mockRes();
    await handler({ method: 'GET', query: { asset: 'avatar' } }, res);
    expect(res.headers['content-type']).toBe('image/png');
    expect(res.headers['cache-control']).toContain('immutable');
    // PNG 签名：PNG，证明不是把 HTML 当图片发出去。
    expect(res.body.startsWith('PNG')).toBe(true);
  });
  it('uses the request host for the share image when no site env is available', async () => {
    const res = mockRes();
    await handler({ method: 'GET', headers: { host: 'ghtrending.cyou' } }, res);
    // env 完整时可能走 PUBLIC_BASE_URL；只要图片是绝对地址即可
    expect(res.body).toMatch(
      /property="og:image" content="https?:\/\/[^"]+\/api\/join\?asset=avatar(?:&amp;|&)v=1"/,
    );
  });

  it('degrades to the admin-link copy when no QR is available', async () => {
    const res = mockRes();
    await handler({ method: 'GET' }, res);
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain('向管理员索要企业邀请链接');
    expect(res.body).not.toContain('/docs/assets/wecom-join-qr.png');
    expect(res.body).not.toContain('/docs/assets/wecom-plugin-qr.png');
  });

  it('falls back to the default app name', async () => {
    const res = mockRes();
    await handler({}, res);
    expect(res.statusCode).toBe(200);
    expect(res.body).toContain('给「Pulse」发一句「你好」');
  });

  it('reflects capacity state from the probe', async () => {
    state.accepting = false;
    const res = mockRes();
    await handler({ method: 'GET' }, res);
    expect(res.body).toContain('企微名额已满，暂不开放');
  });

  it('rejects non-GET with 405', async () => {
    const res = mockRes();
    await handler({ method: 'POST' }, res);
    expect(res.statusCode).toBe(405);
  });
});
