import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { LlmChoice } from '../src/agent/llm';
import type { InboundMessage } from '../src/wecom/router';
/**
 * 用户侧自然语言设置：只验证「预筛 → 意图 → 复用命令 handler」这条链路。
 * 所有 handler / DB / 发消息全部打桩，不触网、不连库。
 */
const mocks = vi.hoisted(() => ({
  generateObjectSafe: vi.fn(),
  readSubscription: vi.fn(),
  mergePreferences: vi.fn(),
  removeSubscriptionTerm: vi.fn(),
  handlePushTime: vi.fn(),
  handleDigestCount: vi.fn(),
  handlePushInterval: vi.fn(),
  handleSubscribe: vi.fn(),
  handleMySubscription: vi.fn(),
  handleMyTracking: vi.fn(),
  handleTrack: vi.fn(),
  handleUntrack: vi.fn(),
  sendWeComText: vi.fn(),
}));

vi.mock('../src/agent/llm', () => ({ generateObjectSafe: mocks.generateObjectSafe }));
vi.mock('../src/agent/subscription-store', () => ({
  readSubscription: mocks.readSubscription,
  mergePreferences: mocks.mergePreferences,
  removeSubscriptionTerm: mocks.removeSubscriptionTerm,
}));
vi.mock('../src/wecom/onboarding', () => ({
  handlePushTime: mocks.handlePushTime,
  handleDigestCount: mocks.handleDigestCount,
  handlePushInterval: mocks.handlePushInterval,
  handleSubscribe: mocks.handleSubscribe,
}));
vi.mock('../src/wecom/subscription', () => ({
  handleMySubscription: mocks.handleMySubscription,
}));
vi.mock('../src/wecom/tracking-commands', () => ({
  handleMyTracking: mocks.handleMyTracking,
  handleTrack: mocks.handleTrack,
  handleUntrack: mocks.handleUntrack,
}));
vi.mock('../src/wecom/api', () => ({ sendWeComText: mocks.sendWeComText }));

import {
  handleUserSettingsIntent,
  interpretUserIntent,
  looksLikeSettingsIntent,
  parseSpokenPushTime,
  type UserIntent,
} from '../src/wecom/user-intent';

const USER_CHOICE: LlmChoice = {
  kind: 'user',
  config: {
    baseUrl: 'https://api.deepseek.com/v1',
    model: 'deepseek-flash',
    apiKey: 'sk-x-123456789',
  },
};

function msg(content = '以后晚上十点再推吧'): InboundMessage {
  return {
    toUserName: 'corp',
    fromUserName: 'alice',
    createTime: 0,
    msgType: 'text',
    content,
    msgId: 'm1',
  };
}

function intent(overrides: Partial<UserIntent> = {}): UserIntent {
  return {
    intent: 'search',
    pushTime: '',
    digestCount: 0,
    intervalDays: 0,
    topics: [],
    repo: '',
    ...overrides,
  };
}

beforeEach(() => {
  for (const mock of Object.values(mocks)) mock.mockReset();
  mocks.readSubscription.mockResolvedValue(null);
  mocks.generateObjectSafe.mockResolvedValue(intent());
});

describe('looksLikeSettingsIntent（零成本预筛）', () => {
  it('设置类说法命中', () => {
    expect(looksLikeSettingsIntent('以后晚上十点再推吧')).toBe(true);
    expect(looksLikeSettingsIntent('每天给我推五条就行')).toBe(true);
    expect(looksLikeSettingsIntent('前端不用推了')).toBe(true);
    expect(looksLikeSettingsIntent('帮我盯着 astral-sh/ruff')).toBe(true);
  });

  it('普通搜索不命中（一次模型都不多调）', () => {
    expect(looksLikeSettingsIntent('本周 rust 有什么火的')).toBe(false);
    expect(looksLikeSettingsIntent('今天有什么')).toBe(false);
    expect(looksLikeSettingsIntent('star 增长最快的 go 项目')).toBe(false);
    // 「推荐」是最常见的搜索词，不能被裸「推」预筛拖进模型判断。
    expect(looksLikeSettingsIntent('推荐一些 go 项目')).toBe(false);
  });

  it('提到推送/订阅但可能是搜索的句子仍会交给模型判断（命中预筛）', () => {
    expect(looksLikeSettingsIntent('推送通知相关的开源项目')).toBe(true);
  });
});

