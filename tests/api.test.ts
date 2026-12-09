import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * env 惰性单例策略：env Proxy 首次属性访问才 loadEnv 并缓存，跨用例切换必须
 * vi.stubEnv 后 vi.resetModules + 动态 import（沿用 tests/config.test.ts 先例）。
 * 本文件在触碰 env 前给 schema 全部必填 key 填占位值（loadEnv 要求全量必填）。
 * 凭据为单元测试专用假值（非真实密钥）。
 */
const BASE_ENV: Record<string, string> = {
  NEON_DATABASE_URL: 'postgres://test',
  LLM_PROVIDER: 'openai',
  LLM_API_KEY: 'unit-test-llm-key',
  LLM_MODEL: 'unit-test-model',
  WECOM_CORP_ID: 'ww-test',
  WECOM_AGENT_ID: '1000002',
  WECOM_SECRET: 'unit-test-secret',
  WECOM_CALLBACK_TOKEN: 'unit-test-callback-token',
  WECOM_CALLBACK_AES_KEY: 'unit-test-aes-key',
  GITHUB_CLIENT_ID: 'unit-test-client-id',
  GITHUB_CLIENT_SECRET: 'unit-test-client-secret',
  GITHUB_OAUTH_REDIRECT_URI: 'https://agent.example.com/api/oauth-github',
  CRON_SECRET: 'unit-test-cron-secret',
  TOKEN_ENCRYPT_KEY: 'unit-test-encrypt-key',
};

/**
 * db mock（供 src/wecom/api 的 kv_cache 读写）。
 * 桩沿用 tests/callback.test.ts 的宽松风格：select 预钉一行新鲜 token（tok-123），
 * 命中即免走 gettoken fetch——每用例 fetch 只会被 message/send 调一次。
 */
const dbState = vi.hoisted(() => ({
  selectRows: [] as Array<Record<string, unknown>>,
  insertValues: [] as Array<Record<string, unknown>>,
}));

vi.mock('../src/db/client.js', () => ({
  db: () => ({
    select: () => ({
      from: () => ({
        where: () => Promise.resolve([...dbState.selectRows]),
      }),
    }),
    insert: () => ({
      values: (values: Record<string, unknown>) => {
        dbState.insertValues.push(values);
        return { onConflictDoUpdate: () => Promise.resolve() };
      },
    }),
  }),
}));

type RelayOverrides = Partial<{
  WECOM_RELAY_URL: string | undefined;
  WECOM_RELAY_SECRET: string | undefined;
}>;

/**
 * 按用例注入 env：先 stubEnv 全量（override 传 undefined 即删键），再重置模块
 * 缓存并动态 import——否则 env Proxy 的 loadEnv 结果在首例后粘滞不变。
 */
async function loadApiWithEnv(overrides: RelayOverrides = {}) {
  for (const [key, value] of Object.entries({ ...BASE_ENV, ...overrides })) {
    vi.stubEnv(key, value);
  }
  vi.resetModules();
  const api = await import('../src/wecom/api.js');
  api.resetAccessTokenCache();
  return api;
}

/** 桩 fetch：单次成功应答 { errcode: 0 }（照抄 tests/callback.test.ts 模式）。 */
function stubFetchOk(): ReturnType<typeof vi.fn> {
  const fetchMock = vi.fn().mockResolvedValue(
    new Response(JSON.stringify({ errcode: 0, errmsg: 'ok' }), { status: 200 }),
  );
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}

beforeEach(() => {
  // kv token 预钉新鲜行：getWeComAccessToken 直接命中，不触发 gettoken。
  dbState.selectRows = [
    {
      key: 'wecom_access_token',
      value: { token: 'tok-123' },
      expiresAt: new Date(Date.now() + 60 * 60 * 1000),
    },
  ];
  dbState.insertValues = [];
});

afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe('sendWeComText — message/send 出站中转（env 门控）', () => {
  it('WECOM_RELAY_URL + WECOM_RELAY_SECRET 皆有值 → 走中转并带 X-Relay-Secret 头', async () => {
    const { sendWeComText } = await loadApiWithEnv({
      WECOM_RELAY_URL: 'http://relay.test:18080',
      WECOM_RELAY_SECRET: 'unit-relay-secret',
    });
    const fetchMock = stubFetchOk();

    await sendWeComText('alice', 'hello');

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('http://relay.test:18080/cgi-bin/message/send?access_token=tok-123');
    expect(init.method).toBe('POST');
    const headers = init.headers as Record<string, string>;
    expect(headers['X-Relay-Secret']).toBe('unit-relay-secret');
    expect(headers['content-type']).toBe('application/json');
  });

  it('WECOM_RELAY_URL 有值、secret 无值 → 走中转但不带 X-Relay-Secret 头', async () => {
    const { sendWeComText } = await loadApiWithEnv({
      WECOM_RELAY_URL: 'http://relay.test:18080',
      WECOM_RELAY_SECRET: undefined,
    });
    const fetchMock = stubFetchOk();

    await sendWeComText('alice', 'hello');

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('http://relay.test:18080/cgi-bin/message/send?access_token=tok-123');
    const headers = init.headers as Record<string, string>;
    expect(headers['X-Relay-Secret']).toBeUndefined();
    expect(headers['content-type']).toBe('application/json');
  });

  it('WECOM_RELAY_URL 无值 → 直连 qyapi（回归守卫，与 callback.test.ts 同形），无中转头', async () => {
    const { sendWeComText } = await loadApiWithEnv({
      WECOM_RELAY_URL: undefined,
      WECOM_RELAY_SECRET: undefined,
    });
    const fetchMock = stubFetchOk();

    await sendWeComText('alice', 'hello');

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe(
      'https://qyapi.weixin.qq.com/cgi-bin/message/send?access_token=tok-123',
    );
    const headers = init.headers as Record<string, string>;
    expect(headers['X-Relay-Secret']).toBeUndefined();
  });

  it('WECOM_RELAY_URL 带尾斜杠 → 请求 URL 无双斜杠', async () => {
    const { sendWeComText } = await loadApiWithEnv({
      WECOM_RELAY_URL: 'http://relay.test:18080/',
      WECOM_RELAY_SECRET: undefined,
    });
    const fetchMock = stubFetchOk();

    await sendWeComText('alice', 'hello');

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('http://relay.test:18080/cgi-bin/message/send?access_token=tok-123');
    expect(url).not.toContain('//cgi-bin');
  });
});

describe('外发消息只有 text 一种类型', () => {
  it('不再导出 markdown 发送函数：微工作台（个人微信）看不到 markdown 消息', async () => {
    // 线上症状：用户在个人微信里收到「暂时不支持此消息类型，请在企微中查看」。
    // 企微文档明确写着「微工作台（原企业号）不支持展示 markdown 消息」。
    // 只要有人把 markdown 发送函数加回来，这条就会红。
    const api = await loadApiWithEnv();

    expect(api).not.toHaveProperty('sendWeComMarkdown');
    expect(typeof api.sendWeComText).toBe('function');
  });

  it('文本消息沿用同一套中转头：配置 relay 后 text 也带 X-Relay-Secret', async () => {
    const { sendWeComText } = await loadApiWithEnv({
      WECOM_RELAY_URL: 'http://relay.test:18080',
      WECOM_RELAY_SECRET: 'unit-relay-secret',
    });
    const fetchMock = stubFetchOk();

    await sendWeComText('alice', 'hello');

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('http://relay.test:18080/cgi-bin/message/send?access_token=tok-123');
    const headers = init.headers as Record<string, string>;
    expect(headers['X-Relay-Secret']).toBe('unit-relay-secret');
  });
});

