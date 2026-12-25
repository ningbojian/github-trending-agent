import { beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import {
  DEFAULT_TIMEOUT_MS,
  buildProfileModel,
  extraLlmHeaders,
  generateObjectSafe,
  llm,
  llmFor,
  probeChainEntry,
  redactKey,
} from '../src/agent/llm';
import { LLM_PROFILES } from '../src/agent/llm-profiles';

/**
 * env 惰性单例策略（同 callback.test.ts）：用 vi.mock 固定 src/config，
 * 测试中直接改写 mocks.env 即可切换提供商，无需 resetModules。
 *
 * 所有 keyEnvs 字段都先声明成 undefined：`profileApiKey` 直接读 env 对象，
 * 测试里按需赋值即可，不需要改 config.ts。
 */
const mocks = vi.hoisted(() => ({
  env: {
    LLM_PROVIDER: 'anthropic',
    LLM_API_KEY: 'test-llm-api-key' as string | undefined,
    LLM_MODEL: 'test-model',
    LLM_BASE_URL: undefined as string | undefined,
    ZHIPU_API_KEY: undefined as string | undefined,
    DEEPSEEK_API_KEY: undefined as string | undefined,
    ANTHROPIC_API_KEY: undefined as string | undefined,
    AI_GATEWAY_API_KEY: undefined as string | undefined,
  },
  createAnthropic: vi.fn(),
  createOpenAICompatible: vi.fn(),
  generateObject: vi.fn(),
  generateText: vi.fn(),
  noteUsage: vi.fn(),
  recordLlmFailure: vi.fn(async () => {}),
}));

vi.mock('../src/config', () => ({ env: mocks.env }));
vi.mock('@ai-sdk/anthropic', () => ({ createAnthropic: mocks.createAnthropic }));
vi.mock('@ai-sdk/openai-compatible', () => ({
  createOpenAICompatible: mocks.createOpenAICompatible,
}));
vi.mock('../src/agent/llm-failure', () => ({ recordLlmFailure: mocks.recordLlmFailure }));
vi.mock('../src/obs/trace', () => ({ noteUsage: mocks.noteUsage }));
vi.mock('ai', () => ({
  generateObject: mocks.generateObject,
  generateText: mocks.generateText,
}));

/** 每个 createXxx 工厂返回可辨识的假 provider，便于断言分支与 modelId。 */
const fakeProvider =
  (name: string) =>
  (modelId: string): { provider: string; modelId: string } => ({
    provider: name,
    modelId,
  });

beforeEach(() => {
  vi.clearAllMocks();
  mocks.env.LLM_PROVIDER = 'anthropic';
  mocks.env.LLM_API_KEY = 'test-llm-api-key';
  mocks.env.LLM_MODEL = 'test-model';
  mocks.env.LLM_BASE_URL = undefined;
  mocks.env.ZHIPU_API_KEY = undefined;
  mocks.env.DEEPSEEK_API_KEY = undefined;
  mocks.env.ANTHROPIC_API_KEY = undefined;
  mocks.env.AI_GATEWAY_API_KEY = undefined;
  mocks.createAnthropic.mockImplementation(() => fakeProvider('anthropic'));
  mocks.createOpenAICompatible.mockImplementation(() => ({
    chatModel: (modelId: string) => ({ provider: 'compatible-chat', modelId }),
  }));
  mocks.generateObject.mockReset();
  mocks.generateText.mockReset();
});

describe('llm provider branching（旧 LLM_PROVIDER → 合成套餐 → 统一适配器）', () => {
  it('anthropic: createAnthropic + 内置 endpoint', () => {
    mocks.env.LLM_PROVIDER = 'anthropic';

    expect(llm()).toEqual({ provider: 'anthropic', modelId: 'test-model' });
    expect(mocks.createAnthropic).toHaveBeenCalledTimes(1);
    expect(mocks.createAnthropic).toHaveBeenCalledWith({
      apiKey: 'test-llm-api-key',
      baseURL: 'https://api.anthropic.com',
    });
    expect(mocks.createOpenAICompatible).not.toHaveBeenCalled();
  });

  it('OpenAI 兼容厂商：统一走 createOpenAICompatible().chatModel + 内置 endpoint', () => {
    // 之前 openai / deepseek / ali / zhipu / ... 各走各的 SDK；现在全部由
    // LEGACY_PROVIDERS 这张表驱动，与套餐链共用 buildProfileModel。
    const expected: Array<[string, string]> = [
      ['openai', 'https://api.openai.com/v1'],
      ['deepseek', 'https://api.deepseek.com'],
      ['ali', 'https://dashscope-intl.aliyuncs.com/compatible-mode/v1'],
      ['zhipu', 'https://open.bigmodel.cn/api/paas/v4'],
      ['moonshot', 'https://api.moonshot.cn/v1'],
      ['gemini', 'https://generativelanguage.googleapis.com/v1beta/openai'],
      ['ollama', 'http://localhost:11434/v1'],
      ['vercel', 'https://ai-gateway.vercel.sh/v1'],
    ];
    for (const [provider, baseURL] of expected) {
      mocks.createOpenAICompatible.mockClear();
      mocks.env.LLM_PROVIDER = provider;
      expect(llm()).toEqual({ provider: 'compatible-chat', modelId: 'test-model' });
      expect(mocks.createOpenAICompatible).toHaveBeenCalledWith({
        name: provider,
        apiKey: 'test-llm-api-key',
        baseURL,
      });
    }
    // 绝不能走 @ai-sdk/openai（默认入口是 /responses，且会带上 json_schema
    // structured outputs，GLM / DeepSeek 等后端收到直接 400）。
    expect(mocks.createAnthropic).not.toHaveBeenCalled();
  });

  it('mimo: 复用 Anthropic 客户端 + MiMo baseURL', () => {
    mocks.env.LLM_PROVIDER = 'mimo';
    mocks.createAnthropic.mockImplementation(() => fakeProvider('mimo'));

    expect(llm()).toEqual({ provider: 'mimo', modelId: 'test-model' });
    expect(mocks.createAnthropic).toHaveBeenCalledWith({
      apiKey: 'test-llm-api-key',
      baseURL: 'https://api.xiaomimimo.com/anthropic',
    });
    expect(mocks.createOpenAICompatible).not.toHaveBeenCalled();
  });

  it('opencode: 保留旧路径的网关地址与会话头（400 MissingSessionID 的修复不回退）', () => {
    mocks.env.LLM_PROVIDER = 'opencode';

    expect(llm()).toEqual({ provider: 'compatible-chat', modelId: 'test-model' });
    expect(mocks.createOpenAICompatible).toHaveBeenCalledWith({
      name: 'opencode',
      apiKey: 'test-llm-api-key',
      baseURL: 'https://opencode.ai/inference/go/openai/v1',
      headers: { 'x-opencode-session': 'ghtrending-digest' },
    });
  });

  it('LLM_BASE_URL 覆盖内置 endpoint（区域端点 / 代理 / 自建网关）', () => {
    // 大陆账号/企业代理常需把 endpoint 指到同区域地址；忽略这个变量会让
    // 请求打到内置地址而静默失败。
    mocks.env.LLM_PROVIDER = 'deepseek';
    mocks.env.LLM_BASE_URL = 'https://proxy.example.com/deepseek';
    llm();
    expect(mocks.createOpenAICompatible).toHaveBeenLastCalledWith({
      name: 'deepseek',
      apiKey: 'test-llm-api-key',
      baseURL: 'https://proxy.example.com/deepseek',
    });

    mocks.env.LLM_PROVIDER = 'vercel';
    mocks.env.LLM_BASE_URL = 'https://gateway.example.com/v1';
    llm();
    expect(mocks.createOpenAICompatible).toHaveBeenLastCalledWith({
      name: 'vercel',
      apiKey: 'test-llm-api-key',
      baseURL: 'https://gateway.example.com/v1',
    });
  });

  it('custom: 用 LLM_BASE_URL 作为 OpenAI 兼容 endpoint', () => {
    mocks.env.LLM_PROVIDER = 'custom';
    mocks.env.LLM_BASE_URL = 'https://llm.internal.example.com/v1';

    expect(llm()).toEqual({ provider: 'compatible-chat', modelId: 'test-model' });
    expect(mocks.createOpenAICompatible).toHaveBeenCalledWith({
      name: 'custom',
      apiKey: 'test-llm-api-key',
      baseURL: 'https://llm.internal.example.com/v1',
    });
  });

  it('custom: 缺 LLM_BASE_URL 时抛清晰错误', () => {
    mocks.env.LLM_PROVIDER = 'custom';
    mocks.env.LLM_BASE_URL = undefined;

    expect(() => llm()).toThrow(/LLM_BASE_URL/);
    expect(mocks.createOpenAICompatible).not.toHaveBeenCalled();
  });

  it('trims and lowercases the provider slug', () => {
    mocks.env.LLM_PROVIDER = '  Zhipu ';

    expect(llm()).toEqual({ provider: 'compatible-chat', modelId: 'test-model' });
    expect(mocks.createOpenAICompatible).toHaveBeenCalledWith({
      name: 'zhipu',
      apiKey: 'test-llm-api-key',
      baseURL: 'https://open.bigmodel.cn/api/paas/v4',
    });
  });

  it('reads env at call time so a changed LLM_PROVIDER switches the branch', () => {
    expect(llm()).toEqual({ provider: 'anthropic', modelId: 'test-model' });
    mocks.env.LLM_PROVIDER = 'deepseek';
    expect(llm()).toEqual({ provider: 'compatible-chat', modelId: 'test-model' });
    expect(mocks.createAnthropic).toHaveBeenCalledTimes(1);
    expect(mocks.createOpenAICompatible).toHaveBeenCalledTimes(1);
  });

  it('throws a clear error naming the allowed values for an unknown provider', () => {
    mocks.env.LLM_PROVIDER = 'vertex';

    expect(() => llm()).toThrow(/vertex/);
    expect(() => llm()).toThrow(/anthropic, openai, deepseek, ali, mimo/);
    expect(() => llm()).toThrow(/vercel/);
    expect(mocks.createAnthropic).not.toHaveBeenCalled();
    expect(mocks.createOpenAICompatible).not.toHaveBeenCalled();
  });
});

describe('LLM_PROFILES → buildProfileModel（数据驱动适配器）', () => {
  it('每个内置套餐都能直接构建，新增套餐不用改适配器', () => {
    for (const profile of Object.values(LLM_PROFILES)) {
      const model = buildProfileModel(profile, 'key-for-test', profile.model);
      expect(model).toEqual(
        profile.api === 'anthropic'
          ? { provider: 'anthropic', modelId: profile.model }
          : { provider: 'compatible-chat', modelId: profile.model },
      );
    }
  });

  it('套餐声明的 headers 原样传给适配器（个别网关要的 session 头）', () => {
    buildProfileModel(
      {
        id: 'gateway-x',
        api: 'openai',
        baseUrl: 'https://gw.example.com/v1',
        headers: { 'x-session': 's1' },
      },
      'k',
      'm',
    );
    expect(mocks.createOpenAICompatible).toHaveBeenCalledWith({
      name: 'gateway-x',
      baseURL: 'https://gw.example.com/v1',
      apiKey: 'k',
      headers: { 'x-session': 's1' },
    });
  });

  it('没有 headers 时不传 headers 字段', () => {
    buildProfileModel(
      { id: 'plain', api: 'openai', baseUrl: 'https://x.example.com/v1' },
      'k',
      'm',
    );
    expect(mocks.createOpenAICompatible).toHaveBeenCalledWith({
      name: 'plain',
      baseURL: 'https://x.example.com/v1',
      apiKey: 'k',
    });
  });
});

describe('probeChainEntry — 切换前试连', () => {
  it('成功：发一条 1-token 的 generateText，返回 ok', async () => {
    mocks.generateText.mockResolvedValue({ text: 'p' });
    const result = await probeChainEntry({ id: 'vercel' });

    expect(result.ok).toBe(true);
    expect(mocks.generateText).toHaveBeenCalledTimes(1);
    const call = mocks.generateText.mock.calls[0][0];
    expect(call.model).toEqual({
      provider: 'compatible-chat',
      modelId: 'deepseek/deepseek-v4.1-flash',
    });
    expect(call.prompt).toBe('ping');
    expect(call.maxOutputTokens).toBe(1);
    expect(call.maxRetries).toBe(0);
    expect(call.abortSignal).toBeInstanceOf(AbortSignal);
  });

  it('失败：ok:false + 脱敏后的原因，监听键不回显', async () => {
    mocks.generateText.mockRejectedValue(
      new Error('401 invalid key: test-llm-api-key'),
    );
    const result = await probeChainEntry({ id: 'vercel' });

    expect(result.ok).toBe(false);
    expect(result.error).toContain('401 invalid key: ***');
    expect(JSON.stringify(result)).not.toContain('test-llm-api-key');
  });

  it('缺 Key / 未知套餐：不发请求，直接 ok:false', async () => {
    mocks.env.LLM_API_KEY = undefined;
    const noKey = await probeChainEntry({ id: 'vercel' });
    expect(noKey.ok).toBe(false);
    expect(noKey.error).toContain('missing AI_GATEWAY_API_KEY / LLM_API_KEY');

    const unknown = await probeChainEntry({ id: 'does-not-exist' });
    expect(unknown.ok).toBe(false);
    expect(unknown.error).toContain('does-not-exist');
    expect(mocks.generateText).not.toHaveBeenCalled();
  });

  it('套餐模型覆盖（id=model）会生效', async () => {
    mocks.generateText.mockResolvedValue({ text: 'p' });
    await probeChainEntry({ id: 'vercel', model: 'anthropic/claude-sonnet-4.6' });
    expect(mocks.generateText.mock.calls[0][0].model).toEqual({
      provider: 'compatible-chat',
      modelId: 'anthropic/claude-sonnet-4.6',
    });
  });

  it('超时会中止请求并尽快返回 ok:false', async () => {
    mocks.generateText.mockImplementation(
      ({ abortSignal }: { abortSignal: AbortSignal }) =>
        new Promise((_resolve, reject) => {
          abortSignal.addEventListener('abort', () =>
            reject(new Error('The operation was aborted')),
          );
        }),
    );
    const started = Date.now();
    const result = await probeChainEntry({ id: 'vercel' }, 20);

    expect(result.ok).toBe(false);
    expect(Date.now() - started).toBeLessThan(1000);
  });
});

describe('generateObjectSafe — 用户自备 Key（override）', () => {
  const schema = z.object({ ok: z.boolean() });
  const OVERRIDE = {
    baseUrl: 'https://api.deepseek.com/v1',
    model: 'deepseek-chat',
    apiKey: 'sk-user-own-key-123456',
  };

  it('OpenCode Go 地址 → 构造模型时带 x-opencode-session', async () => {
    mocks.generateObject.mockResolvedValue({ object: { ok: true } });

    await generateObjectSafe(schema, 'p', {
      ...OVERRIDE,
      baseUrl: 'https://opencode.ai/inference/go/openai/v1',
    });

    expect(mocks.createOpenAICompatible).toHaveBeenCalledWith(
      expect.objectContaining({
        headers: { 'x-opencode-session': expect.any(String) },
      }),
    );
  });

  it('走 createOpenAICompatible + chatModel（与 vercel 同一个理由：最朴素的 chat/completions）', async () => {
    mocks.generateObject.mockResolvedValue({ object: { ok: true } });

    await generateObjectSafe(schema, 'p', OVERRIDE);

    expect(mocks.createOpenAICompatible).toHaveBeenCalledWith({
      name: 'user',
      baseURL: OVERRIDE.baseUrl,
      apiKey: OVERRIDE.apiKey,
      headers: {},
    });
    expect(mocks.generateObject).toHaveBeenCalledWith({
      model: { provider: 'compatible-chat', modelId: OVERRIDE.model },
      schema,
      prompt: 'p',
      maxRetries: 0,
      abortSignal: expect.any(AbortSignal),
    });
    // 用户自己的 Key 生效时，运营方 env 的 provider 完全不该参与
    expect(mocks.createAnthropic).not.toHaveBeenCalled();
    expect(mocks.createOpenAICompatible).toHaveBeenCalledTimes(1);
  });

  it('日志把 provider 记为 user，方便区分「烧的是谁的额度」', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => {});
    mocks.generateObject.mockResolvedValue({ object: { ok: true } });

    await generateObjectSafe(schema, 'p', OVERRIDE);

    expect(String(log.mock.calls[0][0])).toContain('provider=user');
    expect(String(log.mock.calls[0][0])).toContain(`model=${OVERRIDE.model}`);
    log.mockRestore();
  });

  it('失败原因里的 Key 一律脱敏（日志与 llm:last-error 都不得出现明文）', async () => {
    const error = vi.spyOn(console, 'error').mockImplementation(() => {});
    mocks.generateObject.mockRejectedValue(
      new Error(`401 invalid key: ${OVERRIDE.apiKey} (header Authorization)`),
    );

    await expect(generateObjectSafe(schema, 'p', OVERRIDE)).resolves.toBeNull();

    const logged = JSON.stringify(error.mock.calls);
    expect(logged).not.toContain(OVERRIDE.apiKey);
    // 按当前 Key 原值精确替换，不再依赖它是否以 sk- 开头
    expect(logged).toContain('401 invalid key: ***');
    const recorded = JSON.stringify(mocks.recordLlmFailure.mock.calls);
    expect(recorded).not.toContain(OVERRIDE.apiKey);
    expect(recorded).toContain('provider');
    error.mockRestore();
  });

  it('运营方 env 坏掉时，override 仍然可用（不读 env 的模型配置）', async () => {
    const descriptor = Object.getOwnPropertyDescriptor(mocks.env, 'LLM_PROVIDER');
    Object.defineProperty(mocks.env, 'LLM_PROVIDER', {
      configurable: true,
      get() {
        throw new Error('Invalid environment variables');
      },
    });
    mocks.generateObject.mockResolvedValue({ object: { ok: true } });

    try {
      await expect(generateObjectSafe(schema, 'p', OVERRIDE)).resolves.toEqual({
        ok: true,
      });
    } finally {
      if (descriptor) Object.defineProperty(mocks.env, 'LLM_PROVIDER', descriptor);
    }
  });
});

