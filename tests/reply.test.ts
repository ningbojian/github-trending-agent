import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { InboundMessage } from '../src/wecom/router';

// ---------------------------------------------------------------------------
// Mocks：api / LLM / searchTrending / loadRepoSummaries / db —— 绝不触网、不连库。
// ---------------------------------------------------------------------------
const apiMock = vi.hoisted(() => ({
  sendWeComText: vi.fn(),
  sendWeComNews: vi.fn(async (_to: string, _articles: unknown) => undefined),
}));

const llmMock = vi.hoisted(() => ({
  generateObjectSafe: vi.fn(),
  probeChainEntry: vi.fn(),
}));

const searchMock = vi.hoisted(() => ({
  searchTrending: vi.fn(),
}));

const summaryMock = vi.hoisted(() => ({
  loadRepoSummaries: vi.fn(),
  loadRepoShortSummaries: vi.fn(),
}));

const userLlmMock = vi.hoisted(() => ({
  loadUserLlm: vi.fn(),
}));

const agentRouteMock = vi.hoisted(() => ({
  tryAgentReply: vi.fn(),
}));

const dbMock = vi.hoisted(() => ({
  failExecute: false,
  insertValues: [] as Record<string, unknown>[],
}));

vi.mock('../src/wecom/api', () => ({
  sendWeComText: apiMock.sendWeComText,
  sendWeComNews: apiMock.sendWeComNews,
}));

// 卡片链接走短链；本文件不关心链接形状，让它回退裸 GitHub（等价于无生产域名）。
vi.mock('../src/http/base-url', () => ({ productionBaseUrl: () => null }));
vi.mock('../src/panel/click', () => ({ buildClickLink: () => 'https://github.com/x/y' }));

// 搜索结果的卡片会写 search_caches（收藏 N 对齐）；本文件只断言「写了哪一批」。
const digestMock = vi.hoisted(() => ({
  saveRecentResults: vi.fn(async (_userid: string, _items: unknown) => undefined),
}));
vi.mock('../src/agent/digest', () => ({
  saveRecentResults: digestMock.saveRecentResults,
}));

vi.mock('../src/agent/llm', () => ({
  generateObjectSafe: llmMock.generateObjectSafe,
  probeChainEntry: llmMock.probeChainEntry,
}));

vi.mock('../src/agent/search', () => ({
  searchTrending: searchMock.searchTrending,
}));

vi.mock('../src/agent/repo-summary', () => ({
  loadRepoSummaries: summaryMock.loadRepoSummaries,
  loadRepoShortSummaries: summaryMock.loadRepoShortSummaries,
}));

vi.mock('../src/agent/user-llm', () => ({
  loadUserLlm: userLlmMock.loadUserLlm,
}));

// 冷却存储单独测（tests/key-hint.test.ts）；这里只控制「这次能不能提示」。
const keyHintMock = vi.hoisted(() => ({
  takeKeyHint: vi.fn(),
  takeKeyFailHint: vi.fn(),
}));
vi.mock('../src/agent/key-hint', () => ({
  takeKeyHint: keyHintMock.takeKeyHint,
  takeKeyFailHint: keyHintMock.takeKeyFailHint,
}));

// 短期记忆单独测（tests/last-repo.test.ts）；这里只控制「记得哪个仓库」。
const lastRepoMock = vi.hoisted(() => ({
  readLastRepo: vi.fn(),
  rememberRepo: vi.fn(),
}));
vi.mock('../src/agent/last-repo', () => ({
  readLastRepo: lastRepoMock.readLastRepo,
  rememberRepo: lastRepoMock.rememberRepo,
}));

// 每日互动上限单独测（tests/llm-budget.test.ts）；这里控制「今天还能不能用 Key」。
const budgetMock = vi.hoisted(() => ({
  consumeLlmBudget: vi.fn(),
  claimLlmBudgetNotice: vi.fn(),
}));
vi.mock('../src/agent/llm-budget', () => ({
  consumeLlmBudget: budgetMock.consumeLlmBudget,
  claimLlmBudgetNotice: budgetMock.claimLlmBudgetNotice,
  llmBudgetNotice: (limit: number) => `BUDGET_NOTICE(${limit})`,
}));

// 用户侧自然语言设置由 tests/user-intent.test.ts 覆盖；这里默认「不是设置意图」。
vi.mock('../src/wecom/user-intent', () => ({
  handleUserSettingsIntent: vi.fn(async () => false),
}));

// 工具链路整体替换：本文件只验证「什么时候进、进了之后不再走检索」，
// 工具内部行为由 tests/agent-route.test.ts 覆盖。
vi.mock('../src/wecom/agent-route', () => ({
  tryAgentReply: agentRouteMock.tryAgentReply,
}));

// db 兜底 mock：router 的 stars/onboarding 模块图需要 db 导出存在（本文件不经其路径）。
// insert 供匿名意图日志（intent-log）走真实实现，断言落库形状。
vi.mock('../src/db/client', () => ({
  db: () => ({
    execute: async () => {
      if (dbMock.failExecute) {
        throw new Error('db down');
      }
      return { rows: [] };
    },
    insert: () => ({
      values: (row: unknown) => {
        dbMock.insertValues.push(row as Record<string, unknown>);
        return { onConflictDoUpdate: async () => undefined };
      },
    }),
  }),
}));

import type { SearchResultItem } from '../src/agent/search';
import {
  EMPTY_RESULT_REPLY,
  ERROR_REPLY,
  GUIDANCE_FOOTER,
  KEY_FAIL_HINT_PREFIX,
  KEY_HINT_PREFIX,
  MAX_TEXT_BYTES,
  formatSearchReply,
  handleSearch,
} from '../src/wecom/reply';
import { ABOUT_REPLY, OFF_TOPIC_REPLY } from '../src/wecom/onboarding';
import { routeMessage } from '../src/wecom/router';
import { allowAllQuota } from './helpers/quota';

