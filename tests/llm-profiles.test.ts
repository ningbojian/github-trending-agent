import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * 模型套餐链的声明/持久化/管理员命令。
 * DB 用内存 kv；企微发送换成捕获数组。
 */

const hoisted = vi.hoisted(() => ({
  store: new Map<string, { value: unknown; expiresAt: Date }>(),
  sent: [] as Array<{ userid: string; text: string }>,
  cards: [] as Array<{ userid: string; card: Record<string, unknown> }>,
  cardFailure: false,
  generateObjectSafe: vi.fn(),
  probeChainEntry: vi.fn(),
  env: {
    LLM_PROFILE: undefined as string | undefined,
    ZHIPU_API_KEY: 'zhipu-key' as string | undefined,
    OPENROUTER_API_KEY: undefined as string | undefined,
    DEEPSEEK_API_KEY: undefined as string | undefined,
    AI_GATEWAY_API_KEY: undefined as string | undefined,
    ANTHROPIC_API_KEY: undefined as string | undefined,
    LLM_API_KEY: 'legacy-key' as string | undefined,
    WECOM_ADMIN_USERID: 'admin1' as string | undefined,
  },
}));

vi.mock('../src/config', () => ({ env: hoisted.env }));

vi.mock('../src/db/client.js', () => {
  function keyOf(condition: unknown): string | null {
    const chunks = (condition as { queryChunks?: unknown[] })?.queryChunks;
    if (!Array.isArray(chunks)) return null;
    for (const chunk of chunks) {
      const value = (chunk as { value?: unknown })?.value;
      if (typeof value === 'string' && value.startsWith('llm:')) return value;
    }
    return null;
  }

  function rowsFor(condition: unknown) {
    const key = keyOf(condition);
    const entry = key === null ? undefined : hoisted.store.get(key);
    return entry ? [{ value: entry.value, expiresAt: entry.expiresAt }] : [];
  }

  return {
    db: () => ({
      select: () => ({
        from: () => ({
          where: (condition: unknown) => {
            const rows = rowsFor(condition);
            return Object.assign(rows, { limit: async () => rows });
          },
        }),
      }),
      insert: () => ({
        values: (v: { key: string; value: unknown; expiresAt: Date }) => ({
          onConflictDoUpdate: async () => {
            // 这一层只需要「最后写入的值」：pending 用 sql`excluded.value`，
            // 直接记本次 insert 的 v.value 就等价于数据库的行为。
            hoisted.store.set(v.key, { value: v.value, expiresAt: v.expiresAt });
          },
        }),
      }),
      delete: () => ({
        where: async (condition: unknown) => {
          const key = keyOf(condition);
          if (key !== null) hoisted.store.delete(key);
        },
      }),
    }),
  };
});

vi.mock('../src/wecom/api', () => ({
  sendWeComText: async (userid: string, text: string) => {
    hoisted.sent.push({ userid, text });
  },
  sendWeComButtonCard: async (userid: string, card: Record<string, unknown>) => {
    if (hoisted.cardFailure) throw new Error('card send failed');
    hoisted.cards.push({ userid, card });
  },
}));

vi.mock('../src/agent/llm.js', () => ({
  generateObjectSafe: hoisted.generateObjectSafe,
  probeChainEntry: hoisted.probeChainEntry,
}));

import {
  LLM_PROFILES,
  PRICE_AS_OF,
  activeChain,
  clearActiveChain,
  defaultChain,
  describeChain,
  formatContextK,
  parseChain,
  refreshChain,
  resetChainCache,
  setActiveChain,
} from '../src/agent/llm-profiles.js';
import {
  clearFallbackKey,
  classifyAdminModelFailSafe,
  describeHuman,
  handleAdminChainIntent,
  handleChainCardEvent,
  isChainAdmin,
  parseChainEventKey,
  pickKey,
  priceKey,
  priceTable,
  resetKey,
  resolveProfileId,
  sendChainStatus,
  sendPickCard,
  setKey,
  statusKey,
} from '../src/wecom/model-chain.js';

const ADMIN = 'admin1';
const CHAIN_KEY = 'llm:chain:v1';

interface CapturedButton {
  text: string;
  key: string;
  style: number;
}

function cardMsg(eventKey: string, fromUserName = ADMIN) {
  return {
    content: '',
    fromUserName,
    msgType: 'event',
    event: 'template_card_event',
    eventKey,
  } as Parameters<typeof handleChainCardEvent>[0];
}