describe('extraLlmHeaders', () => {
  it('opencode.ai → 带 x-opencode-session，否则网关 400 MissingSessionID', () => {
    const headers = extraLlmHeaders('https://opencode.ai/inference/go/openai/v1');
    expect(headers['x-opencode-session']).toBeTruthy();
  });

  it('其他厂商 → 不加额外头', () => {
    expect(extraLlmHeaders('https://api.deepseek.com/v1')).toEqual({});
    expect(extraLlmHeaders('not a url')).toEqual({});
  });
});

describe('llmFor', () => {
  it('用给定配置建模型，不碰任何 env', () => {
    mocks.env.LLM_PROVIDER = 'vertex'; // 未知提供商：只要读了 env 就会抛

    expect(
      llmFor({ baseUrl: 'https://x.example.com/v1', model: 'm', apiKey: 'k' }),
    ).toEqual({ provider: 'compatible-chat', modelId: 'm' });
  });
});

describe('redactKey — 日志脱敏', () => {
  it('抹掉当前 Key 原值（不依赖 sk- 前缀）', () => {
    expect(redactKey('401 for key zhipu-id.secret-value-xyz', 'zhipu-id.secret-value-xyz')).toBe(
      '401 for key ***',
    );
  });

  it('仍然兜住 sk- 长串', () => {
    expect(redactKey('bad sk-abcdefgh12345678')).toBe('bad sk-***');
  });

  it('太短的 secret 不替换，避免误伤普通词', () => {
    expect(redactKey('test failed', 'test')).toBe('test failed');
  });
});