describe('postMessage 重试（网络异常 / HTTP 5xx 重试一次；业务 errcode 不重试）', () => {
  /** 退避期间推进定时器：sendWeComText 的重试等待用真实 250ms 会让用例变慢。 */
  async function runWithFakeTimers(pending: Promise<void>): Promise<void> {
    vi.useFakeTimers();
    try {
      // pending 已发起（首个 fetch 已在微任务队列里），推进 250ms 触发重试。
      await vi.advanceTimersByTimeAsync(250);
      await pending;
    } finally {
      vi.useRealTimers();
    }
  }

  function okResponse(): Response {
    return new Response(JSON.stringify({ errcode: 0, errmsg: 'ok' }), {
      status: 200,
    });
  }

  it('HTTP 502 → 250ms 退避后重试一次即成功，不向上抛错', async () => {
    const { sendWeComText } = await loadApiWithEnv();
    const fetchMock = vi
      .fn()
      .mockResolvedValueOnce(new Response('bad gateway', { status: 502 }))
      .mockResolvedValueOnce(okResponse());
    vi.stubGlobal('fetch', fetchMock);

    await runWithFakeTimers(sendWeComText('alice', 'hello'));

    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('fetch reject（网络瞬断）→ 重试一次即成功', async () => {
    const { sendWeComText } = await loadApiWithEnv();
    const fetchMock = vi
      .fn()
      .mockRejectedValueOnce(new TypeError('fetch failed'))
      .mockResolvedValueOnce(okResponse());
    vi.stubGlobal('fetch', fetchMock);

    await runWithFakeTimers(sendWeComText('alice', 'hello'));

    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('两次都 5xx → 重试耗尽后抛 HTTP 错误（总共只请求两次）', async () => {
    const { sendWeComText } = await loadApiWithEnv();
    const fetchMock = vi
      .fn()
      .mockResolvedValue(new Response('boom', { status: 503 }));
    vi.stubGlobal('fetch', fetchMock);

    await runWithFakeTimers(
      expect(sendWeComText('alice', 'hello')).rejects.toThrow(
        'message/send HTTP 503',
      ),
    );

    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('业务 errcode≠0 → 不重试，直接抛错（单次请求）', async () => {
    const { sendWeComText } = await loadApiWithEnv();
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({ errcode: 40008, errmsg: 'invalid msgtype' }), {
        status: 200,
      }),
    );
    vi.stubGlobal('fetch', fetchMock);

    await expect(sendWeComText('alice', 'hi')).rejects.toThrow('40008');
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('HTTP 4xx（非 5xx）→ 不重试，直接抛错', async () => {
    const { sendWeComText } = await loadApiWithEnv();
    const fetchMock = vi
      .fn()
      .mockResolvedValue(new Response('forbidden', { status: 403 }));
    vi.stubGlobal('fetch', fetchMock);

    await expect(sendWeComText('alice', 'hi')).rejects.toThrow(
      'message/send HTTP 403',
    );
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe('sendWeComButtonCard — 模板卡片（button_interaction）', () => {
  it('按企微协议组装：按钮最多 6 个，EventKey 原样下发', async () => {
    const { sendWeComButtonCard } = await loadApiWithEnv();
    const fetchMock = stubFetchOk();

    await sendWeComButtonCard('alice', {
      title: '服务端模型',
      desc: '当前：智谱 glm-4.7-flash',
      quoteText: '点按钮切换',
      buttons: Array.from({ length: 8 }, (_, i) => ({
        text: `b${i}`,
        key: `chain:set:primary:p${i}`,
      })),
    });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const payload = JSON.parse(
      String((fetchMock.mock.calls[0]?.[1] as RequestInit).body),
    ) as Record<string, any>;
    expect(payload.msgtype).toBe('template_card');
    expect(payload.touser).toBe('alice');
    expect(payload.template_card.card_type).toBe('button_interaction');
    expect(payload.template_card.source.desc).toBe('Pulse 运维');
    expect(payload.template_card.main_title).toEqual({
      title: '服务端模型',
      desc: '当前：智谱 glm-4.7-flash',
    });
    expect(payload.template_card.quote_area).toEqual({
      type: 1,
      quote_text: '点按钮切换',
    });
    expect(payload.template_card.button_list).toHaveLength(6);
    expect(payload.template_card.button_list[0]).toEqual({
      style: 1,
      text: 'b0',
      key: 'chain:set:primary:p0',
    });
  });

  it('没有 desc/quote 时不发空字段；style 可覆盖', async () => {
    const { sendWeComButtonCard } = await loadApiWithEnv();
    const fetchMock = stubFetchOk();

    await sendWeComButtonCard('alice', {
      title: '换主模型',
      sourceDesc: '自定义来源',
      buttons: [{ text: '智谱', key: 'chain:set:primary:zhipu-flash', style: 2 }],
    });

    const payload = JSON.parse(
      String((fetchMock.mock.calls[0]?.[1] as RequestInit).body),
    ) as Record<string, any>;
    expect(payload.template_card.source.desc).toBe('自定义来源');
    expect(payload.template_card.main_title).toEqual({ title: '换主模型' });
    expect(payload.template_card.quote_area).toBeUndefined();
    expect(payload.template_card.button_list[0].style).toBe(2);
  });
});

describe('getWeComAccessTokenForSecret — 通讯录同步 Secret', () => {
  it('用传入的 secret 取 token，并写到独立缓存键', async () => {
    dbState.selectRows = [];
    dbState.insertValues = [];
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          errcode: 0,
          access_token: 'contacts-token',
          expires_in: 7200,
        }),
        { status: 200 },
      ),
    );
    vi.stubGlobal('fetch', fetchMock);

    const api = await loadApiWithEnv();
    await expect(
      api.getWeComAccessTokenForSecret('contacts-secret', 'wecom_contacts_access_token'),
    ).resolves.toBe('contacts-token');

    expect(String(fetchMock.mock.calls[0]?.[0])).toContain(
      'corpsecret=contacts-secret',
    );
    expect(dbState.insertValues[0]).toMatchObject({
      key: 'wecom_contacts_access_token',
      value: { token: 'contacts-token' },
    });
  });
});