function lastCard(): Record<string, unknown> {
  return hoisted.cards[hoisted.cards.length - 1]?.card ?? {};
}

function lastButtons(): CapturedButton[] {
  return (lastCard().buttons as CapturedButton[] | undefined) ?? [];
}

beforeEach(async () => {
  hoisted.store.clear();
  hoisted.sent.length = 0;
  hoisted.cards.length = 0;
  hoisted.cardFailure = false;
  hoisted.generateObjectSafe.mockReset();
  // 默认「试连通了」：不专门测试连的用例都按切换成功走。
  hoisted.probeChainEntry.mockReset();
  hoisted.probeChainEntry.mockResolvedValue({ ok: true, ms: 1 });
  hoisted.env.LLM_PROFILE = undefined;
  hoisted.env.ZHIPU_API_KEY = 'zhipu-key';
  hoisted.env.OPENROUTER_API_KEY = undefined;
  hoisted.env.DEEPSEEK_API_KEY = undefined;
  hoisted.env.AI_GATEWAY_API_KEY = undefined;
  hoisted.env.LLM_API_KEY = 'legacy-key';
  hoisted.env.WECOM_ADMIN_USERID = ADMIN;
  resetChainCache();
  // 让缓存与内存 kv 对齐（冷启动会用环境变量，后台刷新会覆盖成同样结果）。
  await refreshChain();
});

describe('parseChain', () => {
  it('逗号、空格、中文逗号都能分；主在前', () => {
    expect(parseChain('zhipu-flash, deepseek-chat')).toEqual([
      { id: 'zhipu-flash' },
      { id: 'deepseek-chat' },
    ]);
    expect(parseChain('zhipu-flash，deepseek-chat')).toHaveLength(2);
  });

  it('支持 id=model 临时覆盖模型', () => {
    expect(parseChain('zhipu-flash=glm-4.5-flash')).toEqual([
      { id: 'zhipu-flash', model: 'glm-4.5-flash' },
    ]);
  });

  it('空串/空白 → 空链（走旧的 LLM_PROVIDER 路径）', () => {
    expect(parseChain(undefined)).toEqual([]);
    expect(parseChain('   ')).toEqual([]);
  });

  it('最多 5 个备选，防止误输入放大调用量', () => {
    const ids = Array.from({ length: 8 }, (_, i) => `p${i}`).join(',');
    expect(parseChain(ids)).toHaveLength(5);
  });
});

describe('activeChain', () => {
  it('没有库覆盖时用环境变量 LLM_PROFILE', async () => {
    hoisted.env.LLM_PROFILE = 'zhipu-flash,deepseek-chat';
    await refreshChain();
    expect(activeChain()).toEqual([{ id: 'zhipu-flash' }, { id: 'deepseek-chat' }]);
  });

  it('没配 LLM_PROFILE、但有智谱 Key → 默认免费链', async () => {
    expect(activeChain()).toEqual([{ id: 'zhipu-flash' }, { id: 'zhipu-lite' }]);
    expect(defaultChain()).toEqual([{ id: 'zhipu-flash' }, { id: 'zhipu-lite' }]);
  });

  it('同时配了智谱与 OpenRouter Key → 默认免费链自动追加两个 OpenRouter 档', async () => {
    hoisted.env.OPENROUTER_API_KEY = 'or-key';
    resetChainCache();
    await refreshChain();
    expect(activeChain()).toEqual([
      { id: 'zhipu-flash' },
      { id: 'zhipu-lite' },
      { id: 'openrouter-nemotron-super' },
      { id: 'openrouter-nemotron-nano' },
    ]);
  });

  it('只配 OpenRouter Key → 默认免费链只走 OpenRouter 两个档', async () => {
    hoisted.env.ZHIPU_API_KEY = undefined;
    hoisted.env.OPENROUTER_API_KEY = 'or-key';
    resetChainCache();
    await refreshChain();
    expect(activeChain()).toEqual([
      { id: 'openrouter-nemotron-super' },
      { id: 'openrouter-nemotron-nano' },
    ]);
  });

  it('没配 LLM_PROFILE、也没有免费 Key → 空链（继续走旧路径）', async () => {
    hoisted.env.ZHIPU_API_KEY = undefined;
    resetChainCache();
    await refreshChain();
    expect(activeChain()).toEqual([]);
    expect(defaultChain()).toEqual([]);
  });

  it('LLM_PROFILE 优先于免费默认链', () => {
    hoisted.env.LLM_PROFILE = 'deepseek-chat';
    expect(defaultChain()).toEqual([{ id: 'deepseek-chat' }]);
  });

  it('库里有覆盖时优先于环境变量', async () => {
    hoisted.env.LLM_PROFILE = 'zhipu-flash';
    await setActiveChain([{ id: 'deepseek-chat' }], 1000, ADMIN);
    await refreshChain();
    expect(activeChain()).toEqual([{ id: 'deepseek-chat' }]);
    expect(hoisted.store.get(CHAIN_KEY)?.value).toMatchObject({
      entries: [{ id: 'deepseek-chat' }],
      by: ADMIN,
    });
  });

  it('重置后回到环境变量链', async () => {
    hoisted.env.LLM_PROFILE = 'zhipu-flash';
    await setActiveChain([{ id: 'deepseek-chat' }], 1000, ADMIN);
    await clearActiveChain(2000);
    expect(hoisted.store.has(CHAIN_KEY)).toBe(false);
    expect(activeChain()).toEqual([{ id: 'zhipu-flash' }]);
  });

  it('库里的 id 不存在时跳过（发版删了套餐也不会崩）', async () => {
    hoisted.store.set(CHAIN_KEY, {
      value: { entries: [{ id: 'gone' }, { id: 'zhipu-flash' }] },
      expiresAt: new Date(Date.now() + 1e9),
    });
    resetChainCache();
    await refreshChain();
    expect(activeChain()).toHaveLength(2);
    // 解析阶段不裁剪：llm.ts 运行时跳过未知 id 并继续下一个。
    expect(describeChain(activeChain())).toContain('gone');
  });
});