describe('generateObjectSafe', () => {
  const schema = z.object({ title: z.string(), stars: z.number() });

  it('passes the llm model, schema and prompt through and returns the object', async () => {
    mocks.generateObject.mockResolvedValue({
      object: { title: 'trending-repo', stars: 42 },
    });

    const result = await generateObjectSafe(schema, 'summarize this repo');

    expect(result).toEqual({ title: 'trending-repo', stars: 42 });
    expect(mocks.generateObject).toHaveBeenCalledTimes(1);
    expect(mocks.generateObject).toHaveBeenCalledWith({
      model: { provider: 'anthropic', modelId: 'test-model' },
      schema,
      prompt: 'summarize this repo',
      maxRetries: 0,
      abortSignal: expect.any(AbortSignal),
    });
  });

  it('returns null instead of rejecting when generateObject throws (SDK/network failure)', async () => {
    mocks.generateObject.mockRejectedValue(new Error('network down'));

    await expect(generateObjectSafe(schema, 'x')).resolves.toBeNull();
    // 失败没有用量可记：成本看板不应凭空多一笔。
    expect(mocks.noteUsage).not.toHaveBeenCalled();
  });

  it('reports token usage to the current trace (cost dashboard)', async () => {
    mocks.generateObject.mockResolvedValue({
      object: { title: 'x', stars: 1 },
      usage: { inputTokens: 1200, outputTokens: 80 },
    });

    await generateObjectSafe(schema, 'p');

    expect(mocks.noteUsage).toHaveBeenCalledWith(1200, 80);
  });

  it('accepts the legacy prompt/completion token field names', async () => {
    mocks.generateObject.mockResolvedValue({
      object: { title: 'x', stars: 1 },
      usage: { promptTokens: 300, completionTokens: 40 },
    });

    await generateObjectSafe(schema, 'p');

    expect(mocks.noteUsage).toHaveBeenCalledWith(300, 40);
  });

  it('logs the failure reason so a broken provider is visible in the logs', async () => {
    // 静默 null 会让「未知提供商 / 缺 baseURL / 鉴权失败」永远查不出来，
    // 表现为线上一直没有中文简介。
    const spy = vi.spyOn(console, 'error').mockImplementation(() => {});
    mocks.generateObject.mockRejectedValue(new Error('invalid api key'));

    await generateObjectSafe(schema, 'x');

    expect(spy).toHaveBeenCalledTimes(1);
    expect(String(spy.mock.calls[0][0])).toContain('provider=anthropic');
    expect(String(spy.mock.calls[0][1])).toContain('invalid api key');
    spy.mockRestore();
  });

  it('returns null when the returned object fails zod validation', async () => {
    mocks.generateObject.mockResolvedValue({
      object: { title: 123, stars: 'many' },
    });

    await expect(generateObjectSafe(schema, 'x')).resolves.toBeNull();
  });

  it('records the failure to the DB so it can be read without Vercel logs', async () => {
    // 失败只写 console.error 时，没有 Vercel 日志权限就完全无从排查：
    // 线上表现只是「简介一直是英文」，看不出是密钥、模型名还是请求体的问题。
    mocks.generateObject.mockRejectedValue(new Error('400 unsupported response_format'));
    vi.spyOn(console, 'error').mockImplementation(() => {});

    await generateObjectSafe(schema, 'x');

    expect(mocks.recordLlmFailure).toHaveBeenCalledTimes(1);
    expect(mocks.recordLlmFailure).toHaveBeenCalledWith(
      expect.objectContaining({
        provider: 'anthropic',
        model: 'test-model',
        message: expect.stringContaining('unsupported response_format'),
      }),
    );
  });

  it('does not record anything when generation succeeds', async () => {
    mocks.generateObject.mockResolvedValue({
      object: { title: 'trending-repo', stars: 42 },
    });
    vi.spyOn(console, 'log').mockImplementation(() => {});

    await generateObjectSafe(schema, 'x');

    expect(mocks.recordLlmFailure).not.toHaveBeenCalled();
  });

  it('returns null instead of rejecting when the provider itself cannot be created', async () => {
    mocks.env.LLM_PROVIDER = 'vertex';

    await expect(generateObjectSafe(schema, 'x')).resolves.toBeNull();
    expect(mocks.generateObject).not.toHaveBeenCalled();
  });

  it('returns null instead of rejecting when reading env itself throws', async () => {
    // 生产上 env 是懒加载 Proxy：变量缺失/非法时，读取即抛出。
    // 老实现把 env.LLM_PROVIDER 直接写在 catch 里，于是这个错误会在
    // catch 里二次抛出，冒泡到调用方（fail-open 变成 fail-crash）。
    const descriptor = Object.getOwnPropertyDescriptor(mocks.env, 'LLM_PROVIDER');
    Object.defineProperty(mocks.env, 'LLM_PROVIDER', {
      configurable: true,
      get() {
        throw new Error('Invalid environment variables: LLM_API_KEY');
      },
    });
    vi.spyOn(console, 'error').mockImplementation(() => {});

    try {
      await expect(generateObjectSafe(schema, 'x')).resolves.toBeNull();
    } finally {
      if (descriptor) Object.defineProperty(mocks.env, 'LLM_PROVIDER', descriptor);
    }
  });
});