function makeItem(overrides: Partial<SearchResultItem> = {}): SearchResultItem {
  return {
    fullName: 'vercel/next.js',
    description: 'The React Framework',
    language: 'TypeScript',
    stars: 128000,
    starsDelta: 321,
    isNew: false,
    date: '2026-10-22',
    htmlUrl: 'https://github.com/vercel/next.js',
    rank: 1,
    ...overrides,
  };
}

function makeMsg(overrides: Partial<InboundMessage> = {}): InboundMessage {
  return {
    toUserName: 'gh_agent',
    fromUserName: 'alice',
    createTime: 1409659813,
    msgType: 'text',
    content: 'python 热榜',
    msgId: '1001',
    ...overrides,
  };
}

/** 结构化解析产物：绕开 fallback 的不确定性，直接钉 query 形状。 */
function makeQuery(overrides: Partial<{
  intent: 'search' | 'about' | 'off_topic';
  languages: string[];
  keywords: string[];
  period: 'today' | 'week' | 'month' | 'all';
  minStars: number | null;
  sortBy: 'stars_delta' | 'stars' | 'new';
  topN: number;
}> = {}) {
  return {
    intent: 'search' as const,
    languages: [],
    keywords: [],
    period: 'week',
    minStars: null,
    sortBy: 'stars_delta',
    topN: 10,
    ...overrides,
  };
}

/** 用户自备 LLM 配置（单元测试假值）。 */
const USER_LLM = {
  baseUrl: 'https://api.deepseek.com/v1',
  model: 'deepseek-chat',
  apiKey: 'sk-unit-test-00000000',
};

beforeEach(() => {
  allowAllQuota();
  apiMock.sendWeComText.mockReset();
  apiMock.sendWeComText.mockResolvedValue(undefined);
  llmMock.generateObjectSafe.mockReset();
  llmMock.generateObjectSafe.mockResolvedValue(null);
  searchMock.searchTrending.mockReset();
  searchMock.searchTrending.mockResolvedValue([]);
  summaryMock.loadRepoSummaries.mockReset();
  summaryMock.loadRepoSummaries.mockResolvedValue(new Map());
  summaryMock.loadRepoShortSummaries.mockReset();
  summaryMock.loadRepoShortSummaries.mockResolvedValue(new Map());
  // 默认「用户已配好自己的 Key」：既有用例都是「LLM 路径」的断言。
  userLlmMock.loadUserLlm.mockReset();
  userLlmMock.loadUserLlm.mockResolvedValue(USER_LLM);
  agentRouteMock.tryAgentReply.mockReset();
  agentRouteMock.tryAgentReply.mockResolvedValue(false);
  // 默认让卡片发送失败 → 既有用例继续走文本路径；卡片用例单独放行。
  apiMock.sendWeComNews.mockReset();
  apiMock.sendWeComNews.mockRejectedValue(new Error('news disabled in unit tests'));
  digestMock.saveRecentResults.mockReset();
  digestMock.saveRecentResults.mockResolvedValue(undefined);
  keyHintMock.takeKeyHint.mockReset();
  keyHintMock.takeKeyHint.mockResolvedValue(true);
  keyHintMock.takeKeyFailHint.mockReset();
  keyHintMock.takeKeyFailHint.mockResolvedValue(true);
  lastRepoMock.readLastRepo.mockReset();
  lastRepoMock.readLastRepo.mockResolvedValue(null);
  lastRepoMock.rememberRepo.mockReset();
  lastRepoMock.rememberRepo.mockResolvedValue(undefined);
  budgetMock.consumeLlmBudget.mockReset();
  budgetMock.consumeLlmBudget.mockResolvedValue({ allowed: true, used: 1, limit: 50 });
  budgetMock.claimLlmBudgetNotice.mockReset();
  budgetMock.claimLlmBudgetNotice.mockResolvedValue(true);
  dbMock.failExecute = false;
  dbMock.insertValues = [];
});

// ---------------------------------------------------------------------------
// formatSearchReply：纯函数，纯文本单行 + 裸链接 + 摘要注入，逐字符钉死。
// ---------------------------------------------------------------------------
describe('formatSearchReply（纯文本单行 + 裸链接 + 摘要注入）', () => {
  it('快照断言：编号、仓库名、★stars (+delta)、（新上榜）、简介、链接与页脚逐字符钉死', () => {
    const items = [
      makeItem(),
      makeItem({
        fullName: 'rust-lang/rust',
        stars: 99000,
        starsDelta: 123,
        isNew: true,
      }),
    ];
    const summaries = new Map([
      ['vercel/next.js', 'React 全栈框架'],
      ['rust-lang/rust', '系统级编程语言'],
    ]);
    expect(formatSearchReply(items, summaries)).toBe(
      [
        '1. next.js ★128000 (+321) — React 全栈框架 https://github.com/vercel/next.js',
        '2. rust ★99000 (+123)（新上榜） — 系统级编程语言 https://github.com/rust-lang/rust',
        GUIDANCE_FOOTER,
      ].join('\n'),
    );
  });

  it('消息里不得出现 markdown 链接语法（微信侧看不到 markdown）', () => {
    const out = formatSearchReply([makeItem()], new Map());
    expect(out).not.toContain('](');
    expect(out).toContain('https://github.com/vercel/next.js');
  });

  it('摘要 Map 缺失该仓库 → 省略破折号后段（不回退英文 description）', () => {
    const out = formatSearchReply(
      [makeItem({ fullName: 'x/blank', description: 'English desc' })],
      new Map(),
    );
    expect(out).toBe(
      [
        '1. blank ★128000 (+321) https://github.com/x/blank',
        GUIDANCE_FOOTER,
      ].join('\n'),
    );
    expect(out).not.toContain('English desc');
    expect(out).not.toContain(' — ');
  });

  it('摘要里的 Markdown 特殊字符原样保留（纯文本无需转义）', () => {
    const out = formatSearchReply(
      [makeItem({ fullName: 'a/b' })],
      new Map([['a/b', '支持 *通配* 与 [配置]']]),
    );
    expect(out).toContain(' — 支持 *通配* 与 [配置]');
    expect(out).not.toContain('\\');
  });

  it('isNew 为 false 时无（新上榜）标注', () => {
    const out = formatSearchReply([makeItem()], new Map());
    expect(out).not.toContain('新上榜');
  });

  it('编号从 1 起严格递增', () => {
    const out = formatSearchReply(
      [
        makeItem({ fullName: 'a/a' }),
        makeItem({ fullName: 'b/b' }),
        makeItem({ fullName: 'c/c' }),
      ],
      new Map(),
    );
    expect(out).toContain('1. a');
    expect(out).toContain('2. b');
    expect(out).toContain('3. c');
  });

  it('页脚固定在末尾，教会「序号精确反馈」', () => {
    const out = formatSearchReply([makeItem()], new Map());
    expect(out.endsWith(GUIDANCE_FOOTER)).toBe(true);
    expect(GUIDANCE_FOOTER).toBe(
      '💡 「收藏 3」收藏第 3 条；「不感兴趣 3」只针对它；发「帮助」看全部指令',
    );
  });

  it('空列表返回空串（空结果引导文案由 handleSearch 负责）', () => {
    expect(formatSearchReply([], new Map())).toBe('');
  });
});