describe('parseSpokenPushTime', () => {
  it('HH:MM 原样保留', () => {
    expect(parseSpokenPushTime('22:00')).toBe('22:00');
    expect(parseSpokenPushTime('09:30')).toBe('09:30');
  });

  it('中文「十点半」「九点」可解析', () => {
    expect(parseSpokenPushTime('十点半')).toBe('10:30');
    expect(parseSpokenPushTime('九点')).toBe('09:00');
    expect(parseSpokenPushTime('晚上十点')).toBe(null);
  });

  it('非半点向上取整，超过 23:30 收到 23:30', () => {
    expect(parseSpokenPushTime('22:45')).toBe('23:00');
    expect(parseSpokenPushTime('23:45')).toBe('23:30');
    expect(parseSpokenPushTime('9:01')).toBe('09:30');
  });

  it('非法时间返回 null', () => {
    expect(parseSpokenPushTime('25:00')).toBe(null);
    expect(parseSpokenPushTime('9:99')).toBe(null);
    expect(parseSpokenPushTime('')).toBe(null);
  });
});

describe('interpretUserIntent', () => {
  it('没配 Key（none）→ 不调模型', async () => {
    await expect(interpretUserIntent('以后十点推', { kind: 'none' })).resolves.toBeNull();
    expect(mocks.generateObjectSafe).not.toHaveBeenCalled();
  });

  it('用户 Key → 用用户配置调模型，并把当前设置与原文写进提示词', async () => {
    mocks.generateObjectSafe.mockResolvedValue(intent({ intent: 'push_time', pushTime: '22:00' }));

    const result = await interpretUserIntent('以后晚上十点再推吧', USER_CHOICE, {
      preferences: {
        languages: [],
        keywords: ['rust'],
        topics: ['agent'],
        digestCount: 8,
        opportunityCount: 3,
        pushTime: '09:00',
        intervalDays: 1,
      },
      active: true,
      lastRepo: 'astral-sh/ruff',
    });

    expect(result).toMatchObject({ intent: 'push_time', pushTime: '22:00' });
    expect(mocks.generateObjectSafe).toHaveBeenCalledWith(
      expect.anything(),
      expect.stringContaining('以后晚上十点再推吧'),
      USER_CHOICE.config,
      { timeoutMs: 8_000 },
    );
    const prompt = mocks.generateObjectSafe.mock.calls[0][1] as string;
    expect(prompt).toContain('推送时间：09:00');
    expect(prompt).toContain('关注方向：AI / Agent');
    expect(prompt).toContain('最近提到的仓库：astral-sh/ruff');
  });

  it('模型失败返回 null（调用方照常搜索）', async () => {
    mocks.generateObjectSafe.mockResolvedValue(null);

    await expect(interpretUserIntent('以后十点推', USER_CHOICE)).resolves.toBeNull();
  });
});

describe('handleUserSettingsIntent — 入口守卫', () => {
  it('没配 Key → false，不读库、不调模型', async () => {
    await expect(
      handleUserSettingsIntent(msg(), { kind: 'none' }),
    ).resolves.toBe(false);
    expect(mocks.readSubscription).not.toHaveBeenCalled();
    expect(mocks.generateObjectSafe).not.toHaveBeenCalled();
  });

  it('预筛不命中 → false，不调模型', async () => {
    await expect(
      handleUserSettingsIntent(msg('本周 rust 有什么火的'), USER_CHOICE),
    ).resolves.toBe(false);
    expect(mocks.generateObjectSafe).not.toHaveBeenCalled();
  });

  it('模型判回 search → false，交给正常搜索', async () => {
    mocks.generateObjectSafe.mockResolvedValue(intent({ intent: 'search' }));

    await expect(handleUserSettingsIntent(msg(), USER_CHOICE)).resolves.toBe(false);
  });

  it('模型抛错 → false，不阻塞消息', async () => {
    mocks.generateObjectSafe.mockRejectedValue(new Error('boom'));

    await expect(handleUserSettingsIntent(msg(), USER_CHOICE)).resolves.toBe(false);
  });

  it('读库失败 → 仍按默认偏好理解（不阻塞）', async () => {
    mocks.readSubscription.mockRejectedValue(new Error('db down'));
    mocks.generateObjectSafe.mockResolvedValue(intent({ intent: 'show_subscription' }));

    await expect(handleUserSettingsIntent(msg('我的推送设置'), USER_CHOICE)).resolves.toBe(true);
    expect(mocks.handleMySubscription).toHaveBeenCalledTimes(1);
  });
});