describe('describeChain', () => {
  it('空链说明沿用旧配置', () => {
    expect(describeChain([])).toContain('LLM_PROVIDER');
  });

  it('带模型覆盖时写进括号', () => {
    expect(describeChain([{ id: 'zhipu-flash', model: 'glm-4.5-flash' }])).toBe(
      'zhipu-flash(glm-4.5-flash)',
    );
  });
});

describe('describeHuman', () => {
  it('空链说沿用环境变量', () => {
    expect(describeHuman([])).toContain('未设置');
  });

  it('用中文短名，不暴露内部 id', () => {
    expect(describeHuman([{ id: 'zhipu-flash' }, { id: 'deepseek-chat' }])).toBe(
      '智谱 glm-4.7-flash → DeepSeek deepseek-flash',
    );
  });
});

describe('按钮 EventKey', () => {
  it('生成与解析一一对应', () => {
    expect(parseChainEventKey(statusKey())).toEqual({ kind: 'status' });
    expect(parseChainEventKey(pickKey('primary'))).toEqual({
      kind: 'pick',
      slot: 'primary',
    });
    expect(parseChainEventKey(pickKey('fallback'))).toEqual({
      kind: 'pick',
      slot: 'fallback',
    });
    expect(parseChainEventKey(setKey('primary', 'deepseek-chat'))).toEqual({
      kind: 'set',
      slot: 'primary',
      id: 'deepseek-chat',
    });
    expect(parseChainEventKey(clearFallbackKey())).toEqual({ kind: 'clear-fallback' });
    expect(parseChainEventKey(resetKey())).toEqual({ kind: 'reset' });
    expect(parseChainEventKey(priceKey())).toEqual({ kind: 'price' });
  });

  it('不认识的一律 unknown，绝不猜', () => {
    expect(parseChainEventKey('')).toEqual({ kind: 'unknown' });
    expect(parseChainEventKey('other:status')).toEqual({ kind: 'unknown' });
    expect(parseChainEventKey('chain:set:primary')).toEqual({ kind: 'unknown' });
    expect(parseChainEventKey('chain:set:primary:')).toEqual({ kind: 'unknown' });
    expect(parseChainEventKey('chain:pick:both')).toEqual({ kind: 'unknown' });
  });
});