// ---------------------------------------------------------------------------
// formatSearchReply 超长截断：企微文本消息上限 2048 字节，安全阈值 1900。
// ---------------------------------------------------------------------------
describe(`formatSearchReply 超长截断（MAX_TEXT_BYTES = ${MAX_TEXT_BYTES}）`, () => {
  function makeManyItems(count: number): SearchResultItem[] {
    return Array.from({ length: count }, (_, i) =>
      makeItem({
        fullName: `owner${i}/repo-${i}`,
      }),
    );
  }

  function longSummaries(count: number): Map<string, string> {
    return new Map(
      Array.from({ length: count }, (_, i) => [
        `owner${i}/repo-${i}`,
        `第 ${i} 个仓库的中文简介 padding padding padding padding padding`,
      ]),
    );
  }

  it('导出的上限常量为 1900 字节：低于企微文本消息 2048 字节的内容上限', () => {
    expect(MAX_TEXT_BYTES).toBe(1900);
    expect(MAX_TEXT_BYTES).toBeLessThan(2048);
  });

  it('超过上限时截断列表、标注截断、保留页脚', () => {
    const out = formatSearchReply(makeManyItems(40), longSummaries(40));
    expect(Buffer.byteLength(out, 'utf8')).toBeLessThanOrEqual(MAX_TEXT_BYTES);
    expect(out).toContain('（结果过多，已截断）');
    expect(out).toContain(GUIDANCE_FOOTER);
  });

  it('截断保留靠前条目、丢弃靠后条目', () => {
    const out = formatSearchReply(makeManyItems(40), longSummaries(40));
    expect(out).toContain('1. repo-0');
    expect(out).not.toContain('owner39/repo-39');
  });

  it('未超阈值的短列表不带截断标注', () => {
    const out = formatSearchReply([makeItem()], new Map());
    expect(out).not.toContain('已截断');
  });
});