describe('generateObjectSafe — 重试与超时', () => {
  const schema = z.object({ ok: z.boolean() });

  it('一次失败就是一次失败：maxRetries 为 0，不串行重试三次', async () => {
    // SDK 默认 maxRetries = 2：provider 抽风时会串行重试三次才回退，
    // 而这条链路上本来就有一条「失败立即走正则」的免费退路。
    mocks.generateObject.mockResolvedValue({ object: { ok: true } });

    await generateObjectSafe(schema, 'p');

    expect(mocks.generateObject.mock.calls[0][0].maxRetries).toBe(0);
  });

  it('超时会真的中止请求并立刻回退成 null，而不是挂到平台超时', async () => {
    // 真实 SDK 会监听 abortSignal；这里用 mock 复现同一行为，
    // 断言的是「超时信号确实被接上并触发了」。
    mocks.generateObject.mockImplementation(
      ({ abortSignal }: { abortSignal: AbortSignal }) =>
        new Promise((_resolve, reject) => {
          abortSignal.addEventListener('abort', () =>
            reject(new Error('The operation was aborted')),
          );
        }),
    );
    vi.spyOn(console, 'error').mockImplementation(() => {});
    const started = Date.now();

    await expect(
      generateObjectSafe(schema, 'p', undefined, { timeoutMs: 20 }),
    ).resolves.toBeNull();

    expect(Date.now() - started).toBeLessThan(1000);
  });

  it('默认超时 30 秒（摘要批量要留足余量）', async () => {
    mocks.generateObject.mockResolvedValue({ object: { ok: true } });

    await generateObjectSafe(schema, 'p');

    const signal = mocks.generateObject.mock.calls[0][0]
      .abortSignal as AbortSignal;
    expect(signal).toBeInstanceOf(AbortSignal);
    expect(signal.aborted).toBe(false);
    expect(DEFAULT_TIMEOUT_MS).toBe(30_000);
  });
});