describe('卡片状态机', () => {
  it('状态卡：当前链 + 价格/上下文 + 四个按钮，不出现任何命令或编号', async () => {
    hoisted.env.LLM_PROFILE = 'zhipu-flash,deepseek-chat';
    await refreshChain();
    await sendChainStatus(ADMIN);

    const card = lastCard();
    expect(card.title).toBe('服务端模型');
    expect(String(card.desc)).toContain('当前：智谱 glm-4.7-flash → DeepSeek deepseek-flash');
    expect(String(card.desc)).toContain('价格：免费 · 上下文 200K');
    expect(lastButtons().map((button) => button.key)).toEqual([
      pickKey('primary'),
      pickKey('fallback'),
      priceKey(),
      resetKey(),
    ]);
    expect(String(card.desc)).not.toMatch(/\d\.\s/);
  });

  it('「价格」按钮 → 发文本问价表（模型、上下文、价格、当前链）', async () => {
    await handleChainCardEvent(cardMsg(priceKey()));
    const text = hoisted.sent[hoisted.sent.length - 1]?.text ?? '';
    expect(text).toContain('价格截至');
    expect(text).toContain('glm-4.7-flash · 200K · 免费（单并发）');
    expect(text).toContain('deepseek-flash · 1M');
    expect(text).toContain('claude-sonnet-4-6');
    expect(text).toContain('当前：');
  });

  it('主模型选择卡：每个套餐一个按钮 + 返回', async () => {
    await sendPickCard(ADMIN, 'primary');
    const buttons = lastButtons();
    expect(buttons).toHaveLength(6);
    expect(buttons[0]).toMatchObject({
      text: '智谱',
      key: setKey('primary', 'zhipu-flash'),
    });
    expect(buttons[buttons.length - 1]).toMatchObject({ key: statusKey() });
    // 按钮文案是人话，不是内部 id。
    expect(buttons.some((button) => button.text.includes('zhipu-flash'))).toBe(false);
  });

  it('兜底选择卡：不列当前主模型，留「不用兜底」出口', async () => {
    await setActiveChain([{ id: 'zhipu-flash' }]);
    await sendPickCard(ADMIN, 'fallback');
    const buttons = lastButtons();
    expect(buttons.some((button) => button.key === setKey('fallback', 'zhipu-flash'))).toBe(
      false,
    );
    expect(buttons.some((button) => button.key === clearFallbackKey())).toBe(true);
    expect(buttons).toHaveLength(6);
  });

  it('点套餐按钮 → 主模型落库 + 新状态卡确认', async () => {
    await setActiveChain([{ id: 'zhipu-flash' }]);
    await handleChainCardEvent(cardMsg(setKey('primary', 'deepseek-chat')));
    expect(hoisted.store.get(CHAIN_KEY)?.value).toMatchObject({
      entries: [{ id: 'deepseek-chat' }],
    });
    expect(String(lastCard().desc)).toContain('已切换：DeepSeek deepseek-flash');
    // deepseek 没配 Key：明确说运行时会跳过。
    expect(String(lastCard().desc)).toContain('未配 Key：DeepSeek');
  });

  it('切换前先试连：候选套餐通了才落库', async () => {
    await setActiveChain([{ id: 'zhipu-flash' }]);
    hoisted.probeChainEntry.mockResolvedValue({ ok: true, ms: 12 });
    await handleChainCardEvent(cardMsg(setKey('primary', 'deepseek-chat')));

    expect(hoisted.probeChainEntry).toHaveBeenCalledWith({ id: 'deepseek-chat' });
    expect(hoisted.store.get(CHAIN_KEY)?.value).toMatchObject({
      entries: [{ id: 'deepseek-chat' }],
    });
  });

  it('试连失败 → 不落库、保留原来的链，并说明原因', async () => {
    await setActiveChain([{ id: 'zhipu-flash' }]);
    hoisted.probeChainEntry.mockResolvedValue({
      ok: false,
      ms: 30,
      error: '401 invalid api key',
    });
    await handleChainCardEvent(cardMsg(setKey('primary', 'deepseek-chat')));

    expect(activeChain()).toEqual([{ id: 'zhipu-flash' }]);
    expect(hoisted.store.get(CHAIN_KEY)?.value).toMatchObject({
      entries: [{ id: 'zhipu-flash' }],
    });
    const desc = String(lastCard().desc);
    expect(desc).toContain('切换失败');
    expect(desc).toContain('DeepSeek');
    expect(desc).toContain('401 invalid api key');
    expect(desc).toContain('保留原来的链');
  });

  it('设兜底前同样试连；失败保持主模型不动', async () => {
    await setActiveChain([{ id: 'zhipu-flash' }]);
    hoisted.probeChainEntry.mockResolvedValue({
      ok: false,
      ms: 20,
      error: 'missing DEEPSEEK_API_KEY',
    });
    await handleChainCardEvent(cardMsg(setKey('fallback', 'deepseek-chat')));

    expect(hoisted.probeChainEntry).toHaveBeenCalledWith({ id: 'deepseek-chat' });
    expect(activeChain()).toEqual([{ id: 'zhipu-flash' }]);
    expect(String(lastCard().desc)).toContain('切换失败');
  });

  it('试连失败且没有原因 → 仍给出可读的失败提示', async () => {
    await setActiveChain([{ id: 'zhipu-flash' }]);
    hoisted.probeChainEntry.mockResolvedValue({ ok: false, ms: 5 });
    await handleChainCardEvent(cardMsg(setKey('primary', 'deepseek-chat')));
    expect(activeChain()).toEqual([{ id: 'zhipu-flash' }]);
    expect(String(lastCard().desc)).toContain('试连失败');
  });

  it('「不用兜底」/「恢复默认」不试连（没有新套餐要验证）', async () => {
    await setActiveChain([{ id: 'zhipu-flash' }, { id: 'deepseek-chat' }]);
    await handleChainCardEvent(cardMsg(clearFallbackKey()));
    await handleChainCardEvent(cardMsg(resetKey()));
    expect(hoisted.probeChainEntry).not.toHaveBeenCalled();
  });

  it('换主模型保留原兜底；选同一个不重复', async () => {
    await setActiveChain([{ id: 'zhipu-flash' }, { id: 'vercel' }]);
    await handleChainCardEvent(cardMsg(setKey('primary', 'deepseek-chat')));
    expect(hoisted.store.get(CHAIN_KEY)?.value).toMatchObject({
      entries: [{ id: 'deepseek-chat' }, { id: 'vercel' }],
    });

    await handleChainCardEvent(cardMsg(setKey('primary', 'vercel')));
    expect(hoisted.store.get(CHAIN_KEY)?.value).toMatchObject({
      entries: [{ id: 'vercel' }],
    });
  });

  it('设兜底：主模型不动，兜底放到第二位', async () => {
    await setActiveChain([{ id: 'zhipu-flash' }]);
    await handleChainCardEvent(cardMsg(setKey('fallback', 'deepseek-chat')));
    expect(activeChain()).toEqual([{ id: 'zhipu-flash' }, { id: 'deepseek-chat' }]);
    expect(String(lastCard().desc)).toContain('智谱 glm-4.7-flash → DeepSeek deepseek-flash');
  });

  it('兜底选成主模型 → 不改链，只说明', async () => {
    await setActiveChain([{ id: 'zhipu-flash' }]);
    await handleChainCardEvent(cardMsg(setKey('fallback', 'zhipu-flash')));
    expect(activeChain()).toEqual([{ id: 'zhipu-flash' }]);
    expect(String(lastCard().desc)).toContain('已经是主模型');
  });

  it('「不用兜底」只留主模型', async () => {
    await setActiveChain([{ id: 'zhipu-flash' }, { id: 'deepseek-chat' }]);
    await handleChainCardEvent(cardMsg(clearFallbackKey()));
    expect(activeChain()).toEqual([{ id: 'zhipu-flash' }]);
    expect(String(lastCard().desc)).toContain('已去掉兜底');
  });

  it('恢复默认：删掉库里的覆盖，回到环境变量', async () => {
    hoisted.env.LLM_PROFILE = 'zhipu-flash';
    await refreshChain();
    await setActiveChain([{ id: 'deepseek-chat' }]);
    await handleChainCardEvent(cardMsg(resetKey()));
    expect(hoisted.store.has(CHAIN_KEY)).toBe(false);
    expect(String(lastCard().desc)).toContain('已恢复默认');
    expect(activeChain()).toEqual([{ id: 'zhipu-flash' }]);
  });

  it('发版后点了已删除的套餐 → 不落库，发当前状态', async () => {
    await handleChainCardEvent(cardMsg(setKey('primary', 'gone-profile')));
    expect(hoisted.store.has(CHAIN_KEY)).toBe(false);
    expect(String(lastCard().desc)).toContain('已经不在列表里');
  });

  it('非管理员点卡片 → 静默忽略', async () => {
    await handleChainCardEvent(cardMsg(setKey('primary', 'deepseek-chat'), 'someone-else'));
    expect(hoisted.cards).toHaveLength(0);
    expect(hoisted.sent).toHaveLength(0);
    expect(hoisted.store.has(CHAIN_KEY)).toBe(false);
  });

  it('没配管理员 → 谁点都没反应', async () => {
    hoisted.env.WECOM_ADMIN_USERID = undefined;
    expect(isChainAdmin(ADMIN)).toBe(false);
    await handleChainCardEvent(cardMsg(resetKey()));
    expect(hoisted.cards).toHaveLength(0);
    expect(hoisted.sent).toHaveLength(0);
  });

  it('卡片发不出去时回退成一句话，不静默', async () => {
    hoisted.cardFailure = true;
    await sendChainStatus(ADMIN);
    expect(hoisted.sent[hoisted.sent.length - 1]?.text).toContain('服务端模型：');
  });

  it('再长的提示也压在企微 desc 128 字节内', async () => {
    hoisted.env.LLM_API_KEY = undefined;
    await setActiveChain([{ id: 'deepseek-chat' }, { id: 'vercel' }]);
    await sendChainStatus(
      ADMIN,
      '已切换：DeepSeek deepseek-flash → Vercel deepseek/deepseek-v4.1-flash',
    );
    const desc = String(lastCard().desc);
    expect(new TextEncoder().encode(desc).length).toBeLessThanOrEqual(128);
    expect(desc.endsWith('…')).toBe(true);
  });
});

