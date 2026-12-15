import { beforeEach, describe, expect, it, vi } from 'vitest';

const hoisted = vi.hoisted(() => ({
  archives: [] as Array<{ date: string; candidates: Array<Record<string, unknown>> }>,
  sent: [] as Array<{ date: string; items: Array<Record<string, unknown>> }>,
  shuffleLeft: 3,
  observation: null as null | { date: string; message: string; messageEn?: string | null; fresh: boolean },
  reads: [] as Array<{
    source: 'hackernews' | 'lobsters';
    title: string;
    titleZh?: string;
    abstract?: string | null;
    abstractZh?: string;
    url: string;
    discussionUrl: string;
    score: number;
    comments: number;
    daysSeen: number;
  }>,
  preferences: { topics: [] as string[] },
  bound: true,
  expired: false,
  feedback: new Map<string, 'like' | 'dislike'>(),
}));

vi.mock('../src/config', () => ({
  env: { TOKEN_ENCRYPT_KEY: 'test-key-for-mobile-clicks' },
}));

// 收藏页要看绑定状态：未绑定/过期时显示绑定按钮或提示条。
vi.mock('../src/github/stars.js', () => ({
  loadBindingAuth: vi.fn(async () =>
    hoisted.expired
      ? { kind: 'expired' }
      : hoisted.bound
        ? { kind: 'ok', token: 'gho_test' }
        : { kind: 'unbound' },
  ),
}));
vi.mock('../src/github/oauth.js', () => ({
  buildAuthorizeUrl: vi.fn(async () => 'https://github.com/login/oauth/authorize?client_id=t&state=n'),
}));

vi.mock('../src/agent/association-archive', () => ({
  readAssociationArchives: vi.fn(async () => hoisted.archives),
  ASSOCIATION_ARCHIVE_DAYS: 14,
}));
// 首屏空态会读订阅偏好（已选方向）——测试里不碰真实 DB。
vi.mock('../src/agent/subscription-store', () => ({
  readSubscription: vi.fn(async () => ({ active: true, preferences: hoisted.preferences })),
}));
vi.mock('../src/agent/sent-digest', () => ({
  readSentDigests: vi.fn(async () => hoisted.sent),
}));
vi.mock('../src/panel/opportunity-shuffle.js', () => ({
  readShuffleGate: vi.fn(async () => ({ ok: true, waitSec: 0, left: hoisted.shuffleLeft, reason: 'ok' })),
  takeShuffle: vi.fn(async () => ({ ok: true, waitSec: 0, left: hoisted.shuffleLeft, reason: 'ok' })),
}));
// 塔罗按固定牌面注入：页面渲染不碰数据库；牌库本身在 tests/tarot-draw.test.ts 里测。
vi.mock('../src/tarot/draw', () => ({
  TAROT_SLOTS: 3,
  ensureDailyDraw: vi.fn(async () => ({
    date: '2026-12-10',
    cards: [
      {
        id: 17,
        reversed: false,
        question: '今天有没有一个人帮了你一个小忙，你没说谢谢？',
        good: '补一句谢谢',
        bad: '理所当然',
      },
      {
        id: 3,
        reversed: true,
        question: '今天有没有一件事，你放下了自己的事？',
        good: '先做自己的',
        bad: '有求必应',
      },
      {
        id: 4,
        reversed: false,
        question: '今天有没有一个 App，你给了位置但不知道它拿去干嘛？',
        good: '查一次权限',
        bad: '点同意',
      },
    ],
    flipped: [0],
  })),
  readTarotCollection: vi.fn(async () => ({ ids: [17, 3] })),
}));
// 成长也按固定状态注入：「我的」首屏只渲染，不读 KV。
vi.mock('../src/panel/growth', () => ({
  readGrowth: vi.fn(async () => ({
    days: 3,
    level: 2,
    name: '小苗',
    nameEn: 'Sprout',
    toNext: 1,
    nextName: '开花',
    nextNameEn: 'Bloom',
    pct: 50,
  })),
}));
vi.mock('../src/panel/mobile-data', () => ({
  TRENDING_PAGE_SIZE: 10,
  favoriteNames: vi.fn(async () => new Set<string>()),
  mobileArchiveSummaries: vi.fn(async () => new Map<string, string>()),
  translateArchiveSummaries: vi.fn(async () => {}),
  enrichSentDigests: vi.fn(
    async (digests: Array<{ date: string; items: Array<Record<string, unknown>> }>) => ({
      digests,
      translate: [],
    }),
  ),
  mobileTrending: vi.fn(async () => ({
    items: [
      { fullName: 'hot/repo', description: '热榜项目', descriptionEn: 'A hot project', stars: 100, starsDelta: 1200, isNew: true, htmlUrl: 'https://github.com/hot/repo', language: 'TypeScript' },
    ],
    date: '2026-12-03',
    fresh: true,
  })),
  mobileObservation: vi.fn(async () => hoisted.observation),
  mobileWeeklyReads: vi.fn(async () => hoisted.reads),
  mobileFeedback: vi.fn(async () => hoisted.feedback),
  backfillFavoriteMeta: vi.fn(
    async (_names: string[], _token?: string) =>
      new Map<
        string,
        { fullName: string; description: string | null; language: string | null; stars: number }
      >(),
  ),
  ensureRepoMeta: vi.fn(async () => {}),
  mobileFavorites: vi.fn(async () => ({
    items: [
      { fullName: 'fav/repo', description: '收藏项目', descriptionEn: 'A saved project', stars: 200, htmlUrl: 'https://github.com/fav/repo', language: 'Go' },
    ],
    total: 1,
    page: 1,
    pages: 1,
  })),
  mobileAccount: vi.fn(async () => ({
    active: true, digestCount: 5, opportunityCount: 3, pushTime: '09:00', intervalDays: 1, tracked: 3,
    trackedItems: [{ identifier: 'o/r', displayName: 'o/r' }],
    topics: ['agent'], languages: ['Rust'], keywords: ['llm'],
    taste: {
      likes: 2, dislikes: 1, favorites: 1,
      topics: [{ name: 'agent', weight: 2 }],
      languages: [{ name: 'rust', weight: 1 }],
      suppressed: [],
    },
    facts: ['喜欢 Rust'], factLimit: 10, setKeyToken: 'sk-token',
    llm: { custom: true, model: 'deepseek-chat' },
  })),
}));

import { shanghaiToday } from '../src/agent/time.js';
import { renderMobilePanel, renderMobilePanelAsync, setKeyView } from '../src/panel/mobile-view.js';

const CAND = {
  fullName: 'o/r',
  description: '一个测试仓库',
  stars: 42000,
  htmlUrl: 'https://github.com/o/r',
  matchedTheme: 'agent',
  score: 1,
};