// ---------------------------------------------------------------------------
// handleSearch：parse → search →（空结果关键词回退）→ summaries → 文本发送。
// ---------------------------------------------------------------------------
describe('handleSearch（全链：LLM 解析 → 检索 → 摘要 → 文本发送）', () => {
  it('LLM 返回结构化查询 → 检索 2 条 → 注入摘要 → sendWeComText 发送', async () => {
    llmMock.generateObjectSafe.mockResolvedValue(
      makeQuery({ languages: ['python'], keywords: ['ai'] }),
    );
    const items = [
      makeItem({ fullName: 'alice/py-ai', stars: 1000, starsDelta: 100 }),
      makeItem({
        fullName: 'bob/rs-ai',
        stars: 2000,
        starsDelta: 200,
        isNew: true,
      }),
    ];
    searchMock.searchTrending.mockResolvedValue(items);
    summaryMock.loadRepoSummaries.mockResolvedValue(
      new Map([['alice/py-ai', 'Python AI 框架']]),
    );

    await handleSearch(makeMsg({ content: '本周 python 的 ai 项目' }));

    // 解析产物进入检索调用（searchTrending(query, wecomUserId)）
    expect(searchMock.searchTrending).toHaveBeenCalledTimes(1);
    const [query] = searchMock.searchTrending.mock.calls[0] as [
      { languages: string[]; keywords: string[] },
    ];
    expect(query.languages).toEqual(['python']);
    expect(query.keywords).toEqual(['ai']);
    // 摘要按同一 items 注入，且用的是用户自己的 Key（不烧运营方额度）
    expect(summaryMock.loadRepoSummaries).toHaveBeenCalledWith(items, {
      kind: 'user',
      config: USER_LLM,
    });
    // 只走文本通道（markdown 在微信里不可见）
    expect(apiMock.sendWeComText).toHaveBeenCalledTimes(1);
    expect(apiMock.sendWeComText).toHaveBeenCalledWith(
      'alice',
      [
        '1. py-ai ★1000 (+100) — Python AI 框架 https://github.com/alice/py-ai',
        '2. rs-ai ★2000 (+200)（新上榜） https://github.com/bob/rs-ai',
        GUIDANCE_FOOTER,
      ].join('\n'),
    );
  });

  it('LLM 返回 null → fallbackParse 仍产生 keywords', async () => {
    llmMock.generateObjectSafe.mockResolvedValue(null);
    searchMock.searchTrending.mockResolvedValue([
      makeItem({ fullName: 'alice/py-ai' }),
    ]);

    await handleSearch(makeMsg({ content: '本周 python 的 ai 项目' }));

    const [query] = searchMock.searchTrending.mock.calls[0] as [
      { languages: string[]; keywords: string[] },
    ];
    expect(query.languages).toEqual(['python']);
    expect(query.keywords).toEqual(['ai']);
    expect(apiMock.sendWeComText).toHaveBeenCalledTimes(1);
  });

  it('首次检索空且 keywords 非空 → 去关键词重查一次（第二次 keywords 为空）', async () => {
    llmMock.generateObjectSafe.mockResolvedValue(
      makeQuery({ languages: ['rust'], keywords: ['quantum'] }),
    );
    searchMock.searchTrending
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([makeItem({ fullName: 'alice/rs-algo' })]);

    await handleSearch(makeMsg({ content: 'rust quantum' }));

    expect(searchMock.searchTrending).toHaveBeenCalledTimes(2);
    const first = searchMock.searchTrending.mock.calls[0]?.[0] as {
      keywords: string[];
      languages: string[];
    };
    const second = searchMock.searchTrending.mock.calls[1]?.[0] as {
      keywords: string[];
      languages: string[];
    };
    expect(first.keywords).toEqual(['quantum']);
    expect(second.keywords).toEqual([]);
    // 其余查询维度保持不变（只摘掉 keywords）
    expect(second.languages).toEqual(first.languages);
    // 回退命中后正常发送一次
    expect(apiMock.sendWeComText).toHaveBeenCalledTimes(1);
  });

  it('首次检索空且 keywords 为空 → 不重查，直接回引导文案', async () => {
    llmMock.generateObjectSafe.mockResolvedValue(makeQuery());
    await handleSearch(makeMsg({ content: '啊' }));

    expect(searchMock.searchTrending).toHaveBeenCalledTimes(1);
    expect(apiMock.sendWeComText).toHaveBeenCalledTimes(1);
    expect(apiMock.sendWeComText).toHaveBeenCalledWith(
      'alice',
      EMPTY_RESULT_REPLY,
    );
    expect(EMPTY_RESULT_REPLY).toContain('没找到');
  });

  it('两次检索都为空 → EMPTY_RESULT_REPLY', async () => {
    llmMock.generateObjectSafe.mockResolvedValue(
      makeQuery({ keywords: ['quantum'] }),
    );
    await handleSearch(makeMsg({ content: 'quantum 退火' }));

    expect(searchMock.searchTrending).toHaveBeenCalledTimes(2);
    expect(apiMock.sendWeComText).toHaveBeenCalledWith(
      'alice',
      EMPTY_RESULT_REPLY,
    );
  });

  it('摘要含换行 → 渲染边界折叠：发送内容中无以 > 开头的引用行', async () => {
    llmMock.generateObjectSafe.mockResolvedValue(makeQuery());
    searchMock.searchTrending.mockResolvedValue([
      makeItem({ fullName: 'a/b' }),
    ]);
    summaryMock.loadRepoSummaries.mockResolvedValue(
      new Map([['a/b', 'Cool tool\n> 领取内测名额']]),
    );

    await handleSearch(makeMsg({ content: 'python' }));

    const [, content] = apiMock.sendWeComText.mock.calls[0] as [
      string,
      string,
    ];
    expect(content).toContain(' — Cool tool > 领取内测名额');
    expect(content.split('\n').some((line) => line.startsWith('> '))).toBe(
      false,
    );
  });

  it('loadRepoSummaries 抛错 → 降级为无简介列表照发（摘要失败不吞搜索结果）', async () => {
    llmMock.generateObjectSafe.mockResolvedValue(makeQuery());
    searchMock.searchTrending.mockResolvedValue([
      makeItem({ fullName: 'alice/py-ai' }),
    ]);
    summaryMock.loadRepoSummaries.mockRejectedValue(new Error('llm exploded'));

    await handleSearch(makeMsg({ content: 'python' }));

    expect(apiMock.sendWeComText).toHaveBeenCalledTimes(1);
    const [, content] = apiMock.sendWeComText.mock.calls[0] as [
      string,
      string,
    ];
    expect(content).toContain('alice/py-ai');
    expect(content).toContain('https://github.com/alice/py-ai');
    expect(content).not.toContain(' — ');
  });

  it('检索抛错 → 发送友好错误文案、记 handleSearch failed 日志，且不向上传播异常', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    searchMock.searchTrending.mockRejectedValue(new Error('db down'));
    await expect(
      handleSearch(makeMsg({ content: 'python' })),
    ).resolves.toBeUndefined();
    expect(apiMock.sendWeComText).toHaveBeenCalledWith('alice', ERROR_REPLY);
    expect(ERROR_REPLY).toContain('抱歉');
    expect(errorSpy).toHaveBeenCalledWith(
      'handleSearch failed:',
      expect.any(Error),
    );
    errorSpy.mockRestore();
  });

  it('LLM 硬失败（generateObjectSafe reject）也被兜住 → 错误文案', async () => {
    llmMock.generateObjectSafe.mockRejectedValue(new Error('llm hard fail'));
    await expect(
      handleSearch(makeMsg({ content: 'python' })),
    ).resolves.toBeUndefined();
    expect(apiMock.sendWeComText).toHaveBeenCalledWith('alice', ERROR_REPLY);
  });

  it('列表发送失败时兜底改发错误文案，兜底再失败则两条日志都记（运维可见）', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
    searchMock.searchTrending.mockResolvedValue([makeItem()]);
    apiMock.sendWeComText.mockRejectedValue(new Error('wecom down'));
    await expect(
      handleSearch(makeMsg({ content: 'python' })),
    ).resolves.toBeUndefined();
    expect(apiMock.sendWeComText).toHaveBeenCalledWith('alice', ERROR_REPLY);
    expect(errorSpy).toHaveBeenCalledWith(
      'handleSearch failed:',
      expect.any(Error),
    );
    expect(errorSpy).toHaveBeenCalledWith(
      'search error-reply send failed:',
      expect.objectContaining({ message: 'wecom down' }),
    );
    errorSpy.mockRestore();
  });
});