describe('resolveProfileId', () => {
  it('id、模型名、短名、常见别名都能落地', () => {
    expect(resolveProfileId('deepseek-chat')).toBe('deepseek-chat');
    expect(resolveProfileId('deepseek-flash')).toBe('deepseek-chat');
    expect(resolveProfileId('deepseek')).toBe('deepseek-chat');
    expect(resolveProfileId('DeepSeek')).toBe('deepseek-chat');
    expect(resolveProfileId('换成 glm')).toBe('zhipu-flash');
    expect(resolveProfileId('智谱')).toBe('zhipu-flash');
    expect(resolveProfileId('智谱 Lite')).toBe('zhipu-lite');
    expect(resolveProfileId('claude')).toBe('anthropic-sonnet');
    expect(resolveProfileId('vercel')).toBe('vercel');
    expect(resolveProfileId('Vercel Token Pass')).toBe('vercel');
    expect(resolveProfileId('token pass')).toBe('vercel');
    expect(resolveProfileId('nemotron super')).toBe('openrouter-nemotron-super');
    expect(resolveProfileId('openrouter nano')).toBe('openrouter-nemotron-nano');
    expect(resolveProfileId('openrouter')).toBe('openrouter-nemotron-super');
  });

  it('没提或提了不认识的 → null，不猜', () => {
    expect(resolveProfileId('')).toBeNull();
    expect(resolveProfileId('   ')).toBeNull();
    expect(resolveProfileId('换个便宜点的')).toBeNull();
  });

  it('数据驱动：每个套餐都能用 id / 短名 / 别名解析回自己', () => {
    for (const profile of Object.values(LLM_PROFILES)) {
      expect(resolveProfileId(profile.id)).toBe(profile.id);
      expect(resolveProfileId(profile.short)).toBe(profile.id);
      for (const alias of profile.aliases ?? []) {
        expect(resolveProfileId(alias)).toBe(profile.id);
      }
    }
  });

  it('别名均小写、无首尾空格、跨套餐不重复', () => {
    const owner = new Map<string, string>();
    for (const profile of Object.values(LLM_PROFILES)) {
      for (const alias of profile.aliases ?? []) {
        expect(alias).toBe(alias.trim().toLowerCase());
        expect(owner.get(alias) ?? profile.id).toBe(profile.id);
        owner.set(alias, profile.id);
      }
    }
  });

  it('最长命中优先：「openrouter nano」不会被 super 的 openrouter 抢走', () => {
    expect(resolveProfileId('OpenRouter Nano')).toBe('openrouter-nemotron-nano');
    expect(resolveProfileId('nemotron nano')).toBe('openrouter-nemotron-nano');
    expect(resolveProfileId('nemotron')).toBe('openrouter-nemotron-super');
  });
});