describe('移动端面板', () => {
  // 每个用例从干净状态开始：夹具是模块级共享对象，漏掉一个就会串到下一个用例
  beforeEach(() => {
    hoisted.archives = [];
    hoisted.sent = [];
    hoisted.observation = null;
    hoisted.reads = [];
    hoisted.preferences = { topics: [] };
    hoisted.shuffleLeft = 3;
    hoisted.bound = true;
    hoisted.expired = false;
    hoisted.feedback = new Map();
  });

  it('4 个 Tab，当前 Tab 高亮，底部工具栏样式', () => {
    const html = renderMobilePanel('u1', 'tok', 'opportunity', '');
    for (const label of ['机会', '热榜', '收藏', '我的']) expect(html).toContain(label);
    expect(html).toContain('tab=opportunity');
    expect(html).toContain('class="tab on"');
    expect(html).toContain('position:fixed;bottom:0');
    expect(html).toContain('-4px 4px 0 var(--ink)');
  });

  it('没有顶部状态栏、没有标题', () => {
    const html = renderMobilePanel('u1', 'tok', 'opportunity', '');
    expect(html).not.toContain('class="status"');
    expect(html).not.toContain('▮▮▮');
    expect(html).not.toContain('机会 · 脉冲');
  });

  it('机会页顶部是今日塔罗：三张牌，翻开的一张显示牌面与阅读', async () => {
    hoisted.archives = [{ date: shanghaiToday(), candidates: [CAND] }];
    const html = await renderMobilePanelAsync('u1', 'tok', 'opportunity', 'https://ghtrending.cyou');
    expect(html).toContain('今日塔罗');
    expect(html).toContain('data-tarot-slot="0"');
    expect(html).toContain('data-tarot-slot="2"');
    // 固定夹具里第一张（星星）已翻开；另两张还是牌背
    expect(html).toContain('星星 · 正位');
    expect(html).toContain('补一句谢谢');
    expect(html).toContain('分享这张');
    // 翻开的牌面有像素画，且画与这张牌（星星）对应
    expect(html).toContain('<span class="tc-art">');
    expect(html).toContain('class="tarot-art"');
    expect(html).toContain('data-art="&lt;rect');
    expect(html).toContain('data-reversed="0"');
    // 分享走底部浮层：先看图，再长按保存或直接分享
    expect(html).toContain('id="tarot-sheet"');
    expect(html).toContain('长按图片保存到手机');
    // 分享图二维码指向公开入口，不指向个人 token 链接
    expect(html).toContain('data-qr-path=');
    expect(html).toContain('/api/join?from=tarot');
    // 三个隐藏视角不写进页面
    expect(html).not.toContain('今天的世界');
    expect(html).not.toContain('视角');
    expect(html).not.toContain('逆位');
    // 塔罗是顶部第一块，但机会仍在同一页
    expect(html.indexOf('今日塔罗')).toBeLessThan(html.indexOf('class="daylabel"'));
  });

  it('我的页顶部是身份 + 成长卡，下面才是 22 格集卡；机会页不占版面', async () => {
    const account = await renderMobilePanelAsync('u1', 'tok', 'account', 'https://ghtrending.cyou');
    expect(account).toContain('class="acct-hero"');
    expect(account).toContain('我的 Pulse');
    expect(account).toContain('连续 3 天');
    expect(account).toContain('再 1 天到开花');
    expect(account).toContain('class="growth-bar"');
    expect(account).toContain('我的塔罗');
    expect(account).toContain('已解锁 2 / 22');
    expect(account).toContain('已收集：星星、女皇');
    expect((account.match(/mini got/g) ?? []).length).toBe(2);
    expect((account.match(/mini locked/g) ?? []).length).toBe(20);
    expect(account.indexOf('我的 Pulse')).toBeLessThan(account.indexOf('我的塔罗'));

    const opportunity = await renderMobilePanelAsync('u1', 'tok', 'opportunity', 'https://ghtrending.cyou');
    expect(opportunity).not.toContain('id="tarot-book"');
    expect(opportunity).not.toContain('我的塔罗');
  });

  it('还没来过时成长卡提示打开简报，而不是塔罗', async () => {
    const growth = await import('../src/panel/growth');
    vi.mocked(growth.readGrowth).mockResolvedValueOnce({
      days: 0,
      level: 1,
      name: '种子',
      nameEn: 'Seed',
      toNext: 2,
      nextName: '小苗',
      nextNameEn: 'Sprout',
      pct: 0,
    });
    const account = await renderMobilePanelAsync('u1', 'tok', 'account', 'https://ghtrending.cyou');
    expect(account).toContain('打开简报，开始第一天');
    expect(account).toContain('从种子开始');
  });

  it('塔罗脚本语法合法（翻牌与分享图都在）', async () => {
    hoisted.archives = [{ date: shanghaiToday(), candidates: [CAND] }];
    const html = await renderMobilePanelAsync('u1', 'tok', 'opportunity', 'https://ghtrending.cyou');
    const scripts = html.match(/<script>[\s\S]*?<\/script>/g) ?? [];
    const mine = scripts.filter((s) => s.includes('action=tarot-flip'));
    expect(mine.length).toBe(1);
    expect(() => new Function(mine[0]!.replace(/<\/?script>/g, ''))).not.toThrow();
    expect(mine[0]).toContain('data-tarot-share');
    expect(mine[0]).toContain('navigator.canShare');
    // 分享图走浅色像素纸面：浅底、墨线硬阴影、整数倍像素画，不用夜空渐变和金色描边
    expect(mine[0]).toContain("PAGE='#FAFAF9'");
    expect(mine[0]).toContain("CARD='#FFFDF4'");
    expect(mine[0]).toContain('scale(16)');
    expect(mine[0]).not.toContain('linearGradient');
    expect(mine[0]).not.toContain('radialGradient');
    expect(mine[0]).not.toContain('url(#gold)');
    expect(mine[0]).not.toContain('function star(');
  });

  it('语言开关与像素滚动条脚本语法合法', () => {
    const html = renderMobilePanel('u1', 'tok', 'trending', '');
    const scripts = html.match(/<script>[\s\S]*?<\/script>/g) ?? [];
    const mine = scripts.filter((s) => s.includes('syncReadScroll'));
    expect(mine.length).toBeGreaterThan(0);
    for (const script of mine) {
      expect(() => new Function(script.replace(/<\/?script>/g, ''))).not.toThrow();
    }
  });

  it('全局中英切换：四 Tab 文案一起切，「我的」页左右按钮切语言', async () => {
    hoisted.archives = [{ date: shanghaiToday(), candidates: [CAND] }];
    const zh = renderMobilePanel('u1', 'tok', 'opportunity', '');
    expect(zh).toContain('<html lang="zh-CN">');
    expect(zh).toContain('>机会<');
    expect(zh.match(/<a class="tab /g)?.length).toBe(4);
    expect(zh).not.toContain('lang-tab');

    const zhAccount = await renderMobilePanelAsync(
      'u1',
      'tok',
      'account',
      'https://ghtrending.cyou',
    );
    expect(zhAccount).toContain('tab=account&amp;lang=en');
    expect(zhAccount).toContain('<span class="lang-choice on" aria-current="true">中文</span>');
    expect(zhAccount).toContain('>语言<');

    const en = await renderMobilePanelAsync(
      'u1',
      'tok',
      'opportunity',
      'https://ghtrending.cyou',
      1,
      'en',
    );
    expect(en).toContain('<html lang="en">');
    expect(en.match(/<a class="tab /g)?.length).toBe(4);
    expect(en).not.toContain('lang-tab');
    expect(en).toContain('>For you<');
    expect(en).toContain('>Trending<');
    expect(en).toContain('>Saved<');
    expect(en).toContain('>Me<');
    expect(en).toContain('Daily Tarot');
    expect(en).toContain('Flip card 2');
    expect(en).toContain('Why:');
    expect(en).toContain('AI / Agents');
    expect(en).not.toContain('>今日塔罗<');
    expect(en).not.toContain('推荐理由：');

    const enAccount = await renderMobilePanelAsync(
      'u1',
      'tok',
      'account',
      'https://ghtrending.cyou',
      1,
      'en',
    );
    expect(enAccount).toContain('tab=account&amp;lang=zh');
    expect(enAccount).toContain('<span class="lang-choice on" aria-current="true">EN</span>');
    expect(enAccount).toContain('>Language<');
  });

  it('塔罗英文版：牌名、问题、宜忌都取英文库，且不夹中文', async () => {
    hoisted.archives = [{ date: shanghaiToday(), candidates: [CAND] }];
    const en = await renderMobilePanelAsync(
      'u1',
      'tok',
      'opportunity',
      'https://ghtrending.cyou',
      1,
      'en',
    );
    // 夹具第一张是 17 号星星、正位；中文问题里没有完整词槽值，按第一个英文值渲染。
    expect(en).toContain('The Star');
    expect(en).toContain('Upright');
    expect(en).toContain('Did someone bring you food today without a thank-you?');
    expect(en).toContain('Do · Say thanks now');
    expect(en).toContain('Avoid · Take it for granted');
    expect(en).not.toContain('补一句谢谢');
    expect(en).not.toContain('理所当然');
  });

  it('热榜/收藏/我的三页英文文案与英文内容', async () => {
    const trending = await renderMobilePanelAsync(
      'u1',
      'tok',
      'trending',
      'https://ghtrending.cyou',
      1,
      'en',
    );
    expect(trending).toContain('Today’s trending');
    expect(trending).toContain('A hot project');
    expect(trending).toContain('New today');
    expect(trending).not.toContain('今天新上榜');
    expect(trending).not.toContain('热榜项目');

    const favorites = await renderMobilePanelAsync(
      'u1',
      'tok',
      'favorites',
      'https://ghtrending.cyou',
      1,
      'en',
    );
    expect(favorites).toContain('Saved · <span id="fav-total">1</span>');
    expect(favorites).toContain('A saved project');
    expect(favorites).not.toContain('收藏项目');

    const account = await renderMobilePanelAsync(
      'u1',
      'tok',
      'account',
      'https://ghtrending.cyou',
      1,
      'en',
    );
    expect(account).toContain('My Pulse');
    expect(account).toContain('3-day streak');
    expect(account).toContain('1 day to Bloom');
    expect(account).toContain('Daily 09:00 · 5 trending + 3 picks');
    expect(account).toContain('Push settings');
    expect(account).toContain('My taste');
    expect(account).toContain('Tracked repos');
    expect(account).toContain('AI model');
    expect(account).toContain('Share with friends');
    expect(account).not.toContain('我的 Pulse');
  });

  it('配置 AI Key 页英文版：推荐卡与表单一起切', () => {
    const en = setKeyView('sk', 'tok', 'zhipu', 'en');
    expect(en).toContain('<html lang="en">');
    expect(en).toContain('Zhipu GLM');
    expect(en).toContain('Free');
    expect(en).toContain('Get a key →');
    expect(en).toContain('Save and test');
    expect(en).toContain('← Back to Me');
    expect(en).not.toContain('智谱');
    expect(en).not.toContain('保存并试连');
  });

  it('分享卡片不再只有一个 Pulse：有说明、有公开图标', () => {    const html = renderMobilePanel('u1', 'tok', 'opportunity', '', 'https://ghtrending.cyou/');
    expect(html).toContain('<title>Pulse · 我的简报</title>');
    expect(html).toContain('<meta name="description" content="每天从 GitHub 热榜');
    expect(html).toContain(
      '<meta property="og:title" content="Pulse · 每天一份中文 GitHub 热榜简报">',
    );
    expect(html).toContain(
      '<meta property="og:image" content="https://ghtrending.cyou/api/join?asset=avatar&amp;v=1">',
    );
  });

  it('分享按钮写给朋友看，不把「我的简报」发出去', async () => {
    const html = await renderMobilePanelAsync('u1', 'tok', 'account', 'https://ghtrending.cyou');
    expect(html).toContain('shareTitle:"Pulse · 每天一份中文 GitHub 热榜简报"');
    expect(html).not.toContain('title:document.title');
    // 朋友圈封面兜底：正文里放一张真实 <img>，指向函数输出的头像而不是 404 的 /docs/assets
    expect(html).toContain('class="share-buddy"');
    expect(html).toContain('src="/api/join?asset=avatar&amp;v=1"');
  });

  it('每个 Tab 末尾都有可点击的 GitHub 像素猫', () => {
    for (const tab of ['opportunity', 'trending', 'favorites', 'account']) {
      const html = renderMobilePanel('u1', 'tok', tab, '');
      expect(html).toContain('ghcat-foot');
      expect(html).toContain('https://github.com/ningbojian/github-trending-agent');
    }
  });

  it('机会页按日期分组，今天的标签是「今天」，无接星星彩蛋', async () => {
    hoisted.archives = [
      { date: shanghaiToday(), candidates: [CAND] },
      // 换一个仓库：跨天去重后，同一仓库不会在两天各出现一次
      { date: '2026-12-02', candidates: [{ ...CAND, fullName: 'o/old' }] },
    ];
    const html = await renderMobilePanelAsync('u1', 'tok', 'opportunity', 'https://ghtrending.cyou');
    expect(html).toContain('今天');
    expect(html).toContain('2026-12-02');
    expect(html).not.toContain('egg-stage');
    expect(html).not.toContain('接住 5 颗星星');
  });

  it('无归档时给新用户三步引导，而不是一句空态', async () => {
    hoisted.archives = [];
    const html = await renderMobilePanelAsync('u1', 'tok', 'opportunity', 'https://ghtrending.cyou');
    expect(html).toContain('今天先做三件事');
    expect(html).toContain('选你关心的方向');
    expect(html).toContain('data-panel-action="save-topics"');
    expect(html).toContain('保存方向');
    // 12 个方向 chip 全在，且是多选 checkbox
    expect(html).toContain('name="topics" value="agent"');
    expect(html).toContain('value="frontend"');
    expect(html).toContain('type="checkbox"');
    // 首屏有真实内容：热榜前 3 条推荐行（同名 owner 会被省略）
    expect(html).toContain('class="rec-row"');
    expect(html).toContain('热榜项目');
    // 不强迫填表
    expect(html).toContain('先随便看看今天的榜');
    expect(html).not.toContain('还没有机会记录');
  });

  it('已选方向时首屏提示明天按方向找，并回显选中态', async () => {
    hoisted.archives = [];
    hoisted.preferences = { topics: ['agent'] };
    const html = await renderMobilePanelAsync('u1', 'tok', 'opportunity', 'https://ghtrending.cyou');
    expect(html).toContain('已记下，明天的机会按这些方向找');
    expect(html).toMatch(/value="agent" checked/);
  });

  it('热榜 / 收藏 / 我的 Tab 显示真实数据，无「迁移中」占位', async () => {
    const trending = await renderMobilePanelAsync('u1', 'tok', 'trending', 'https://ghtrending.cyou');
    expect(trending).toContain('今日热榜');
    expect(trending).toContain('近 7 天涨星聚合'); // 一行说清差异，不占空间
    expect(trending).toContain('hot/repo');
    // 热榜卡写上榜事实，而不是一个没有解释力的语言标签
    expect(trending).toContain('今天新上榜 · 7 天 +1.2k★ · TypeScript');
    expect(trending).not.toContain('class="tags"');
    expect(trending).not.toContain('迁移中');

    const favorites = await renderMobilePanelAsync('u1', 'tok', 'favorites', 'https://ghtrending.cyou');
    expect(favorites).toContain('我的收藏');
    expect(favorites).toContain('fav/repo');
    expect(favorites).toContain('取消收藏'); // 收藏页的按钮是取消，不是重复标「收藏」
    expect(favorites).not.toContain('>收藏</button>');
    expect(favorites).not.toContain('迁移中');

    const account = await renderMobilePanelAsync('u1', 'tok', 'account', 'https://ghtrending.cyou');
    expect(account).toContain('已订阅');
    expect(account).toContain('推送设置');
    expect(account).toContain('data-action="save-prefs"');
    // 「我的记忆」整块下线：不留输入框、不留删按钮、不留清空
    expect(account).not.toContain('我的记忆');
    expect(account).not.toContain('data-action="remember"');
    expect(account).not.toContain('data-forget=');
    // 口味改成一行摘要 + 看看/重置
    expect(account).toContain('我的口味');
    expect(account).toContain('class="taste-line"');
    expect(account).toContain('data-fold="taste-detail"');
    expect(account).toContain('data-confirm-reset="taste"');
    expect(account).toContain('关注方向');
    expect(account).toContain('追踪的仓库');
    expect(account).toContain('data-action="add-tracked"');
    expect(account).toContain('data-remove-tracked=');
    expect(account).toContain('每 N 天推一次');
    expect(account).toContain('<select name="pushTime" required>');
    expect(account).toContain('<option value="09:00" selected>09:00</option>');
    expect(account).toContain('推送时间（北京时间，整点 / 半点）');
    expect(account).not.toContain('09:00 / 10:00 两轮触发'); // 触发机制是内部细节，不进 UI
    expect(account).toContain('关键词（逗号分隔）');
    expect(account).toContain('配置 / 更换我的 AI Key');
    expect(account).not.toContain('view=history'); // 不跳旧面板
  });

  it('热榜卡片优先显示两句推荐 + 「适合谁」；旧数据回退 28 字简介', async () => {
    const data = await import('../src/panel/mobile-data');
    vi.mocked(data.mobileTrending).mockResolvedValueOnce({
      items: [
        {
          fullName: 'hot/one',
          description: '短简介',
          longDescription: '第一句说明用途。第二句说明适合人群。',
          fitFor: '独立开发者',
          stars: 100,
          htmlUrl: 'https://github.com/hot/one',
          language: 'TypeScript',
        },
        {
          fullName: 'hot/two',
          description: '只有短简介',
          stars: 200,
          htmlUrl: 'https://github.com/hot/two',
          language: 'Go',
        },
        {
          fullName: 'hot/three',
          description: '带危险标签',
          fitFor: '<script>alert(1)</script>',
          stars: 300,
          htmlUrl: 'https://github.com/hot/three',
          language: 'Rust',
        },
      ],
      date: '2026-12-03',
      fresh: true,
    });

    const html = await renderMobilePanelAsync('u1', 'tok', 'trending', 'https://ghtrending.cyou');

    expect(html).toContain('<div class="headline">第一句说明用途。第二句说明适合人群。</div>');
    expect(html).toContain('<span class="tag fit">适合：独立开发者</span>');
    expect(html).toContain('<div class="headline">只有短简介</div>');
    // fit 是模型产出，仍然必须转义后再进 HTML。
    expect(html).toContain('适合：&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(html).not.toContain('<script>alert(1)</script>');
  });

  it('OG 图走像素化端点，展示去 owner 但链接完整', async () => {
    hoisted.archives = [{ date: '2026-12-02', candidates: [CAND] }];
    const html = await renderMobilePanelAsync('u1', 'tok', 'opportunity', 'https://ghtrending.cyou');
    expect(html).toContain('/api/panel?view=og-pixel&repo=o%2Fr');
    expect(html).toContain('class="repo-name" title="o/r">r</span>');
    expect(html).toContain('<div class="headline">一个测试仓库</div>');
    expect(html).toMatch(/view=go(&amp;|&)t=/); // 走采集短链，token 内绑完整 repo
  });

  it('口味反馈只在机会页：有感兴趣/不感兴趣，热榜收藏没有', async () => {
    hoisted.archives = [{ date: '2026-12-02', candidates: [CAND] }];
    const opportunity = await renderMobilePanelAsync('u1', 'tok', 'opportunity', 'https://ghtrending.cyou');
    expect(opportunity).toContain('data-action="like"');
    expect(opportunity).toContain('data-action="dislike"');
    expect(opportunity).toContain('heart-btn');
    expect(opportunity).toContain('不感兴趣');
    // 静止态是空心：红实心/灰裂心只在按钮点亮后露出来
    expect(opportunity).toContain('#1a1c2c');
    expect(opportunity).toContain('#ff2d55');
    expect(opportunity).toContain('#c9c5bd');
    expect(opportunity).not.toContain('#34a853'); // 旧箭头绿已不在卡片里

    const trending = await renderMobilePanelAsync('u1', 'tok', 'trending', 'https://ghtrending.cyou');
    expect(trending).not.toContain('heart-btn');
    const favorites = await renderMobilePanelAsync('u1', 'tok', 'favorites', 'https://ghtrending.cyou');
    expect(favorites).not.toContain('heart-btn');
  });

  it('不感兴趣：灰裂心点亮，卡片原地收起但保留展开入口', async () => {
    hoisted.archives = [{ date: '2026-12-02', candidates: [CAND] }];
    hoisted.feedback = new Map([['o/r', 'dislike']]);
    const html = await renderMobilePanelAsync('u1', 'tok', 'opportunity', 'https://ghtrending.cyou');
    expect(html).toContain('data-feedback="dislike"');
    expect(html).toContain('class="card is-collapsed"');
    expect(html).toContain('class="card-stub"');
    expect(html).toContain('已收起');
    expect(html).toContain('展开');
    expect(html).toMatch(/heart-btn dislike-btn on/);
    expect(html).not.toMatch(/heart-btn like-btn on/);
    // 收起和心形切换的样式必须一起在，否则图标会两套同屏
    expect(html).toContain('.card.is-collapsed .card-stub{display:flex;}');
    expect(html).toContain('.pix-btn.on .heart-on{display:inline-flex;}');
  });

  it('感兴趣：红实心点亮，卡片保持展开', async () => {
    hoisted.archives = [{ date: '2026-12-02', candidates: [CAND] }];
    hoisted.feedback = new Map([['o/r', 'like']]);
    const html = await renderMobilePanelAsync('u1', 'tok', 'opportunity', 'https://ghtrending.cyou');
    expect(html).toContain('data-feedback="like"');
    expect(html).not.toContain('class="card is-collapsed"');
    expect(html).toMatch(/heart-btn like-btn on/);
    expect(html).not.toMatch(/heart-btn dislike-btn on/);
  });

  it('卡片首行：仓库名 + 星标，推荐理由单独一行，简介当标题', async () => {
    hoisted.archives = [{ date: '2026-12-02', candidates: [CAND] }];
    const html = await renderMobilePanelAsync('u1', 'tok', 'opportunity', 'https://ghtrending.cyou');
    expect(html).toContain('class="topline"');
    expect(html).toMatch(/topline[\s\S]*class="repo-name"[\s\S]*class="meta"/);
    expect(html).toContain('class="reason-line"');
    expect(html).toContain('推荐理由：你在看「agent」 · 42k★');
    expect(html).not.toContain('class="tags"');
    expect(html).toContain('<div class="headline">一个测试仓库</div>');
  });

  it('没有简介时退回「名字当标题」，不重复渲染小名字', async () => {
    hoisted.archives = [
      { date: '2026-12-02', candidates: [{ ...CAND, description: null }] },
    ];
    const html = await renderMobilePanelAsync('u1', 'tok', 'opportunity', 'https://ghtrending.cyou');
    expect(html).not.toContain('class="repo-name"');
    expect(html).toContain('<div class="headline">r</div>');
  });

  it('机会卡正文放仓库描述，推荐理由单独一行', async () => {
    hoisted.archives = [
      {
        date: '2026-12-02',
        candidates: [
          {
            ...CAND,
            matchedTheme: 'claude',
            description: '与你的关注「claude」相关｜一个测试仓库',
          },
        ],
      },
    ];
    const html = await renderMobilePanelAsync('u1', 'tok', 'opportunity', 'https://ghtrending.cyou');
    expect(html).toContain('<div class="headline">一个测试仓库</div>');
    // 旧规则理由太笼统，读到就按候选自己的信息重算
    expect(html).toContain('推荐理由：你在看「claude」 · 42k★');
  });

  it('热榜页展示「本周值得读」：标题去原文、元信息去讨论页', async () => {
    hoisted.reads = [
      {
        source: 'hackernews',
        title: 'A new kind of database',
        titleZh: '一种新的数据库',
        abstract: 'The team built a storage engine from scratch.',
        abstractZh: '团队从零写了一个存储引擎。',
        url: 'https://example.com/db',
        discussionUrl: 'https://news.ycombinator.com/item?id=1',
        score: 342,
        comments: 128,
        daysSeen: 3,
      },
    ];
    const html = await renderMobilePanelAsync('u1', 'tok', 'trending', 'https://ghtrending.cyou');
    expect(html).toContain('本周值得读');
    // 全局语言只渲染一份：中文页不夹英文原文，英文页也不夹中文。
    expect(html).toContain('一种新的数据库');
    expect(html).toContain('团队从零写了一个存储引擎。');
    expect(html).not.toContain('A new kind of database');
    expect(html).not.toContain('class="lang-toggle"');
    expect(html).toContain('href="https://example.com/db"');
    expect(html).toContain('href="https://news.ycombinator.com/item?id=1"');
    expect(html).toContain('HN · 342 分 · 128 评论');
    expect(html).toContain('target="_blank" rel="noopener noreferrer"');
    // 只有一条时不出现滚动条
    expect(html).not.toContain('class="read-scroll"');

    const en = await renderMobilePanelAsync('u1', 'tok', 'trending', 'https://ghtrending.cyou', 1, 'en');
    expect(en).toContain('Worth reading');
    expect(en).toContain('A new kind of database');
    expect(en).toContain('The team built a storage engine from scratch.');
    expect(en).not.toContain('一种新的数据库');
    expect(en).toContain('HN · 342 pts · 128 comments');
  });

  it('中文界面翻译缺失时留空摘要，不把英文/HTML 原文当中文展示', async () => {
    hoisted.reads = [
      {
        source: 'hackernews',
        title: 'GPT-6.3 Astra',
        titleZh: 'GPT-6.3 Astra 发布',
        abstract: '<a href="https://x.com/foo">https://x.com/foo</a>',
        url: 'https://example.com/story',
        discussionUrl: 'https://news.ycombinator.com/item?id=1',
        score: 1,
        comments: 1,
        daysSeen: 1,
      },
    ];
    const zh = await renderMobilePanelAsync('u1', 'tok', 'trending', 'https://ghtrending.cyou');
    expect(zh).toContain('GPT-6.3 Astra 发布');
    expect(zh).not.toContain('class="read-abs"');
    expect(zh).not.toContain('x.com/foo');
  });

  it('英文界面热榜摘要去 HTML 标签、解实体，也不回退中文标题/摘要', async () => {
    hoisted.reads = [
      {
        source: 'hackernews',
        title: 'Ask HN: Something',
        titleZh: '询问 HN',
        abstract: '<p>Hello &amp; <a href="https://x.com">world</a></p>',
        abstractZh: '中文摘要',
        url: 'https://example.com/story',
        discussionUrl: 'https://news.ycombinator.com/item?id=1',
        score: 1,
        comments: 1,
        daysSeen: 1,
      },
    ];
    const en = await renderMobilePanelAsync(
      'u1',
      'tok',
      'trending',
      'https://ghtrending.cyou',
      1,
      'en',
    );
    expect(en).toContain('Ask HN: Something');
    expect(en).toContain('Hello &amp; world');
    expect(en).not.toContain('&lt;p&gt;');
    expect(en).not.toContain('询问 HN');
    expect(en).not.toContain('中文摘要');
  });

  it('中文标题/摘要完整换行显示，不省略', async () => {
    const longTitle = '这是一个很长的中文标题用来验证完整显示而不是在渲染前就被截成半句话或者加上省略号';
    const longAbstract = '这是一段很长的中文摘要，用来验证换行之后能完整显示，不会被省略号吃掉后半句。';
    hoisted.reads = [
      {
        source: 'lobsters',
        title: 'English title',
        titleZh: longTitle,
        abstractZh: longAbstract,
        url: 'https://example.com/long',
        discussionUrl: 'https://lobste.rs/s/x',
        score: 10,
        comments: 2,
        daysSeen: 1,
      },
      {
        source: 'hackernews',
        title: 'Second story',
        titleZh: '第二条',
        url: 'https://example.com/second',
        discussionUrl: 'https://news.ycombinator.com/item?id=2',
        score: 5,
        comments: 1,
        daysSeen: 1,
      },
    ];
    const html = await renderMobilePanelAsync('u1', 'tok', 'trending', 'https://ghtrending.cyou');
    expect(html).toContain(longTitle);
    expect(html).toContain(longAbstract);
    expect(html).toContain('class="read-abs"');
    // 信源：原文站点域名放在标题同行，和 HN/Lobsters 讨论入口分开
    expect(html).toContain('class="read-src">example.com');
    // 横向卡片 + 允许换行：中文摘要要能左右滑、完整读
    expect(html).toContain('.read-list{display:flex;');
    expect(html).toContain('.read-title{color:var(--ink);text-decoration:none;font-weight:600;white-space:normal;');
    expect(html).toContain('.read-abs{');
    // 像素滚动条替代「左右滑动看更多」文字；两条内容才出现
    expect(html).toContain('class="read-scroll"');
    expect(html).toContain('class="read-thumb"');
    expect(html).toContain('.read-scroll.on{display:block;}');
    expect(html).not.toContain('左右滑动看更多');
    expect(html).not.toContain('.read-hint');
    expect(html).not.toContain('.read-main{flex:1;min-width:0;font-size:12px;color:var(--ink);text-decoration:none;white-space:nowrap');
  });

  it('热榜分页：每页 10 条，不再「展开全部」', async () => {
    const data = await import('../src/panel/mobile-data');
    const items = Array.from({ length: 25 }, (_, i) => ({
      fullName: `hot/repo${i}`,
      description: `第 ${i} 个热榜项目`,
      stars: 100 + i,
      htmlUrl: `https://github.com/hot/repo${i}`,
      language: 'Go',
    }));
    vi.mocked(data.mobileTrending).mockResolvedValueOnce({
      items,
      date: '2026-12-05',
      fresh: true,
    });
    vi.mocked(data.mobileTrending).mockResolvedValueOnce({
      items,
      date: '2026-12-05',
      fresh: true,
    });
    const page1 = await renderMobilePanelAsync('u1', 'tok', 'trending', 'https://ghtrending.cyou', 1);
    expect(page1).toContain('第 1/3 页');
    expect(page1).toContain('title="hot/repo0"');
    expect(page1).toContain('title="hot/repo9"');
    expect(page1).not.toContain('title="hot/repo10"');
    expect(page1).toMatch(/tab=trending(&amp;|&)page=2/);
    expect(page1).toContain('跳转到');
    expect(page1).toContain('.headline{font-size:14px;font-weight:600;line-height:1.4;');
    expect(page1).toContain('-webkit-line-clamp:4');
    expect(page1).not.toContain('data-fold="trend-fold"');
    expect(page1).not.toContain('class="more-btn"');

    const page2 = await renderMobilePanelAsync('u1', 'tok', 'trending', 'https://ghtrending.cyou', 2);
    expect(page2).toContain('第 2/3 页');
    expect(page2).toContain('title="hot/repo10"');
    expect(page2).not.toContain('title="hot/repo0"');
  });

  it('「换一批」在当日机会之后、历史机会之前', async () => {
    const today = shanghaiToday();
    hoisted.archives = [
      { date: today, candidates: [{ ...CAND, fullName: 'o/today', description: '今天的机会' }] },
      { date: '2026-12-01', candidates: [{ ...CAND, fullName: 'o/old', description: '历史的机会' }] },
    ];
    const html = await renderMobilePanelAsync('u1', 'tok', 'opportunity', 'https://ghtrending.cyou');
    const shuffleAt = html.indexOf('data-shuffle="1"');
    expect(shuffleAt).toBeGreaterThan(html.indexOf('daylabel">今天'));
    expect(shuffleAt).toBeLessThan(html.indexOf('daylabel">2026-12-01'));
  });

  it('机会卡优先显示中文简介；只有英文时用中文占位', async () => {
    hoisted.archives = [
      {
        date: '2026-12-02',
        candidates: [
          {
            ...CAND,
            fullName: 'o/zh',
            description: 'English description',
            summaryZh: '中文简介',
          },
          {
            ...CAND,
            fullName: 'o/en',
            description: 'English only',
          },
        ],
      },
    ];
    const html = await renderMobilePanelAsync('u1', 'tok', 'opportunity', 'https://ghtrending.cyou');
    expect(html).toContain('<div class="headline">中文简介</div>');
    // 英文简介不能当中文展示：没有中文时退回仓库名当标题，理由仍在独立一行
    expect(html).toContain('<div class="headline">en</div>');
    expect(html).not.toContain('<div class="headline">English only</div>');
    expect(html).toContain('推荐理由：你在看「agent」 · 42k★');
  });

  it('英文界面不夹中文仓库介绍：原文是中文就退回仓库名，是英文才显示', async () => {
    hoisted.archives = [
      {
        date: shanghaiToday(),
        candidates: [
          {
            ...CAND,
            fullName: 'o/zh-origin',
            description: '一个中文仓库介绍，带 English words 也不算英文',
          },
          {
            ...CAND,
            fullName: 'o/zh-sum',
            description: 'English original description',
            summaryZh: '这段中文摘要不该出现',
          },
          {
            ...CAND,
            fullName: 'o/en-origin',
            description: 'A useful English repository',
          },
        ],
      },
    ];
    const en = await renderMobilePanelAsync(
      'u1',
      'tok',
      'opportunity',
      'https://ghtrending.cyou',
      1,
      'en',
    );
    expect(en).not.toContain('一个中文仓库介绍');
    expect(en).not.toContain('这段中文摘要不该出现');
    expect(en).toContain('<div class="headline">A useful English repository</div>');
    expect(en).toContain('<div class="headline">English original description</div>');
    expect(en).toContain('<div class="headline">zh-origin</div>');
  });

  it('英文界面往期简报不显示中文原文/中文简介', async () => {
    hoisted.sent = [
      {
        date: '2026-12-02',
        items: [
          {
            fullName: 'old/zh',
            description: '旧存根中文简介文本',
            descriptionEn: '旧存根中文原描述',
            stars: 10,
            htmlUrl: 'https://github.com/old/zh',
            language: 'Go',
          },
          {
            fullName: 'old/en',
            description: '旧存根中文简介文本',
            descriptionEn: 'An English original',
            stars: 20,
            htmlUrl: 'https://github.com/old/en',
            language: 'Go',
          },
        ],
      },
    ];
    const en = await renderMobilePanelAsync(
      'u1',
      'tok',
      'trending',
      'https://ghtrending.cyou',
      1,
      'en',
    );
    expect(en).toContain('Past digests');
    expect(en).not.toContain('旧存根中文原描述');
    expect(en).not.toContain('旧存根中文简介文本');
    expect(en).toContain('An English original');
  });

  it('英文界面收藏卡不显示中文原描述/中文简介', async () => {
    const data = await import('../src/panel/mobile-data');
    vi.mocked(data.mobileFavorites).mockResolvedValueOnce({
      items: [
        {
          fullName: 'fav/zh',
          description: '收藏页中文摘要文本',
          descriptionEn: '收藏页中文原描述文本',
          stars: 5,
          htmlUrl: 'https://github.com/fav/zh',
          language: 'Go',
        },
      ],
      total: 1,
      page: 1,
      pages: 1,
    });
    const en = await renderMobilePanelAsync(
      'u1',
      'tok',
      'favorites',
      'https://ghtrending.cyou',
      1,
      'en',
    );
    expect(en).not.toContain('收藏页中文原描述文本');
    expect(en).not.toContain('收藏页中文摘要文本');
    expect(en).toContain('tab=favorites');
  });

  it('机会/热榜/收藏三个 Tab 的卡片都走点击短链（行为记录）', async () => {
    hoisted.archives = [{ date: '2026-12-02', candidates: [CAND] }];
    for (const tab of ['opportunity', 'trending', 'favorites']) {
      const html = await renderMobilePanelAsync('u1', 'tok', tab, 'https://ghtrending.cyou');
      expect(html).toMatch(/view=go(&amp;|&)t=/); // 每张卡片点击都会被记录
    }
  });

  it('收藏按钮存在；GitHub 猫走直链不记行为', async () => {
    hoisted.archives = [{ date: '2026-12-02', candidates: [CAND] }];
    const html = await renderMobilePanelAsync('u1', 'tok', 'opportunity', 'https://ghtrending.cyou');
    expect(html).toContain('data-action="favorite"');
    expect(html).toContain('fav-form');
    // 猫的 href 是仓库直链（唯一不含 view=go 的外链），不污染行为画像
    expect(html).toContain('href="https://github.com/ningbojian/github-trending-agent"');
  });

  it('收藏按钮是像素星形：未收藏空心、已收藏实心黄星', async () => {
    hoisted.archives = [{ date: '2026-12-02', candidates: [CAND] }];
    const data = await import('../src/panel/mobile-data');
    vi.mocked(data.favoriteNames).mockResolvedValueOnce(new Set(['o/r']));
    const html = await renderMobilePanelAsync('u1', 'tok', 'opportunity', 'https://ghtrending.cyou');
    expect(html).toContain('class="pix-btn on"'); // 已收藏：亮底
    expect(html).toContain('取消收藏');
    expect(html).toContain('shape-rendering="crispEdges"'); // 矢量点阵，不是 emoji
    expect(html).toContain('data-action="unfavorite"');
    // 星形骨架：已收藏填金黄、未收藏填近白（看着空心）
    expect(html).toContain('#f0b429');
  });

  it('收藏按钮两套状态同屏：图标和文案不会各说各的', async () => {
    hoisted.archives = [{ date: '2026-12-02', candidates: [CAND] }];
    const data = await import('../src/panel/mobile-data');
    vi.mocked(data.favoriteNames).mockResolvedValueOnce(new Set(['o/r']));
    const html = await renderMobilePanelAsync('u1', 'tok', 'opportunity', 'https://ghtrending.cyou');
    // 两种状态（实心星+取消收藏 / 空心星+收藏）都渲在按钮里，靠 .on 切，不靠前端拼字符串
    expect(html).toContain('class="fav-yes"');
    expect(html).toContain('class="fav-no"');
    expect(html).toContain('.pix-btn.on .fav-no{display:none;}'); // 样式没跟来，两套会一起露
    expect(html).toContain("if(on) btn.classList.add('on'); else btn.classList.remove('on');");
    // 只改文字不改图标，就是「说了收藏、星星还是实心」那个自相矛盾
    expect(html).not.toContain('label.textContent');
  });

  it('取消收藏：收藏页把卡片摘掉，热榜只翻按钮，都不整页刷新', async () => {
    hoisted.archives = [{ date: '2026-12-02', candidates: [CAND] }];
    const data = await import('../src/panel/mobile-data');
    vi.mocked(data.favoriteNames).mockResolvedValueOnce(new Set(['o/r']));
    const html = await renderMobilePanelAsync('u1', 'tok', 'opportunity', 'https://ghtrending.cyou');
    // 先淡出再摘节点：卡片凭空消失会让人怀疑点错了行
    expect(html).toContain("card.classList.add('leaving')");
    expect(html).toContain('.card.leaving{opacity:0'); // 样式没跟着来，加了 class 也看不出来
    expect(html).toContain('function dropCard(card,n,pages){');
    expect(html).toContain('card.parentNode.removeChild(card);');
    // 摘完这一页空了也不再 reload：全空换空态、页码超界退一页，都在原地办
    expect(html).toContain('这一页已经空了');
    expect(html).not.toContain('left===0');
    expect(html).not.toContain("classList.add('gone')");
    // reload 会把 toast 冲掉，结果寄存在 sessionStorage 里（换一批仍然要刷新）
    expect(html).toContain("sessionStorage.setItem('pulse-toast'");
    expect(html).toContain("sessionStorage.getItem('pulse-toast')");
    // 失败不刷页：只有 j.ok 才往下走
    expect(html).toContain('if(!j.ok){ if(btn) btn.disabled=false; show(j.message,false); return; }');
    // 加密标题里的数字单独包一层，就地改，别出现「卡片没了还写着 3 个」
    const fav = await renderMobilePanelAsync('u1', 'tok', 'favorites', 'https://ghtrending.cyou');
    expect(fav).toContain('<span id="fav-total">1</span>');
    // 同一个动作两种含义：榜单页取消收藏不许把条目从榜里抽走
    expect(fav).toContain("var onFav='favorites'==='favorites';");
    expect(html).toContain("var onFav='opportunity'==='favorites';");
  });

  it('内联脚本语法可解析（模板串里写 JS 最容易漏括号）', async () => {
    hoisted.archives = [{ date: '2026-12-02', candidates: [CAND] }];
    for (const tab of ['opportunity', 'favorites']) {
      const html = await renderMobilePanelAsync('u1', 'tok', tab, 'https://ghtrending.cyou');
      const blocks = [...html.matchAll(/<script[^>]*>([\s\S]*?)<\/script>/g)].map((m) => m[1] ?? '');
      expect(blocks.length).toBeGreaterThan(0);
      for (const code of blocks) expect(() => new Function(code)).not.toThrow();
    }
  });

  it('未绑定 GitHub 时收藏页空态给绑定按钮，不让他去点必然失败的收藏', async () => {
    hoisted.bound = false;
    const data = await import('../src/panel/mobile-data');
    vi.mocked(data.mobileFavorites).mockResolvedValueOnce({ items: [], total: 0, page: 1, pages: 1 });
    const html = await renderMobilePanelAsync('u1', 'tok', 'favorites', 'https://ghtrending.cyou');
    expect(html).toContain('绑定 GitHub');
    expect(html).toContain('github.com/login/oauth/authorize');
    expect(html).toContain('先绑定 GitHub');
    hoisted.bound = true;
  });

  it('收藏页非空但 token 过期/缺失：显示绑定提示条和可点入口，卡片照常渲染', async () => {
    hoisted.expired = true;
    const expiredHtml = await renderMobilePanelAsync('u1', 'tok', 'favorites', 'https://ghtrending.cyou');
    expect(expiredHtml).toContain('class="bind-note"');
    expect(expiredHtml).toContain('GitHub Token 已过期');
    expect(expiredHtml).toContain('github.com/login/oauth/authorize');
    expect(expiredHtml).toContain('去绑定 GitHub');
    expect(expiredHtml).toContain('fav/repo');

    hoisted.expired = false;
    hoisted.bound = false;
    const unboundHtml = await renderMobilePanelAsync('u1', 'tok', 'favorites', 'https://ghtrending.cyou');
    expect(unboundHtml).toContain('class="bind-note"');
    expect(unboundHtml).toContain('没有绑定 GitHub Token');
    expect(unboundHtml).toContain('去绑定 GitHub');
  });

  it('needBind 弹出带绑定入口的持久提醒，不自动跳走', async () => {
    hoisted.archives = [{ date: '2026-12-02', candidates: [CAND] }];
    const html = await renderMobilePanelAsync('u1', 'tok', 'opportunity', 'https://ghtrending.cyou');
    expect(html).toContain('function showBind(msg,url)');
    expect(html).toContain("a.className='bind-btn'");
    expect(html).toContain('a.href=url');
    expect(html).toContain("x.className='toast-x'");
    expect(html).not.toContain('location.href=j.url');
    expect(html).toContain('if(j.needBind){');
    expect(html).toContain('showBind(j.message,j.url)');
  });

  it('已绑定但没收藏时，空态是「去热榜挑一个」', async () => {
    hoisted.bound = true;
    const data = await import('../src/panel/mobile-data');
    vi.mocked(data.mobileFavorites).mockResolvedValueOnce({ items: [], total: 0, page: 1, pages: 1 });
    const html = await renderMobilePanelAsync('u1', 'tok', 'favorites', 'https://ghtrending.cyou');
    expect(html).toContain('还没有收藏');
    expect(html).toContain('去热榜挑一个');
    expect(html).not.toContain('先绑定 GitHub 才能收藏');
  });

  it('机会页每天先露 3 张，其余折叠可展开', async () => {
    // 今天已领过：奖品卡不做过滤，6 张全部进列表
    const many = Array.from({ length: 6 }, (_, i) => ({
      ...CAND,
      fullName: `o/r${i}`,
    }));
    hoisted.archives = [{ date: '2026-12-02', candidates: many }];
    const html = await renderMobilePanelAsync('u1', 'tok', 'opportunity', 'https://ghtrending.cyou');
    expect(html).toContain('class="fold" id="opp-fold-0"');
    expect(html).toContain('展开其余 3 个');
    expect(html).toContain('data-fold="opp-fold-0"');
  });

  it('今日观察：热榜顶部给出判断，标题只出现一次', async () => {
    hoisted.observation = {
      date: '2026-12-04',
      message:
        '今日观察（12-04）\n1. 社区在集中做本地推理｜ollama/ollama\n2. Rust 重写编辑器又热了｜zed-industries/zed',
      fresh: true,
    };
    const html = await renderMobilePanelAsync('u1', 'tok', 'trending', 'https://ghtrending.cyou');
    expect(html).toContain('class="obs"');
    expect(html).toContain('社区在集中做本地推理');
    expect(html).toContain('Rust 重写编辑器又热了');
    // 归档里的第一行标题不重复渲染（页面已有 daylabel）
    expect(html.match(/class="daylabel">今日观察/g)).toHaveLength(1);
    expect(html).toContain('事实由代码算');
  });

  it('没有观察就不占位：不渲染空块', async () => {
    hoisted.observation = null;
    const html = await renderMobilePanelAsync('u1', 'tok', 'trending', 'https://ghtrending.cyou');
    expect(html).not.toContain('class="obs"');
    expect(html).not.toContain('class="daylabel">今日观察');
  });

  it('观察不是今天的 → 标出哪天的，不冒充今天', async () => {
    hoisted.observation = {
      date: '2026-12-03',
      message: '今日观察（12-03）\n1. 昨天的判断｜a/b',
      fresh: false,
    };
    const html = await renderMobilePanelAsync('u1', 'tok', 'trending', 'https://ghtrending.cyou');
    expect(html).toContain('今天还没生成');
    expect(html).toContain('12-03');
  });

  it('热榜不是当天的时候标日期，不冒充「今日」', async () => {
    const data = await import('../src/panel/mobile-data');
    vi.mocked(data.mobileTrending).mockResolvedValueOnce({
      items: [
        { fullName: 'hot/repo', description: '旧榜项目', stars: 100, htmlUrl: 'https://github.com/hot/repo', language: 'Go' },
      ],
      date: '2026-12-03',
      fresh: false,
    });
    const html = await renderMobilePanelAsync('u1', 'tok', 'trending', 'https://ghtrending.cyou');
    expect(html).toContain('热榜 · 12-03');
    expect(html).toContain('最近一期 · 每天 08:30 更新');
    expect(html).not.toContain('今日热榜');
  });

  it('我的页：口味分「攒出来的」和「手动设置」，条数改成下拉框、能删 Key', async () => {
    const html = await renderMobilePanelAsync('u1', 'tok', 'account', 'https://ghtrending.cyou');
    // 学习信号优先：2 个红心、1 个收藏、常看 agent
    expect(html).toContain('常看 agent');
    expect(html).toContain('2 个感兴趣 / 1 个不感兴趣');
    expect(html).toContain('热榜条数');
    expect(html).toContain('<select name="digestCount" required>');
    expect(html).toContain('<option value="5" selected>5 条</option>');
    expect(html).toContain('机会条数');
    expect(html).toContain('<select name="opportunityCount" required>');
    expect(html).toContain('<option value="3" selected>3 条</option>');
    expect(html).toContain('企微一条消息最多 8 条');
    // 口味改动次日生效的规则必须写在设置页上，不能只藏在代码里。
    expect(html).toContain('机会（联想仓库）明天按新口味生成');
    expect(html).toContain('热榜的方向 / 语言 / 关键词筛选即时生效');
    expect(html).not.toContain('data-count="3"');
    expect(html).toContain('自定义 · deepseek-chat');
    expect(html).toContain('data-action="clear-llm"');
    // AI Key 不再跳老页面：走面板内页
    expect(html).toContain('view=mobile-setkey');
    expect(html).not.toContain('/api/set-key?t=');
    // 分享入口只指向公开页，绝不再给个人签名链接；带 from 参数绕过微信旧卡片缓存
    expect(html).toContain('data-share-join');
    expect(html).toContain("'/api/join?from=panel'");
  });

  it('我的页：口味为空时给一句话，不留空输入框', async () => {
    const { mobileAccount } = await import('../src/panel/mobile-data.js');
    const mock = vi.mocked(mobileAccount);
    const before = await mock.getMockImplementation();
    mock.mockResolvedValueOnce({
      active: false, digestCount: 8, opportunityCount: 3, pushTime: '09:00', intervalDays: 1, tracked: 0,
      trackedItems: [], topics: [], languages: [], keywords: [],
      taste: { likes: 0, dislikes: 0, favorites: 0, topics: [], languages: [], suppressed: [] },
      setKeyToken: 'sk-token', llm: { custom: false, model: null, dailyLimit: 50 },
    });
    const html = await renderMobilePanelAsync('u1', 'tok', 'account', 'https://ghtrending.cyou');
    expect(html).toContain('还没攒够——收藏或点红心');
    if (before) mock.mockImplementation(before);
  });

  it('设置模型页在 H5 外壳里，表单带 m=1 回到面板', () => {
    const html = setKeyView('sk-token', 'panel-token');
    expect(html).toContain('class="backlink"');
    expect(html).toContain('← 返回我的');
    expect(html).toContain('action="/api/set-key?t=sk-token&amp;m=1&amp;b=panel-token"');
    expect(html).toContain('name="apiKey"');
    for (const label of ['智谱 GLM', 'DeepSeek', 'OpenRouter']) {
      expect(html).toContain(label); // 推荐卡一键带出地址与模型名
    }
  });

  it('推荐卡按网络可达性分组，带成本档位与官网链接', () => {
    const html = setKeyView('sk-token', 'panel-token');
    expect(html).toContain('<div class="preset-group">国内直连</div>');
    expect(html).toContain('<div class="preset-group">需要境外网络</div>');
    expect(html).toContain('tier-free');
    expect(html).toContain('免费');
    expect(html).toContain('https://openrouter.ai/keys');
    // 外链新开页且不带来源，避免把面板地址送给厂商。
    expect(html).toContain('target="_blank"');
    expect(html).toContain('rel="noopener noreferrer"');
    // 「用这个」只回填地址与模型名，Key 绝不进 URL。
    expect(html).toContain('p=zhipu');
    expect(html).not.toContain('apiKey=');
  });

  it('预设回填带出对应厂商的地址与模型名', () => {
    const html = setKeyView('sk-token', 'panel-token', 'zhipu');
    expect(html).toContain('value="https://open.bigmodel.cn/api/paas/v4"');
    expect(html).toContain('value="glm-4.7-flash"');
  });

  it('机会卡解释「为什么推给你」，不再挂语言/主题标签', async () => {
    hoisted.archives = [{ date: '2026-12-02', candidates: [{ ...CAND, language: 'Rust' }] }];
    const html = await renderMobilePanelAsync('u1', 'tok', 'opportunity', 'https://ghtrending.cyou');
    expect(html).toContain('推荐理由：你在看「agent」 · Rust');
    expect(html).not.toContain('<div class="tags">');
    expect(html).not.toContain('>Rust</span>');
    expect(html).not.toContain('>agent</span>');
  });

  it('理由行只出现一次，不因主题与语言同名而重复', async () => {
    hoisted.archives = [
      { date: '2026-12-02', candidates: [{ ...CAND, matchedTheme: 'Rust', language: 'Rust' }] },
    ];
    const html = await renderMobilePanelAsync('u1', 'tok', 'opportunity', 'https://ghtrending.cyou');
    expect(html.match(/推荐理由：/g)).toHaveLength(1);
    expect(html).toContain('推荐理由：你在看「Rust」 · 42k★');
  });

  it('收藏超过一页才给分页条，页码可输入跳转', async () => {
    const data = await import('../src/panel/mobile-data');
    vi.mocked(data.mobileFavorites).mockResolvedValueOnce({
      items: [
        { fullName: 'a/b', description: '一个仓库', stars: 1, htmlUrl: 'https://github.com/a/b', language: 'Go' },
      ],
      total: 45,
      page: 2,
      pages: 3,
    });
    const html = await renderMobilePanelAsync('u1', 'tok', 'favorites', 'https://ghtrending.cyou', 2);
    expect(html).toContain('我的收藏 · <span id="fav-total">45</span> 个 · 第 <span id="fav-page">2</span>/<span id="fav-pages">3</span> 页');
    expect(html).toContain('data-page-form');
    expect(html).toContain('data-pages="3"');
    expect(html).toContain('value="2"');
    expect(html).toContain('page=1'); // 上一页
    expect(html).toContain('page=3'); // 下一页
    expect(html).toContain('tab=favorites');
  });

  it('收藏页不渲染语言/收藏标签，0 星不显示', async () => {
    const data = await import('../src/panel/mobile-data');
    vi.mocked(data.mobileFavorites).mockResolvedValueOnce({
      items: [
        { fullName: 'a/b', description: '一个仓库', stars: 0, htmlUrl: 'https://github.com/a/b', language: 'Go' },
      ],
      total: 1,
      page: 1,
      pages: 1,
    });
    const html = await renderMobilePanelAsync('u1', 'tok', 'favorites', 'https://ghtrending.cyou');
    expect(html).not.toContain('class="tags"');
    expect(html).not.toContain('class="tag">Go');
    expect(html).not.toContain('★ 0');
  });

  it('历史收藏缺星数：进页批量补一次，首屏就显示 ★', async () => {
    const data = await import('../src/panel/mobile-data');
    vi.mocked(data.backfillFavoriteMeta).mockClear();
    vi.mocked(data.mobileFavorites).mockResolvedValueOnce({
      items: [
        { fullName: 'old/repo', description: '一个仓库', stars: 0, htmlUrl: 'https://github.com/old/repo', language: 'Go' },
      ],
      total: 1,
      page: 1,
      pages: 1,
    });
    vi.mocked(data.backfillFavoriteMeta).mockResolvedValueOnce(
      new Map([
        [
          'old/repo',
          {
            fullName: 'Old/Repo',
            description: '英文描述',
            language: 'Go',
            stars: 12345,
          },
        ],
      ]),
    );

    const html = await renderMobilePanelAsync('u1', 'tok', 'favorites', 'https://ghtrending.cyou');

    expect(html).toContain('★ 12,345');
    // 优先用用户自己的绑定 token；没有/过期才退回运营方 token
    expect(data.backfillFavoriteMeta).toHaveBeenCalledWith(['old/repo'], 'gho_test');
  });

  it('批量补星失败后的异步兜底带上用户 token；token 过期时交给服务端匿名兜底', async () => {
    const data = await import('../src/panel/mobile-data');
    vi.mocked(data.ensureRepoMeta).mockClear();
    vi.mocked(data.backfillFavoriteMeta).mockClear();
    const item = {
      fullName: 'old/repo',
      description: '一个仓库',
      stars: 0,
      htmlUrl: 'https://github.com/old/repo',
      language: 'Go',
    };
    vi.mocked(data.mobileFavorites).mockResolvedValueOnce({
      items: [item],
      total: 1,
      page: 1,
      pages: 1,
    });
    vi.mocked(data.backfillFavoriteMeta).mockResolvedValueOnce(new Map());
    await renderMobilePanelAsync('u1', 'tok', 'favorites', 'https://ghtrending.cyou');
    expect(data.ensureRepoMeta).toHaveBeenCalledWith('old/repo', 'gho_test');

    hoisted.expired = true;
    vi.mocked(data.ensureRepoMeta).mockClear();
    vi.mocked(data.backfillFavoriteMeta).mockClear();
    vi.mocked(data.mobileFavorites).mockResolvedValueOnce({
      items: [item],
      total: 1,
      page: 1,
      pages: 1,
    });
    vi.mocked(data.backfillFavoriteMeta).mockResolvedValueOnce(new Map());
    await renderMobilePanelAsync('u1', 'tok', 'favorites', 'https://ghtrending.cyou');
    expect(data.backfillFavoriteMeta).toHaveBeenLastCalledWith(['old/repo'], undefined);
    expect(data.ensureRepoMeta).toHaveBeenLastCalledWith('old/repo', undefined);
  });

  it('补拉确认是 0 星：也显示 ★ 0，而不是当作未知藏起来', async () => {
    const data = await import('../src/panel/mobile-data');
    vi.mocked(data.mobileFavorites).mockResolvedValueOnce({
      items: [
        { fullName: 'zero/repo', description: '一个仓库', stars: 0, htmlUrl: 'https://github.com/zero/repo', language: 'Go' },
      ],
      total: 1,
      page: 1,
      pages: 1,
    });
    vi.mocked(data.backfillFavoriteMeta).mockResolvedValueOnce(
      new Map([
        [
          'zero/repo',
          {
            fullName: 'zero/repo',
            description: null,
            language: null,
            stars: 0,
          },
        ],
      ]),
    );

    const html = await renderMobilePanelAsync('u1', 'tok', 'favorites', 'https://ghtrending.cyou');

    expect(html).toContain('★ 0');
  });

  it('只有一页就不摆分页条', async () => {
    const html = await renderMobilePanelAsync('u1', 'tok', 'favorites', 'https://ghtrending.cyou');
    expect(html).not.toContain('class="pager"');
    expect(html).toContain('我的收藏 · <span id="fav-total">1</span>');
  });

  it('往期简报收成一行，点开才是那几天推过的仓库', async () => {
    hoisted.sent = [
      {
        date: '2026-12-02',
        items: [{ fullName: 'old/repo', description: '上周推过的', stars: 500, htmlUrl: 'https://github.com/old/repo', language: 'Go' }],
      },
    ];
    const html = await renderMobilePanelAsync('u1', 'tok', 'trending', 'https://ghtrending.cyou');
    expect(html).toContain('class="daylabel">往期简报<');
    expect(html).toContain('id="sent-fold"');
    expect(html).toContain('展开最近 1 期');
    expect(html).toContain('old/repo');
    expect(html).toContain('12-02');
    // 存根里本来就有中文简介，往期不该只剩「名字 + 星数」
    expect(html).toContain('class="sr-desc">上周推过的');
    expect(html).toContain('★ 500');
  });

  it('中文界面往期简报不显示英文简介；简介和仓库名都全文换行不截断', async () => {
    const longName = 'serhii-londar/open-source-mac-os-apps';
    const longZh =
      '一个很长很长的中文简介，需要在往期里完整换行显示，不能被省略号截断，也不能有的换行有的被截断。';
    hoisted.sent = [
      {
        date: '2026-12-02',
        items: [
          {
            fullName: 'old/en',
            description: 'The agent that grows with you',
            descriptionEn: 'The agent that grows with you',
            stars: 10,
            htmlUrl: 'https://github.com/old/en',
            language: 'TypeScript',
          },
          {
            fullName: longName,
            description: longZh,
            descriptionEn: 'Long repo',
            stars: 20,
            htmlUrl: `https://github.com/${longName}`,
            language: 'Swift',
          },
        ],
      },
    ];
    const html = await renderMobilePanelAsync('u1', 'tok', 'trending', 'https://ghtrending.cyou');
    expect(html).not.toContain('The agent that grows with you');
    expect(html).toContain(`class="sr-desc">${longZh}</span>`);
    expect(html).toContain(
      '.sent-row .sr-name{display:block;overflow-wrap:anywhere;word-break:break-word;}',
    );
    expect(html).toContain(
      '.sent-row .sr-desc{display:block;overflow-wrap:anywhere;word-break:break-word;',
    );
    expect(html).not.toContain('.sent-row .sr-desc{display:-webkit-box');
  });

  it('当天的那期不重复出现在往期里', async () => {
    hoisted.sent = [
      {
        date: shanghaiToday(),
        items: [{ fullName: 'today/repo', stars: 1, htmlUrl: 'https://github.com/today/repo', language: null }],
      },
    ];
    const html = await renderMobilePanelAsync('u1', 'tok', 'trending', 'https://ghtrending.cyou');
    expect(html).not.toContain('class="daylabel">往期简报<');
  });

  it('机会页有「换一批」，并写明今天还剩几次', async () => {
    hoisted.archives = [{ date: '2026-12-02', candidates: [CAND] }];
    const html = await renderMobilePanelAsync('u1', 'tok', 'opportunity', 'https://ghtrending.cyou');
    expect(html).toContain('data-shuffle="1"');
    expect(html).toContain('今天还能换 3 次');
    expect(html).toContain('action=shuffle');
  });

  it('换满了按钮变灰，并说明明天再来', async () => {
    hoisted.shuffleLeft = 0;
    hoisted.archives = [{ date: '2026-12-02', candidates: [CAND] }];
    const html = await renderMobilePanelAsync('u1', 'tok', 'opportunity', 'https://ghtrending.cyou');
    expect(html).toMatch(/data-shuffle="1" disabled/);
    expect(html).toContain('今天换够了');
  });

  it('配图 URL 带签名，端点不再是谁都能调的图片代理', async () => {
    hoisted.archives = [{ date: '2026-12-02', candidates: [CAND] }];
    const html = await renderMobilePanelAsync('u1', 'tok', 'opportunity', 'https://ghtrending.cyou');
    expect(html).toMatch(/view=og-pixel&repo=o%2Fr&s=[\w-]{16}/);
  });

  it('非法 tab 回落到机会', () => {
    const html = renderMobilePanel('u1', 'tok', 'evil<script>', '');
    expect(html).toContain('class="tab on"');
    expect(html).not.toContain('evil<script>');
  });

});
