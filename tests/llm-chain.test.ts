import { beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';

/**
 * 套餐链的运行时行为：主套餐失败自动换下一个、缺 Key 跳过、全部失败才返回 null。
 * 这里只测「链」，旧的 LLM_PROVIDER 分支仍由 tests/llm.test.ts 覆盖。
 */

const mocks = vi.hoisted(() => ({
  env: {
    LLM_PROFILE: undefined as string | undefined,
    ZHIPU_API_KEY: 'zhipu-key' as string | undefined,
    OPENROUTER_API_KEY: undefined as string | undefined,
    DEEPSEEK_API_KEY: 'deepseek-key' as string | undefined,
    AI_GATEWAY_API_KEY: undefined as string | undefined,
    ANTHROPIC_API_KEY: undefined as string | undefined,
    LLM_PROVIDER: 'anthropic',
    LLM_API_KEY: 'legacy-key',
    LLM_MODEL: 'legacy-model',
    LLM_BASE_URL: undefined as string | undefined,
  },
  createOpenAICompatible: vi.fn(),
  generateObject: vi.fn(),
  generateText: vi.fn(),
  noteUsage: vi.fn(),
  recordLlmFailure: vi.fn(async () => {}),
}));

vi.mock('../src/config', () => ({ env: mocks.env }));
vi.mock('@ai-sdk/openai-compatible', () => ({
  createOpenAICompatible: mocks.createOpenAICompatible,
}));
vi.mock('@ai-sdk/anthropic', () => ({
  createAnthropic: () => () => ({ provider: 'anthropic', modelId: 'x' }),
}));
vi.mock('../src/db/client.js', () => ({
  db: () => ({
    select: () => ({
      from: () => ({
        where: () => {
          const rows: unknown[] = [];
          return Object.assign(rows, { limit: async () => rows });
        },
      }),
    }),
    insert: () => ({ values: () => ({ onConflictDoUpdate: async () => {} }) }),
    delete: () => ({ where: async () => {} }),
  }),
}));
vi.mock('../src/agent/llm-failure', () => ({ recordLlmFailure: mocks.recordLlmFailure }));
vi.mock('../src/obs/trace', () => ({ noteUsage: mocks.noteUsage }));
vi.mock('ai', () => ({
  generateObject: mocks.generateObject,
  generateText: mocks.generateText,
}));

import { generateObjectSafe } from '../src/agent/llm.js';
import { resetChainCache, refreshChain } from '../src/agent/llm-profiles.js';

const schema = z.object({ title: z.string() });

beforeEach(async () => {
  vi.clearAllMocks();
  mocks.env.LLM_PROFILE = undefined;
  mocks.env.ZHIPU_API_KEY = 'zhipu-key';
  mocks.env.OPENROUTER_API_KEY = undefined;
  mocks.env.DEEPSEEK_API_KEY = 'deepseek-key';
  mocks.createOpenAICompatible.mockImplementation((settings: { name: string }) => ({
    chatModel: (modelId: string) => ({ provider: settings.name, modelId }),
  }));
  vi.spyOn(console, 'error').mockImplementation(() => {});
  vi.spyOn(console, 'log').mockImplementation(() => {});
  vi.spyOn(console, 'warn').mockImplementation(() => {});
  resetChainCache();
  await refreshChain();
});

describe('套餐链回退', () => {
  it('主套餐 429 → 自动换下一个，成功即返回', async () => {
    mocks.env.LLM_PROFILE = 'zhipu-flash,deepseek-chat';
    await refreshChain();
    mocks.generateObject
      .mockRejectedValueOnce(new Error('429 rate limited'))
      .mockResolvedValueOnce({ object: { title: 'ok' } });

    const result = await generateObjectSafe(schema, 'p');

    expect(result).toEqual({ title: 'ok' });
    expect(mocks.generateObject).toHaveBeenCalledTimes(2);
    const first = mocks.generateObject.mock.calls[0][0] as { model: unknown };
    const second = mocks.generateObject.mock.calls[1][0] as { model: unknown };
    expect(first.model).toEqual({ provider: 'zhipu-flash', modelId: 'glm-4.7-flash' });
    expect(second.model).toEqual({ provider: 'deepseek-chat', modelId: 'deepseek-flash' });
    expect(mocks.recordLlmFailure).not.toHaveBeenCalled();
  });

  it('全部失败 → 只记最后一次失败，返回 null', async () => {
    mocks.env.LLM_PROFILE = 'zhipu-flash,deepseek-chat';
    await refreshChain();
    mocks.generateObject.mockRejectedValue(new Error('503 down'));

    await expect(generateObjectSafe(schema, 'p')).resolves.toBeNull();
    expect(mocks.generateObject).toHaveBeenCalledTimes(2);
    expect(mocks.recordLlmFailure).toHaveBeenCalledTimes(1);
    expect(mocks.recordLlmFailure).toHaveBeenCalledWith(
      expect.objectContaining({
        provider: 'deepseek-chat',
        model: 'deepseek-flash',
        message: expect.stringContaining('503'),
      }),
    );
  });

  it('缺 Key 的套餐直接跳过，不浪费一次调用', async () => {
    mocks.env.LLM_PROFILE = 'deepseek-chat,zhipu-flash';
    mocks.env.DEEPSEEK_API_KEY = undefined;
    await refreshChain();
    mocks.generateObject.mockResolvedValue({ object: { title: 'ok' } });

    await generateObjectSafe(schema, 'p');

    expect(mocks.generateObject).toHaveBeenCalledTimes(1);
    const call = mocks.generateObject.mock.calls[0][0] as { model: unknown };
    expect(call.model).toEqual({ provider: 'zhipu-flash', modelId: 'glm-4.7-flash' });
  });

  it('OpenRouter 免费档可接在智谱后兜底：用 OPENROUTER_API_KEY 与 /api/v1', async () => {
    mocks.env.LLM_PROFILE = 'zhipu-flash,openrouter-nemotron-super';
    mocks.env.OPENROUTER_API_KEY = 'or-key';
    await refreshChain();
    mocks.generateObject
      .mockRejectedValueOnce(new Error('429 rate limited'))
      .mockResolvedValueOnce({ object: { title: 'ok' } });

    const result = await generateObjectSafe(schema, 'p');

    expect(result).toEqual({ title: 'ok' });
    expect(mocks.createOpenAICompatible).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'openrouter-nemotron-super',
        baseURL: 'https://openrouter.ai/api/v1',
        apiKey: 'or-key',
      }),
    );
    const second = mocks.generateObject.mock.calls[1][0] as { model: unknown };
    expect(second.model).toEqual({
      provider: 'openrouter-nemotron-super',
      modelId: 'nvidia/nemotron-3.5-super-vl:free',
    });
  });

  it('id=model 的临时覆盖生效（换促销模型不用改代码）', async () => {
    mocks.env.LLM_PROFILE = 'zhipu-flash=glm-4.5-flash';
    await refreshChain();
    mocks.generateObject.mockResolvedValue({ object: { title: 'ok' } });

    await generateObjectSafe(schema, 'p');

    expect(mocks.createOpenAICompatible).toHaveBeenCalledWith(
      expect.objectContaining({ name: 'zhipu-flash' }),
    );
    const call = mocks.generateObject.mock.calls[0][0] as { model: unknown };
    expect(call.model).toEqual({ provider: 'zhipu-flash', modelId: 'glm-4.5-flash' });
  });

  it('一个可用套餐都没有 → 不调用模型，记录原因后返回 null', async () => {
    mocks.env.LLM_PROFILE = 'deepseek-chat';
    mocks.env.DEEPSEEK_API_KEY = undefined;
    await refreshChain();

    await expect(generateObjectSafe(schema, 'p')).resolves.toBeNull();
    expect(mocks.generateObject).not.toHaveBeenCalled();
    expect(mocks.recordLlmFailure).toHaveBeenCalledWith(
      expect.objectContaining({ message: expect.stringContaining('没有可用的模型套餐') }),
    );
  });

  it('deadlineMs 到点后不再换下一个套餐', async () => {
    mocks.env.LLM_PROFILE = 'zhipu-flash,deepseek-chat';
    await refreshChain();
    mocks.generateObject.mockImplementation(async () => {
      await new Promise((resolve) => setTimeout(resolve, 30));
      throw new Error('timeout');
    });

    const result = await generateObjectSafe(schema, 'p', undefined, {
      deadlineMs: Date.now() + 10,
    });

    expect(result).toBeNull();
    expect(mocks.generateObject).toHaveBeenCalledTimes(1);
  });

  it('共享熔断器打开后不再调用模型', async () => {
    mocks.env.LLM_PROFILE = 'zhipu-flash,deepseek-chat';
    await refreshChain();
    mocks.generateObject.mockRejectedValue(new Error('down'));
    const circuit = { open: false };

    await expect(
      generateObjectSafe(schema, 'p', undefined, { circuit }),
    ).resolves.toBeNull();
    expect(circuit.open).toBe(true);
    mocks.generateObject.mockClear();

    await expect(
      generateObjectSafe(schema, 'p', undefined, { circuit }),
    ).resolves.toBeNull();
    expect(mocks.generateObject).not.toHaveBeenCalled();
  });
});