describe('管理员自然语言入口', () => {
  it('非管理员不触发，也不调用模型', async () => {
    expect(await handleAdminChainIntent('现在用什么模型', 'someone-else')).toBe(false);
    expect(hoisted.generateObjectSafe).not.toHaveBeenCalled();
  });

  it('意图 other → 交给搜索', async () => {
    hoisted.generateObjectSafe.mockResolvedValue({ intent: 'other', target: '' });
    expect(await handleAdminChainIntent('python 热榜', ADMIN)).toBe(false);
    expect(hoisted.cards).toHaveLength(0);
  });

  it('理解失败 → 交给搜索（绝不吞消息）', async () => {
    hoisted.generateObjectSafe.mockResolvedValue(null);
    expect(await handleAdminChainIntent('随便说点什么', ADMIN)).toBe(false);
  });

  it('问状态 → 发状态卡', async () => {
    hoisted.generateObjectSafe.mockResolvedValue({ intent: 'status', target: '' });
    expect(await handleAdminChainIntent('现在服务端用的什么模型', ADMIN)).toBe(true);
    expect(lastCard().title).toBe('服务端模型');
  });

  it('问价格 → 发文本问价表，不发卡片', async () => {
    hoisted.generateObjectSafe.mockResolvedValue({ intent: 'price', target: '' });
    expect(await handleAdminChainIntent('各模型多少钱，上下文多大', ADMIN)).toBe(true);
    const text = hoisted.sent[hoisted.sent.length - 1]?.text ?? '';
    expect(text).toContain('服务端套餐');
    expect(text).toContain('免费');
    expect(text).toContain('1M');
    expect(hoisted.cards).toHaveLength(0);
  });

  it('说换主模型 + 指名道姓 → 直接落库', async () => {
    await setActiveChain([{ id: 'zhipu-flash' }]);
    hoisted.generateObjectSafe.mockResolvedValue({
      intent: 'set_primary',
      target: 'deepseek',
    });
    expect(await handleAdminChainIntent('主模型换成 deepseek 吧', ADMIN)).toBe(true);
    expect(hoisted.store.get(CHAIN_KEY)?.value).toMatchObject({
      entries: [{ id: 'deepseek-chat' }],
    });
  });

  it('自然语言切换同样先试连：失败不落库', async () => {
    await setActiveChain([{ id: 'zhipu-flash' }]);
    hoisted.generateObjectSafe.mockResolvedValue({
      intent: 'set_primary',
      target: 'deepseek',
    });
    hoisted.probeChainEntry.mockResolvedValue({
      ok: false,
      ms: 20,
      error: '429 rate limited',
    });
    expect(await handleAdminChainIntent('主模型换成 deepseek 吧', ADMIN)).toBe(true);
    expect(hoisted.store.get(CHAIN_KEY)?.value).toMatchObject({
      entries: [{ id: 'zhipu-flash' }],
    });
    const desc = String(lastCard().desc);
    expect(desc).toContain('切换失败');
    expect(desc).toContain('429 rate limited');
  });

  it('说换模型但没指名 → 发选择卡，不瞎猜', async () => {
    hoisted.generateObjectSafe.mockResolvedValue({ intent: 'set_primary', target: '' });
    expect(await handleAdminChainIntent('换个模型', ADMIN)).toBe(true);
    expect(hoisted.store.has(CHAIN_KEY)).toBe(false);
    expect(lastButtons().length).toBeGreaterThan(0);
  });

  it('设兜底 → 链变成主 + 兜底', async () => {
    await setActiveChain([{ id: 'zhipu-flash' }]);
    hoisted.generateObjectSafe.mockResolvedValue({
      intent: 'set_fallback',
      target: 'Claude',
    });
    expect(await handleAdminChainIntent('兜底用 claude', ADMIN)).toBe(true);
    expect(activeChain()).toEqual([{ id: 'zhipu-flash' }, { id: 'anthropic-sonnet' }]);
  });

  it('恢复默认 → 删掉覆盖', async () => {
    await setActiveChain([{ id: 'deepseek-chat' }]);
    hoisted.generateObjectSafe.mockResolvedValue({ intent: 'reset', target: '' });
    expect(await handleAdminChainIntent('恢复默认模型', ADMIN)).toBe(true);
    expect(hoisted.store.has(CHAIN_KEY)).toBe(false);
  });

  it('提示词带上当前链和可选套餐，让模型结合上下文理解', async () => {
    hoisted.env.LLM_PROFILE = 'zhipu-flash';
    await refreshChain();
    hoisted.generateObjectSafe.mockResolvedValue({ intent: 'other', target: '' });
    await handleAdminChainIntent('今天有什么新项目', ADMIN);
    const prompt = hoisted.generateObjectSafe.mock.calls[0]?.[1] as string;
    expect(prompt).toContain('当前服务端模型链：智谱 glm-4.7-flash');
    expect(prompt).toContain('deepseek-chat');
    expect(prompt).toContain('今天有什么新项目');
  });
});