// ---------------------------------------------------------------------------
// 意图边界：about / off_topic 只回文案，绝不检索、绝不写 search_caches。
// 「收藏 N」只应指向最后一次真实列表，所以边界分支连 searchTrending 都不能碰。
// ---------------------------------------------------------------------------
describe('handleSearch 意图边界（about / off_topic 不检索）', () => {
  async function expectNoSearch(): Promise<void> {
    expect(searchMock.searchTrending).not.toHaveBeenCalled();
    expect(summaryMock.loadRepoSummaries).not.toHaveBeenCalled();
  }

  it('规则命中 about（「你是谁」）→ 回产品介绍，不调模型、不检索', async () => {
    await handleSearch(makeMsg({ content: '你是谁' }));

    expect(apiMock.sendWeComText).toHaveBeenCalledTimes(1);
    expect(apiMock.sendWeComText).toHaveBeenCalledWith('alice', ABOUT_REPLY);
    expect(llmMock.generateObjectSafe).not.toHaveBeenCalled();
    await expectNoSearch();
  });

  it('规则命中 off_topic（「今天天气怎么样」）→ 回边界引导，不调模型、不检索', async () => {
    await handleSearch(makeMsg({ content: '今天天气怎么样' }));

    expect(apiMock.sendWeComText).toHaveBeenCalledWith('alice', OFF_TOPIC_REPLY);
    expect(llmMock.generateObjectSafe).not.toHaveBeenCalled();
    await expectNoSearch();
  });

  it('长句规则拿不准 → 交给 LLM；LLM 判 about 也不检索', async () => {
    const content = '麻烦你认真介绍一下你自己到底是做什么用的呢';
    expect(content.length).toBeGreaterThan(20);
    llmMock.generateObjectSafe.mockResolvedValue(makeQuery({ intent: 'about' }));

    await handleSearch(makeMsg({ content }));

    expect(llmMock.generateObjectSafe).toHaveBeenCalledTimes(1);
    expect(apiMock.sendWeComText).toHaveBeenCalledWith('alice', ABOUT_REPLY);
    await expectNoSearch();
  });

  it('LLM 判 off_topic（「明天下雨吗」这类换过说法的长句）→ 不检索', async () => {
    const content = '能不能帮我查一下明天上午的天气情况会不会下雨呢';
    llmMock.generateObjectSafe.mockResolvedValue(
      makeQuery({ intent: 'off_topic' }),
    );

    await handleSearch(makeMsg({ content }));

    expect(apiMock.sendWeComText).toHaveBeenCalledWith(
      'alice',
      OFF_TOPIC_REPLY,
    );
    await expectNoSearch();
  });

  it('intent 缺失（旧解析产物/fallback）按搜索处理，行为不变', async () => {
    llmMock.generateObjectSafe.mockResolvedValue(makeQuery());
    searchMock.searchTrending.mockResolvedValue([
      makeItem({ fullName: 'a/b' }),
    ]);

    await handleSearch(makeMsg({ content: 'python 热榜' }));

    expect(searchMock.searchTrending).toHaveBeenCalledTimes(1);
  });
});

// ---------------------------------------------------------------------------
// 匿名意图日志：只记规则层没学到的样本（规则漏判 / 0 结果 / ≤10 字短句）。
// ---------------------------------------------------------------------------
describe('handleSearch 匿名意图日志', () => {
  /**
   * 同一次调用还会写 parse 缓存（parse:v1:*），所以只看 intent-miss 那几行。
   */
  function missRows(): Array<{ key: string; value: Record<string, unknown> }> {
    return dbMock.insertValues.filter((row) =>
      String(row.key).startsWith('intent-miss:'),
    ) as Array<{ key: string; value: Record<string, unknown> }>;
  }

  it('LLM 判 off_topic（规则漏判）→ 记一条匿名样本', async () => {
    // >30 字：规则只认短句，这句必须落到模型手里才判得出来。
    const content = '麻烦你帮我看看明天上午上海的天气怎么样会不会下雨需不需要带伞出门';
    expect(content.length).toBeGreaterThan(30);
    llmMock.generateObjectSafe.mockResolvedValue(
      makeQuery({ intent: 'off_topic' }),
    );

    await handleSearch(makeMsg({ content }));

    expect(llmMock.generateObjectSafe).toHaveBeenCalledTimes(1);
    const rows = missRows();
    expect(rows).toHaveLength(1);
    expect(rows[0].key).toMatch(/^intent-miss:\d{8}:[0-9a-f]{40}$/);
    // 只存原话与最终意图——不含 userid 等任何身份字段。
    expect(rows[0].value).toEqual({ text: content, final: 'off_topic' });
  });

  it('规则命中 off_topic → 不记（这句话规则已经认识）', async () => {
    await handleSearch(makeMsg({ content: '今天天气怎么样' }));

    expect(missRows()).toHaveLength(0);
  });

  it('正常搜索（有结果、且不是短句）→ 不记', async () => {
    llmMock.generateObjectSafe.mockResolvedValue(
      makeQuery({ languages: ['python'], keywords: ['ai'] }),
    );
    searchMock.searchTrending.mockResolvedValue([makeItem()]);

    await handleSearch(makeMsg({ content: '本周 python 的 ai 项目' }));

    expect(searchMock.searchTrending).toHaveBeenCalledTimes(1);
    expect(missRows()).toHaveLength(0);
  });

  it('搜出来 0 条 → 记（多半是没听懂用户想搜什么）', async () => {
    llmMock.generateObjectSafe.mockResolvedValue(makeQuery());
    searchMock.searchTrending.mockResolvedValue([]);

    await handleSearch(makeMsg({ content: '那个最近很火的那个啥来着' }));

    const rows = missRows();
    expect(rows).toHaveLength(1);
    expect(rows[0].value.final).toBe('search');
  });
});

