import { eq } from 'drizzle-orm';
import { env } from '../config.js';
import { db } from '../db/client.js';
import { kvCache } from '../db/schema.js';
import type { NewsArticle } from './wecom-types.js';

/**
 * 企业微信 access_token 获取与消息推送。
 * - access_token 有效期 7200s；kv_cache 持久化 + 进程内内存缓存
 * - 距过期 < 5 分钟即提前刷新，避免临期请求失败
 */

const TOKEN_CACHE_KEY = 'wecom_access_token';
const TOKEN_TTL_SECONDS = 7200;
/** 距过期不足该阈值时视为需刷新。 */
const REFRESH_MARGIN_MS = 5 * 60 * 1000;

interface MemoryCache {
  token: string;
  /** epoch ms */
  expiresAt: number;
}

/** 按缓存键区分：应用 Secret 与通讯录同步 Secret 各有独立 token。 */
const memoryCaches = new Map<string, MemoryCache>();
/** 进行中的取 token 操作：并发冷启动共享同一次 gettoken，避免打爆企微应用级配额。 */
const inflightTokens = new Map<string, Promise<MemoryCache>>();

/** 测试隔离用：清空进程内 token 缓存与 in-flight 备忘。 */
export function resetAccessTokenCache(): void {
  memoryCaches.clear();
  inflightTokens.clear();
}

interface TokenResponse {
  errcode?: number;
  errmsg?: string;
  access_token?: string;
  expires_in?: number;
}

async function fetchAccessTokenFromWeCom(secret: string): Promise<MemoryCache> {
  const url =
    'https://qyapi.weixin.qq.com/cgi-bin/gettoken' +
    `?corpid=${encodeURIComponent(env.WECOM_CORP_ID)}` +
    `&corpsecret=${encodeURIComponent(secret)}`;
  const res = await fetch(url);
  if (!res.ok) {
    throw new Error(`gettoken HTTP ${res.status}`);
  }
  const body = (await res.json()) as TokenResponse;
  if (body.errcode !== 0 || !body.access_token) {
    throw new Error(`gettoken failed: errcode=${body.errcode} ${body.errmsg ?? ''}`);
  }
  const ttlMs = (body.expires_in ?? TOKEN_TTL_SECONDS) * 1000;
  return { token: body.access_token, expiresAt: Date.now() + ttlMs };
}

function isFresh(entry: MemoryCache): boolean {
  return entry.expiresAt - Date.now() > REFRESH_MARGIN_MS;
}

/**
 * 获取 access_token：内存缓存 → kv_cache → 企微接口（并回写 kv_cache）。
 * 距过期 < 5 分钟即刷新。
 * 并发冷启动经 inflight 备忘去重：kv 读 + gettoken + 回写全链路只执行一次，
 * 失败后清空备忘以便下次调用重试。
 */
export async function getWeComAccessToken(): Promise<string> {
  return getWeComAccessTokenForSecret(env.WECOM_SECRET, TOKEN_CACHE_KEY);
}

/**
 * 用指定 Secret 取 token。通讯录同步 Secret 与应用 Secret 是两套权限，
 * `corp/get_join_qrcode` 必须用前者（官方文档：须拥有通讯录管理权限，
 * 使用通讯录同步的 Secret），因此需要独立缓存键，不能复用应用 token。
 */
export async function getWeComAccessTokenForSecret(
  secret: string,
  cacheKey: string,
): Promise<string> {
  const cached = memoryCaches.get(cacheKey);
  if (cached && isFresh(cached)) {
    return cached.token;
  }

  let pending = inflightTokens.get(cacheKey);
  if (!pending) {
    pending = resolveAccessToken(secret, cacheKey).finally(() => {
      inflightTokens.delete(cacheKey);
    });
    inflightTokens.set(cacheKey, pending);
  }

  return (await pending).token;
}