describe('零模型兜底（管理员）', () => {
  it('短消息含价格词 → price；含模型/套餐 → status；其它 → null', () => {
    expect(classifyAdminModelFailSafe('现在用什么模型')).toBe('status');
    expect(classifyAdminModelFailSafe('换模型')).toBe('status');
    expect(classifyAdminModelFailSafe('套餐')).toBe('status');
    expect(classifyAdminModelFailSafe('各模型多少钱')).toBe('price');
    expect(classifyAdminModelFailSafe('上下文多大')).toBe('price');
    expect(classifyAdminModelFailSafe('今天有什么新项目')).toBeNull();
    // 超过 20 字更像搜索，不能劫持。
    expect(
      classifyAdminModelFailSafe('找几个模型压缩相关的仓库项目看看有没有新的'),
    ).toBeNull();
  });

  it('意图模型失败 + 「模型」→ 直接发状态卡，并说明是兜底', async () => {
    hoisted.generateObjectSafe.mockResolvedValue(null);
    expect(await handleAdminChainIntent('现在用什么模型', ADMIN)).toBe(true);
    expect(lastCard().title).toBe('服务端模型');
    expect(String(lastCard().desc)).toContain('模型理解暂时不可用');
  });

  it('意图模型失败 + 「价格」→ 发问价表（文本）', async () => {
    hoisted.generateObjectSafe.mockResolvedValue(null);
    expect(await handleAdminChainIntent('各模型多少钱', ADMIN)).toBe(true);
    expect(String(hoisted.sent[hoisted.sent.length - 1]?.text)).toContain('服务端套餐');
    expect(hoisted.cards).toHaveLength(0);
  });

  it('意图模型失败 + 普通消息 → 仍交给搜索，不吞消息', async () => {
    hoisted.generateObjectSafe.mockResolvedValue(null);
    expect(await handleAdminChainIntent('今天有什么新项目', ADMIN)).toBe(false);
    expect(hoisted.cards).toHaveLength(0);
  });

  it('非管理员不走兜底', async () => {
    hoisted.generateObjectSafe.mockResolvedValue(null);
    expect(await handleAdminChainIntent('现在用什么模型', 'someone-else')).toBe(false);
    expect(hoisted.cards).toHaveLength(0);
    expect(hoisted.sent).toHaveLength(0);
  });
});