describe('handleUserSettingsIntent — 设置类意图', () => {
  it('push_time → 复用 handlePushTime（合成「推送时间 HH:MM」）', async () => {
    mocks.generateObjectSafe.mockResolvedValue(intent({ intent: 'push_time', pushTime: '22:00' }));

    await expect(handleUserSettingsIntent(msg(), USER_CHOICE)).resolves.toBe(true);
    expect(mocks.handlePushTime).toHaveBeenCalledWith(
      expect.objectContaining({ content: '推送时间 22:00', fromUserName: 'alice' }),
    );
  });

  it('push_time 没给时间 → 自然语言追问，不调 handler', async () => {
    mocks.generateObjectSafe.mockResolvedValue(intent({ intent: 'push_time', pushTime: '' }));
    const m = msg();

    await handleUserSettingsIntent(m, USER_CHOICE);

    expect(mocks.handlePushTime).not.toHaveBeenCalled();
    expect(mocks.sendWeComText).toHaveBeenCalledWith(
      'alice',
      expect.stringContaining('想改成几点推送'),
    );
  });

  it('digest_count 5 → 复用 handleDigestCount', async () => {
    mocks.generateObjectSafe.mockResolvedValue(intent({ intent: 'digest_count', digestCount: 5 }));

    await handleUserSettingsIntent(msg('每天推五条就行'), USER_CHOICE);

    expect(mocks.handleDigestCount).toHaveBeenCalledWith(
      expect.objectContaining({ content: '条数 5' }),
    );
  });

  it('digest_count 越界 → 说明上限，不写库', async () => {
    mocks.generateObjectSafe.mockResolvedValue(intent({ intent: 'digest_count', digestCount: 9 }));

    await handleUserSettingsIntent(msg('每天推九条'), USER_CHOICE);

    expect(mocks.handleDigestCount).not.toHaveBeenCalled();
    expect(mocks.sendWeComText).toHaveBeenCalledWith(
      'alice',
      expect.stringContaining('最多放 8 个'),
    );
  });

  it('push_interval 2 → 复用 handlePushInterval', async () => {
    mocks.generateObjectSafe.mockResolvedValue(intent({ intent: 'push_interval', intervalDays: 2 }));

    await handleUserSettingsIntent(msg('隔两天推一次'), USER_CHOICE);

    expect(mocks.handlePushInterval).toHaveBeenCalledWith(
      expect.objectContaining({ content: '每 2 天' }),
    );
  });
});

describe('handleUserSettingsIntent — 口味', () => {
  it('set_topics → 复用 handleSubscribe（替换语义）', async () => {
    mocks.generateObjectSafe.mockResolvedValue(
      intent({ intent: 'set_topics', topics: ['AI', '前端'] }),
    );

    await handleUserSettingsIntent(msg('以后只看 AI 和前端'), USER_CHOICE);

    expect(mocks.handleSubscribe).toHaveBeenCalledWith(
      expect.objectContaining({ content: '订阅 AI 前端' }),
    );
  });

  it('add_topics → 与现有方向/关键词取并集后写库', async () => {
    mocks.readSubscription.mockResolvedValue({
      active: true,
      preferences: { topics: ['agent'], keywords: ['python'] },
    });
    mocks.generateObjectSafe.mockResolvedValue(intent({ intent: 'add_topics', topics: ['rust'] }));

    await handleUserSettingsIntent(msg('再加个 rust'), USER_CHOICE);

    expect(mocks.mergePreferences).toHaveBeenCalledWith('alice', {
      topics: ['agent'],
      keywords: ['python', 'rust'],
    });
    expect(mocks.sendWeComText).toHaveBeenCalledWith(
      'alice',
      expect.stringContaining('已加上'),
    );
  });

  it('add_topics 全是已有的 → 不写库', async () => {
    mocks.readSubscription.mockResolvedValue({
      active: true,
      preferences: { topics: ['frontend'], keywords: [] },
    });
    mocks.generateObjectSafe.mockResolvedValue(intent({ intent: 'add_topics', topics: ['前端'] }));

    await handleUserSettingsIntent(msg('也关注一下前端'), USER_CHOICE);

    expect(mocks.mergePreferences).not.toHaveBeenCalled();
    expect(mocks.sendWeComText).toHaveBeenCalledWith(
      'alice',
      expect.stringContaining('已经在你的关注里'),
    );
  });

  it('remove_topic → 删除并如实回执（命中 / 没命中分开说）', async () => {
    mocks.generateObjectSafe.mockResolvedValue(
      intent({ intent: 'remove_topic', topics: ['前端', 'rpa'] }),
    );
    mocks.removeSubscriptionTerm
      .mockResolvedValueOnce({ removed: true, keywords: [], topics: [] })
      .mockResolvedValueOnce({ removed: false, keywords: [], topics: [] });

    await handleUserSettingsIntent(msg('前端和 rpa 都不用推了'), USER_CHOICE);

    const reply = mocks.sendWeComText.mock.calls[0][1] as string;
    expect(reply).toContain('已取消关注：前端');
    expect(reply).toContain('订阅里没有「rpa」');
  });

  it('remove_topic 写库失败 → 说没改成，不谎称已删', async () => {
    mocks.generateObjectSafe.mockResolvedValue(intent({ intent: 'remove_topic', topics: ['前端'] }));
    mocks.removeSubscriptionTerm.mockRejectedValue(new Error('db down'));

    await handleUserSettingsIntent(msg('前端不用推了'), USER_CHOICE);

    expect(mocks.sendWeComText).toHaveBeenCalledWith(
      'alice',
      expect.stringContaining('没改成'),
    );
  });
});