async function resolveAccessToken(
  secret: string,
  cacheKey: string,
): Promise<MemoryCache> {
  const rows = await db()
    .select()
    .from(kvCache)
    .where(eq(kvCache.key, cacheKey));
  const row = rows[0];
  if (row) {
    const value = row.value as { token?: unknown };
    if (typeof value.token === 'string') {
      const entry: MemoryCache = {
        token: value.token,
        expiresAt: new Date(row.expiresAt).getTime(),
      };
      if (isFresh(entry)) {
        memoryCaches.set(cacheKey, entry);
        return entry;
      }
    }
  }

  const fresh = await fetchAccessTokenFromWeCom(secret);
  memoryCaches.set(cacheKey, fresh);
  await db()
    .insert(kvCache)
    .values({
      key: cacheKey,
      value: { token: fresh.token },
      expiresAt: new Date(fresh.expiresAt),
    })
    .onConflictDoUpdate({
      target: kvCache.key,
      set: { value: { token: fresh.token }, expiresAt: new Date(fresh.expiresAt) },
    });
  return fresh;
}

interface SendResponse {
  errcode?: number;
  errmsg?: string;
}

/** 网络瞬断 / HTTP 5xx 的重试退避（仅重试一次，业务 errcode 不重试）。 */
const RETRY_BACKOFF_MS = 250;

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * message/send 统一出站：token 获取、出站中转头、errcode 校验、瞬断重试都集中在此。
 * - 网络异常（fetch reject）/ HTTP 5xx：250ms 退避后重试一次；仍失败则抛错。
 * - HTTP 4xx / 业务 errcode≠0：不重试，直接抛错（重试只会复现同样结果）。
 *
 * 导出是为了让「格式探针」走同一条发送路径——探针若自己写一份 fetch，
 * 测出来的行为（中转、重试、errcode 处理）就和生产不一致，那测了也没意义。
 */
export async function postMessage(
  userId: string,
  payload: Record<string, unknown>,
): Promise<void> {
  const token = await getWeComAccessToken();
  // 可选出站中转：配置了 WECOM_RELAY_URL 时 message/send 走固定 IP 中转（规避企微白名单），
  // 尾斜杠剥除防双斜杠路径；gettoken 不查白名单，仍直连。
  const relayUrl = env.WECOM_RELAY_URL?.replace(/\/+$/, '');
  const headers: Record<string, string> = { 'content-type': 'application/json' };
  if (env.WECOM_RELAY_SECRET) {
    headers['X-Relay-Secret'] = env.WECOM_RELAY_SECRET;
  }
  const url = `${relayUrl ?? 'https://qyapi.weixin.qq.com'}/cgi-bin/message/send?access_token=${encodeURIComponent(token)}`;

  for (let attempt = 0; ; attempt += 1) {
    let res: Response;
    try {
      res = await fetch(url, {
        method: 'POST',
        headers,
        body: JSON.stringify(payload),
      });
    } catch (err) {
      // 网络异常 / fetch reject：重试一次（主动发送单次瞬断是线上静默主因）。
      if (attempt === 0) {
        await sleep(RETRY_BACKOFF_MS);
        continue;
      }
      throw err;
    }
    if (!res.ok) {
      // 5xx 视为服务端瞬断可重试；4xx（鉴权/参数错误）重试无意义。
      if (attempt === 0 && res.status >= 500) {
        await sleep(RETRY_BACKOFF_MS);
        continue;
      }
      throw new Error(`message/send HTTP ${res.status}`);
    }
    const body = (await res.json()) as SendResponse;
    if (body.errcode !== 0) {
      throw new Error(`message/send failed: errcode=${body.errcode} ${body.errmsg ?? ''}`);
    }
    return;
  }
}

/**
 * 以图文卡片（news）推送给指定成员。errcode 非 0 时抛错。
 *
 * 一条最多 8 篇、标题 ≤128 字节、第 1 篇会被放大——这些客户端约束由
 * `news.ts` 的纯函数负责收口，这里只做发送。图片必须是我们自己域名
 * （`/api/tile`）：企微直连第三方图床会随机丢弃，用户只看到灰头像。
 */