describe('内置套餐表', () => {
  it('每个套餐都有非空 baseUrl/model/keyEnvs', () => {
    for (const profile of Object.values(LLM_PROFILES)) {
      expect(profile.baseUrl).toMatch(/^https?:\/\//);
      expect(profile.model).not.toBe('');
      expect(profile.keyEnvs.length).toBeGreaterThan(0);
      expect(profile.label).not.toBe('');
      expect(profile.contextK).toBeGreaterThan(0);
      expect(profile.priceNote).not.toBe('');
      expect(typeof profile.free).toBe('boolean');
    }
  });

  it('免费档标了 free，付费档没标；上下文按 K/M 显示', () => {
    expect(LLM_PROFILES['zhipu-flash']?.free).toBe(true);
    expect(LLM_PROFILES['zhipu-lite']?.free).toBe(true);
    expect(LLM_PROFILES['openrouter-nemotron-super']).toMatchObject({
      free: true,
      model: 'nvidia/nemotron-3.5-super-vl:free',
      keyEnvs: ['OPENROUTER_API_KEY'],
      baseUrl: 'https://openrouter.ai/api/v1',
    });
    expect(LLM_PROFILES['openrouter-nemotron-nano']).toMatchObject({
      free: true,
      model: 'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free',
      keyEnvs: ['OPENROUTER_API_KEY'],
      baseUrl: 'https://openrouter.ai/api/v1',
    });
    expect(LLM_PROFILES['deepseek-chat']?.free).toBe(false);
    expect(formatContextK(200)).toBe('200K');
    expect(formatContextK(1000)).toBe('1M');
    expect(PRICE_AS_OF).toMatch(/^\d{4}-\d{2}$/);
  });

  it('按钮短名不超 10 个字且不重复', () => {
    const shorts = Object.values(LLM_PROFILES).map((profile) => profile.short);
    for (const short of shorts) {
      expect(short).not.toBe('');
      expect(Array.from(short).length).toBeLessThanOrEqual(10);
    }
    expect(new Set(shorts).size).toBe(shorts.length);
  });
});