describe('handleUserSettingsIntent — 追踪', () => {
  it('track_repo 点名仓库 → 复用 handleTrack', async () => {
    mocks.generateObjectSafe.mockResolvedValue(
      intent({ intent: 'track_repo', repo: 'astral-sh/ruff' }),
    );

    await handleUserSettingsIntent(msg('帮我盯着 astral-sh/ruff'), USER_CHOICE);

    expect(mocks.handleTrack).toHaveBeenCalledWith(
      expect.objectContaining({ content: '追踪 astral-sh/ruff' }),
    );
  });

  it('track_repo 说「这个项目」→ 用最近仓库补位', async () => {
    mocks.generateObjectSafe.mockResolvedValue(intent({ intent: 'track_repo', repo: '' }));

    await handleUserSettingsIntent(msg('帮我盯着这个项目'), USER_CHOICE, {
      lastRepo: 'vercel/next.js',
    });

    expect(mocks.handleTrack).toHaveBeenCalledWith(
      expect.objectContaining({ content: '追踪 vercel/next.js' }),
    );
  });

  it('track_repo 没有仓库也没有最近仓库 → 追问，不调 handler', async () => {
    mocks.generateObjectSafe.mockResolvedValue(intent({ intent: 'track_repo', repo: '' }));

    await handleUserSettingsIntent(msg('帮我盯着一个仓库'), USER_CHOICE);

    expect(mocks.handleTrack).not.toHaveBeenCalled();
    expect(mocks.sendWeComText).toHaveBeenCalledWith(
      'alice',
      expect.stringContaining('想追踪哪个仓库'),
    );
  });

  it('untrack_repo → 复用 handleUntrack（支持最近仓库）', async () => {
    mocks.generateObjectSafe.mockResolvedValue(intent({ intent: 'untrack_repo', repo: '' }));

    await handleUserSettingsIntent(msg('别追踪它了'), USER_CHOICE, {
      lastRepo: 'astral-sh/ruff',
    });

    expect(mocks.handleUntrack).toHaveBeenCalledWith(
      expect.objectContaining({ content: '取消追踪 astral-sh/ruff' }),
    );
  });

  it('show_tracking / show_subscription → 复用只读 handler', async () => {
    mocks.generateObjectSafe.mockResolvedValueOnce(intent({ intent: 'show_tracking' }));
    await handleUserSettingsIntent(msg('我都在追踪啥'), USER_CHOICE);
    expect(mocks.handleMyTracking).toHaveBeenCalledTimes(1);

    mocks.generateObjectSafe.mockResolvedValueOnce(intent({ intent: 'show_subscription' }));
    await handleUserSettingsIntent(msg('我的推送设置'), USER_CHOICE);
    expect(mocks.handleMySubscription).toHaveBeenCalledTimes(1);
  });
});