export async function sendWeComNews(
  userId: string,
  articles: NewsArticle[],
): Promise<void> {
  await postMessage(userId, {
    touser: userId,
    msgtype: 'news',
    agentid: Number(env.WECOM_AGENT_ID),
    news: { articles },
  });
}

/**
 * 以自建应用文本消息推送给指定成员。errcode 非 0 时抛错。
 *
 * 只提供文本：企微的 markdown 消息在「微工作台」（个人微信那一侧）不可见，
 * 用户只会看到「暂时不支持此消息类型，请在企微中查看」。要在微信里读简报，
 * 就必须发 text（内容上限 2048 字节，见各调用方的安全阈值）。
 */
export async function sendWeComText(userId: string, content: string): Promise<void> {
  await postMessage(userId, {
    touser: userId,
    msgtype: 'text',
    agentid: Number(env.WECOM_AGENT_ID),
    text: { content },
  });
}

/** 文本卡片：一张带按钮、可点开链接的卡。description 只认 div/br 这类极简 HTML。 */
export interface WeComTextCard {
  title: string;
  description: string;
  url: string;
  /** 按钮文案，企微限制 4 个汉字，默认「详情」。 */
  btntxt?: string;
}

/**
 * 以文本卡片（textcard）推送给指定成员。errcode 非 0 时抛错。
 *
 * 为什么需要它：纯文本里的 URL 会被客户端当成「一长串字母」而不是按钮，
 * 新用户第一屏最该做的事是「点开面板」，不是读一段说明再复制链接。
 * 卡片在个人微信侧的插件里能正常显示（和 news 一路），失败由调用方回退文本，
 * 不在这里兜——发送层只负责「发出去或抛错」。
 */
export async function sendWeComTextCard(
  userId: string,
  card: WeComTextCard,
): Promise<void> {
  await postMessage(userId, {
    touser: userId,
    msgtype: 'textcard',
    agentid: Number(env.WECOM_AGENT_ID),
    textcard: {
      title: card.title,
      description: card.description,
      url: card.url,
      btntxt: card.btntxt ?? '详情',
    },
  });
}

/** 模板卡片上的一个按钮：点击后企微把 key 作为 EventKey 回调给我们。 */
export interface WeComCardButton {
  /** 按钮文案（企微上限 10 个字）。 */
  text: string;
  /** 回调 EventKey，建议带命名空间前缀。 */
  key: string;
  /** 1 蓝 / 2 灰 / 3 红，默认蓝。 */
  style?: 1 | 2 | 3;
}

export interface WeComButtonCard {
  title: string;
  desc?: string;
  /** 引用区一行小字，例如当前状态。 */
  quoteText?: string;
  sourceDesc?: string;
  buttons: WeComCardButton[];
}

/**
 * 以模板卡片（template_card / button_interaction）推送。
 *
 * 为什么用它：管理员不该被要求记命令或回编号——按钮点一下就是一次
 * `template_card_event` 回调，EventKey 带动作，系统自己处理。
 * 按钮最多 6 个（企微上限），这里裁掉多余项，避免整条消息被拒。
 * 发送失败由调用方回退成普通文本，不在这里兜。
 */
export async function sendWeComButtonCard(
  userId: string,
  card: WeComButtonCard,
): Promise<void> {
  const templateCard: Record<string, unknown> = {
    card_type: 'button_interaction',
    source: { desc: card.sourceDesc ?? 'Pulse 运维' },
    main_title: card.desc
      ? { title: card.title, desc: card.desc }
      : { title: card.title },
    button_list: card.buttons.slice(0, 6).map((button) => ({
      style: button.style ?? 1,
      text: button.text,
      key: button.key,
    })),
  };
  if (card.quoteText) {
    templateCard.quote_area = { type: 1, quote_text: card.quoteText };
  }
  await postMessage(userId, {
    touser: userId,
    msgtype: 'template_card',
    agentid: Number(env.WECOM_AGENT_ID),
    template_card: templateCard,
  });
}