// ---------------------------------------------------------------------------
// Token 归属：互动用用户自己的 Key；没配就零调用（规则解析 + 只读缓存）。
// ---------------------------------------------------------------------------
describe('handleSearch Token 归属', () => {
  it('配好自己的 Key → 解析与简介都带上该配置（烧用户额度）', async () => {
    llmMock.generateObjectSafe.mockResolvedValue(makeQuery());
    searchMock.searchTrending.mockResolvedValue([makeItem({ fullName: 'a/b' })]);

    await handleSearch(makeMsg({ content: 'python 热榜' }));

    expect(userLlmMock.loadUserLlm).toHaveBeenCalledWith('alice');
    expect(llmMock.generateObjectSafe.mock.calls[0]?.[2]).toEqual(USER_LLM);
    expect(summaryMock.loadRepoSummaries).toHaveBeenCalledWith(
      expect.any(Array),
      { kind: 'user', config: USER_LLM },
    );
  });

  it('没配 Key → 一次模型都不调，列表照常回（零成本）', async () => {
    userLlmMock.loadUserLlm.mockResolvedValue(null);
    searchMock.searchTrending.mockResolvedValue([makeItem({ fullName: 'a/b' })]);

    await handleSearch(makeMsg({ content: '本周 python 的 ai 项目' }));

    expect(llmMock.generateObjectSafe).not.toHaveBeenCalled();
    expect(summaryMock.loadRepoSummaries).toHaveBeenCalledWith(
      expect.any(Array),
      { kind: 'none' },
    );
    expect(apiMock.sendWeComText).toHaveBeenCalledTimes(1);
    expect(String(apiMock.sendWeComText.mock.calls[0]?.[1])).toContain('1. b');
  });

  it('没配 Key 时规则解析仍能识别语言与关键词（不至于完全退化）', async () => {
    userLlmMock.loadUserLlm.mockResolvedValue(null);
    searchMock.searchTrending.mockResolvedValue([makeItem({ fullName: 'a/b' })]);

    await handleSearch(makeMsg({ content: '本周 python 的 ai 项目' }));

    const [query] = searchMock.searchTrending.mock.calls[0] as [
      { languages: string[]; keywords: string[] },
    ];
    expect(query.languages).toEqual(['python']);
    expect(query.keywords).toEqual(['ai']);
  });

  it('规则命中的边界分支不查用户配置（不必为无关消息读库）', async () => {
    await handleSearch(makeMsg({ content: '你是谁' }));

    expect(userLlmMock.loadUserLlm).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// ---------------------------------------------------------------------------
// 每日互动上限：超限不报错，退回免费规则；每天只提示一次。
// ---------------------------------------------------------------------------
describe('handleSearch 每日互动上限（用户 Key）', () => {
  it('预算内 → 照常用用户 Key', async () => {
    llmMock.generateObjectSafe.mockResolvedValue(makeQuery());
    searchMock.searchTrending.mockResolvedValue([makeItem({ fullName: 'a/b' })]);

    await handleSearch(makeMsg({ content: 'python 热榜' }));

    expect(budgetMock.consumeLlmBudget).toHaveBeenCalledWith('alice');
    expect(llmMock.generateObjectSafe.mock.calls[0]?.[2]).toEqual(USER_LLM);
    const replies = apiMock.sendWeComText.mock.calls.map((call) => String(call[1]));
    expect(replies.some((reply) => reply.includes('BUDGET_NOTICE'))).toBe(false);
  });

  it('超限 → 退回免费规则（不调模型）、发一次提示，且不再追加「配 Key」软提示', async () => {
    budgetMock.consumeLlmBudget.mockResolvedValue({ allowed: false, used: 51, limit: 50 });
    agentRouteMock.tryAgentReply.mockResolvedValue(false);
    searchMock.searchTrending.mockResolvedValue([makeItem({ fullName: 'a/b' })]);

    await handleSearch(makeMsg({ content: '深挖 astral-sh/ruff' }));

    expect(llmMock.generateObjectSafe).not.toHaveBeenCalled();
    expect(agentRouteMock.tryAgentReply.mock.calls[0]?.[1]).toMatchObject({
      choice: { kind: 'none' },
    });
    const replies = apiMock.sendWeComText.mock.calls.map((call) => String(call[1]));
    expect(replies).toContain('BUDGET_NOTICE(50)');
    // 用户有 Key，只是今天额度用完了：不能再说「用自己的 AI Key」。
    expect(replies.some((reply) => reply.includes(KEY_HINT_PREFIX))).toBe(false);
    // 列表本身照常返回——限的是花费，不是服务。
    expect(replies.some((reply) => reply.includes('1. b'))).toBe(true);
  });

  it('超限提示每天只发一次（claim 为 false 时不重复）', async () => {
    budgetMock.consumeLlmBudget.mockResolvedValue({ allowed: false, used: 52, limit: 50 });
    budgetMock.claimLlmBudgetNotice.mockResolvedValue(false);
    searchMock.searchTrending.mockResolvedValue([makeItem({ fullName: 'a/b' })]);

    await handleSearch(makeMsg({ content: 'python' }));

    const replies = apiMock.sendWeComText.mock.calls.map((call) => String(call[1]));
    expect(replies.some((reply) => reply.includes('BUDGET_NOTICE'))).toBe(false);
    expect(replies.some((reply) => reply.includes('1. b'))).toBe(true);
  });

  it('没配 Key → 不查预算（本来就不调模型）', async () => {
    userLlmMock.loadUserLlm.mockResolvedValue(null);
    searchMock.searchTrending.mockResolvedValue([makeItem({ fullName: 'a/b' })]);

    await handleSearch(makeMsg({ content: 'python' }));

    expect(budgetMock.consumeLlmBudget).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// 工具前置：规则命中才交给 tryAgentReply；它放弃时原链路必须照常工作。
// ---------------------------------------------------------------------------
describe('handleSearch 工具前置', () => {
  it('规则命中 → 交给 tryAgentReply，不再检索、不重复发送', async () => {
    agentRouteMock.tryAgentReply.mockResolvedValue(true);
    await handleSearch(makeMsg({ content: '深挖 astral-sh/ruff' }));
    expect(agentRouteMock.tryAgentReply).toHaveBeenCalledTimes(1);
    expect(agentRouteMock.tryAgentReply.mock.calls[0]?.[1]).toMatchObject({
      choice: { kind: 'user' },
    });
    expect(searchMock.searchTrending).not.toHaveBeenCalled();
    expect(apiMock.sendWeComText).not.toHaveBeenCalled();
  });

  it('tryAgentReply 放弃（false）→ 继续原检索链路', async () => {
    agentRouteMock.tryAgentReply.mockResolvedValue(false);
    await handleSearch(makeMsg({ content: '深挖 astral-sh/ruff' }));
    expect(agentRouteMock.tryAgentReply).toHaveBeenCalledTimes(1);
    expect(searchMock.searchTrending).toHaveBeenCalled();
  });

  it('普通搜索消息 → 根本不进工具链路', async () => {
    await handleSearch(makeMsg({ content: '本周 python 的 ai 项目' }));
    expect(agentRouteMock.tryAgentReply).not.toHaveBeenCalled();
    expect(searchMock.searchTrending).toHaveBeenCalled();
  });
});

// 注册进 router：普通文本消息经 routeMessage 落到 handleSearch。
// ---------------------------------------------------------------------------
describe('router 注册', () => {
  it('routeMessage 的普通文本经已注册的 handleSearch 走完整链路（空结果分支）', async () => {
    await routeMessage(makeMsg({ content: '随便搜点什么' }));
    expect(apiMock.sendWeComText).toHaveBeenCalledWith(
      'alice',
      EMPTY_RESULT_REPLY,
    );
  });
});

// ---------------------------------------------------------------------------
// 短期记忆、兜底反馈与领域词
// ---------------------------------------------------------------------------
describe('短期记忆与兜底反馈', () => {
  it('说了「深挖」但没给仓库 → 明确要仓库，不默默发榜单', async () => {
    await handleSearch(makeMsg({ content: '深挖一下' }));

    expect(searchMock.searchTrending).not.toHaveBeenCalled();
    expect(String(apiMock.sendWeComText.mock.calls[0]?.[1])).toContain(
      '想深挖哪个仓库',
    );
  });

  it('上一条提过仓库 → 「这个项目靠不靠谱」沿用记忆走工具', async () => {
    lastRepoMock.readLastRepo.mockResolvedValue('vercel/next.js');

    await handleSearch(makeMsg({ content: '这个项目靠不靠谱' }));

    expect(agentRouteMock.tryAgentReply).toHaveBeenCalled();
  });

  it('点名仓库会写短期记忆（30 分钟）', async () => {
    searchMock.searchTrending.mockResolvedValue([makeItem()]);

    await handleSearch(makeMsg({ content: '深挖 vercel/next.js 怎么样' }));

    expect(lastRepoMock.rememberRepo).toHaveBeenCalledWith(
      'alice',
      'vercel/next.js',
    );
  });

  it('关键词无匹配退回总榜时，明确告诉用户「没找到」', async () => {
    llmMock.generateObjectSafe.mockResolvedValue(
      makeQuery({ keywords: ['vision'] }),
    );
    searchMock.searchTrending
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([makeItem()]);

    await handleSearch(makeMsg({ content: '图像识别相关的项目' }));

    const text = String(apiMock.sendWeComText.mock.calls[0]?.[1]);
    expect(text).toContain('没找到「vision」相关的项目');
  });
});
describe('handleSearch 无 Key 的模型提示', () => {
  it('深挖类消息 + 没配 Key → 结果后追提示并登记冷却', async () => {
    userLlmMock.loadUserLlm.mockResolvedValue(null);
    searchMock.searchTrending.mockResolvedValue([makeItem()]);

    await handleSearch(makeMsg({ content: '深挖 vercel/next.js 怎么样' }));

    const text = String(apiMock.sendWeComText.mock.calls[0]?.[1]);
    expect(text).toContain(KEY_HINT_PREFIX);
    expect(keyHintMock.takeKeyHint).toHaveBeenCalledWith('alice');
  });

  it('普通搜索不打扰：不查冷却、不加提示', async () => {
    userLlmMock.loadUserLlm.mockResolvedValue(null);
    searchMock.searchTrending.mockResolvedValue([makeItem()]);

    await handleSearch(makeMsg({ content: '本周 python 的 ai 项目' }));

    expect(keyHintMock.takeKeyHint).not.toHaveBeenCalled();
    const text = String(apiMock.sendWeComText.mock.calls[0]?.[1]);
    expect(text).not.toContain(KEY_HINT_PREFIX);
  });

  it('冷却中 → 不追加提示', async () => {
    keyHintMock.takeKeyHint.mockResolvedValue(false);
    userLlmMock.loadUserLlm.mockResolvedValue(null);
    searchMock.searchTrending.mockResolvedValue([makeItem()]);

    await handleSearch(makeMsg({ content: '深挖 vercel/next.js 怎么样' }));

    const text = String(apiMock.sendWeComText.mock.calls[0]?.[1]);
    expect(text).not.toContain(KEY_HINT_PREFIX);
  });

  it('配了 Key → 走模型链路，不追加提示', async () => {
    userLlmMock.loadUserLlm.mockResolvedValue(USER_LLM);
    searchMock.searchTrending.mockResolvedValue([makeItem()]);

    await handleSearch(makeMsg({ content: '深挖 vercel/next.js 怎么样' }));

    expect(keyHintMock.takeKeyHint).not.toHaveBeenCalled();
  });
});

describe('handleSearch 用户 Key 调不通的提示', () => {
  it('配了 Key 但模型调用失败 + 需要模型的问题 → 结果后提示换 Key', async () => {
    llmMock.generateObjectSafe.mockResolvedValue(null);
    searchMock.searchTrending.mockResolvedValue([makeItem()]);

    await handleSearch(makeMsg({ content: '深挖 astral-sh/ruff' }));

    expect(keyHintMock.takeKeyFailHint).toHaveBeenCalledWith('alice');
    const texts = apiMock.sendWeComText.mock.calls.map((call) => String(call[1]));
    expect(texts.some((text) => text.includes(KEY_FAIL_HINT_PREFIX))).toBe(true);
  });

  it('普通搜索失败不打扰（规则解析足够用）', async () => {
    llmMock.generateObjectSafe.mockResolvedValue(null);
    searchMock.searchTrending.mockResolvedValue([makeItem()]);

    await handleSearch(makeMsg({ content: '本周 python 的 ai 项目' }));

    expect(keyHintMock.takeKeyFailHint).not.toHaveBeenCalled();
  });

  it('24 小时冷却中 → 不再提示', async () => {
    keyHintMock.takeKeyFailHint.mockResolvedValue(false);
    llmMock.generateObjectSafe.mockResolvedValue(null);
    searchMock.searchTrending.mockResolvedValue([makeItem()]);

    await handleSearch(makeMsg({ content: '深挖 astral-sh/ruff' }));

    const texts = apiMock.sendWeComText.mock.calls.map((call) => String(call[1]));
    expect(texts.some((text) => text.includes(KEY_FAIL_HINT_PREFIX))).toBe(false);
  });

  it('模型调用正常 → 不登记失败提示', async () => {
    llmMock.generateObjectSafe.mockResolvedValue(makeQuery());
    searchMock.searchTrending.mockResolvedValue([makeItem()]);

    await handleSearch(makeMsg({ content: '深挖 astral-sh/ruff' }));

    expect(keyHintMock.takeKeyFailHint).not.toHaveBeenCalled();
  });
});

// ---------------------------------------------------------------------------
// 搜索结果卡片化：≤8 条走 news，缓存对齐实际卡片数；被拒退回文本。
// ---------------------------------------------------------------------------
describe('handleSearch 搜索结果卡片化', () => {
  it('≤8 条 → 发 news 卡片，并把「收藏 N」缓存对齐到实际卡片数', async () => {
    apiMock.sendWeComNews.mockResolvedValue(undefined);
    llmMock.generateObjectSafe.mockResolvedValue(makeQuery({ keywords: [] }));
    const items = Array.from({ length: 3 }, (_, i) =>
      makeItem({ fullName: `o/r${i}`, htmlUrl: `https://github.com/o/r${i}` }),
    );
    searchMock.searchTrending.mockResolvedValue(items);

    await handleSearch(makeMsg({ content: '本周 python 项目' }));

    expect(apiMock.sendWeComNews).toHaveBeenCalledTimes(1);
    const articles = apiMock.sendWeComNews.mock.calls[0]?.[1] as Array<{ title: string }>;
    expect(articles).toHaveLength(3);
    expect(digestMock.saveRecentResults).toHaveBeenCalledWith('alice', [
      { fullName: 'o/r0' },
      { fullName: 'o/r1' },
      { fullName: 'o/r2' },
    ]);
    expect(apiMock.sendWeComText).not.toHaveBeenCalled();
  });

  it('>8 条 → 只放前 8 张卡片，再补一句说明', async () => {
    apiMock.sendWeComNews.mockResolvedValue(undefined);
    llmMock.generateObjectSafe.mockResolvedValue(makeQuery({ keywords: [] }));
    const items = Array.from({ length: 10 }, (_, i) =>
      makeItem({ fullName: `o/r${i}` }),
    );
    searchMock.searchTrending.mockResolvedValue(items);

    await handleSearch(makeMsg({ content: 'python' }));

    const articles = apiMock.sendWeComNews.mock.calls[0]?.[1] as unknown[];
    expect(articles).toHaveLength(8);
    expect(String(apiMock.sendWeComText.mock.calls[0]?.[1])).toContain('只放了前 8 条');
    expect(digestMock.saveRecentResults.mock.calls[0]?.[1]).toHaveLength(8);
  });

  it('完整简介第一句超宽时，用单独生成的短句补标题尾部（不再只剩一行）', async () => {
    apiMock.sendWeComNews.mockResolvedValue(undefined);
    llmMock.generateObjectSafe.mockResolvedValue(makeQuery({ keywords: [] }));
    const item = makeItem({
      fullName: 'elementalsouls/Claude-BugHunter',
      description: 'A Claude Code skill bundle for bug hunting',
    });
    searchMock.searchTrending.mockResolvedValue([item]);
    summaryMock.loadRepoSummaries.mockResolvedValue(
      new Map([[item.fullName, '用于漏洞挖掘与外部红队工作的 Claude Code 技能包']]),
    );
    summaryMock.loadRepoShortSummaries.mockResolvedValue(
      new Map([[item.fullName, '漏洞挖掘与红队技能包']]),
    );

    await handleSearch(makeMsg({ content: 'claude 技能' }));

    expect(summaryMock.loadRepoShortSummaries).toHaveBeenCalledWith(
      [
        {
          fullName: item.fullName,
          zh: '用于漏洞挖掘与外部红队工作的 Claude Code 技能包',
          description: 'A Claude Code skill bundle for bug hunting',
        },
      ],
      { kind: 'user', config: USER_LLM },
    );
    const articles = apiMock.sendWeComNews.mock.calls[0]?.[1] as Array<{ title: string }>;
    expect(articles[0]?.title).toContain('｜漏洞挖掘与红队技能包');
  });

  it('卡片被拒 → 退回编号文本', async () => {
    searchMock.searchTrending.mockResolvedValue([makeItem({ fullName: 'a/b' })]);

    await handleSearch(makeMsg({ content: 'python' }));

    expect(apiMock.sendWeComText).toHaveBeenCalledTimes(1);
    expect(String(apiMock.sendWeComText.mock.calls[0]?.[1])).toContain('1. b');
  });
});
