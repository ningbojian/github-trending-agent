import { eq, sql } from 'drizzle-orm';
import { SETKEY_TTL_MS, verifySetKeyToken } from '../src/agent/setkey-token.js';
import {
  PRESETS,
  pingLlm,
  saveUserLlm,
  validateUserLlmInput,
  type LlmPreset,
} from '../src/agent/user-llm.js';
import { db } from '../src/db/client.js';
import { kvCache } from '../src/db/schema.js';
import { mobileDocument } from '../src/panel/mobile-shell.js';
import { readBodyFields } from '../src/http/body.js';
import {
  escapeHtml,
  sendHtml,
  type HtmlResponse,
} from '../src/http/html.js';

/**
 * 网页表单：填自己的 AI Key（GET 渲染 / POST 保存，凭证是 15 分钟一次性 token）。
 *
 * 安全纪律：
 * - Key 只在这个 POST 请求体里出现一次，落库前 AES-256-GCM 加密；
 * - 本文件不把请求体写进任何日志，错误页与回显一律不含 Key（重渲染时输入框清空）；
 * - 保存前用用户的 Key 试连一次，连不通就不落库；
 * - 同一 token 只能提交一次（jti 记进 kv_cache，TTL 与 token 同期）。
 *
 * 视觉：表单与回执统一走 H5 像素外壳，不再维护第二套页面。
 */

export interface SetKeyRequest {
  method?: string;
  query?: Record<string, string | string[] | undefined>;
  body?: unknown;
  headers?: Record<string, string | string[] | undefined>;
}

function firstParam(
  query: SetKeyRequest['query'],
  name: string,
): string | undefined {
  const value = query?.[name];
  const single = Array.isArray(value) ? value[0] : value;
  return single == null || single === '' ? undefined : single;
}

/** 一次性标记的 kv key（与 repo-zh: / digest-snapshot: 等共享同一张表）。 */
function usedKey(jti: string): string {
  return `setkey-used:${jti}`;
}

/** 该 token 是否已被消费过。查询失败按「未用过」处理（签名仍是主要防线）。 */
async function isUsed(jti: string): Promise<boolean> {
  try {
    const rows = await db()
      .select()
      .from(kvCache)
      .where(eq(kvCache.key, usedKey(jti)));
    return rows.length > 0;
  } catch (err) {
    console.error('set-key used-check failed:', err);
    return false;
  }
}

/** 记下已消费的 jti（TTL 与 token 同期，过期自动可忽略）。 */
async function markUsed(jti: string): Promise<void> {
  try {
    await db()
      .insert(kvCache)
      .values({
        key: usedKey(jti),
        value: { usedAt: new Date().toISOString() },
        expiresAt: new Date(Date.now() + SETKEY_TTL_MS),
      })
      .onConflictDoUpdate({
        target: kvCache.key,
        set: { value: sql`excluded.value`, expiresAt: sql`excluded.expires_at` },
      });
  } catch (err) {
    // 标记失败最多让同一链接能再提交一次；不值得让用户重填。
    console.error('set-key mark-used failed:', err);
  }
}

/** 按 ?p= 预设预填接口地址与模型名（也用于回显用户刚提交的两个值）。 */
function prefill(
  query: SetKeyRequest['query'],
  submitted?: { baseUrl?: string; model?: string },
): { baseUrl: string; model: string } {
  if (submitted) {
    return { baseUrl: submitted.baseUrl ?? '', model: submitted.model ?? '' };
  }
  const preset = PRESETS.find((p) => p.key === firstParam(query, 'p'));
  return preset
    ? { baseUrl: preset.baseUrl, model: preset.model }
    : { baseUrl: '', model: '' };
}

/**
 * H5 版表单：和面板同一套像素外壳，错误时也能就地重填（不把用户踢回老页面）。
 * 预设跳回面板内页，保持「一直在面板里」的连续性。
 */
function mobileFormPage(options: {
  token: string;
  backToken: string;
  baseUrl: string;
  model: string;
  error?: string;
}): string {
  const action = `/api/set-key?t=${encodeURIComponent(options.token)}&m=1&b=${encodeURIComponent(options.backToken)}`;
  const panelPreset = (key: string): string =>
    options.backToken === ''
      ? `/api/set-key?t=${encodeURIComponent(options.token)}&p=${encodeURIComponent(key)}`
      : `/api/panel?view=mobile-setkey&k=${encodeURIComponent(options.token)}&t=${encodeURIComponent(options.backToken)}&p=${encodeURIComponent(key)}`;
  const chips = PRESETS.map(
    (preset: LlmPreset) =>
      `<a class="chip" href="${escapeHtml(panelPreset(preset.key))}">${escapeHtml(preset.label)}</a>`,
  ).join('');
  const error = options.error
    ? `<div class="notice" style="box-shadow:none;margin:0 0 12px;"><b>没保存成功</b><div>${escapeHtml(options.error)}</div></div>`
    : '';
  return mobileDocument({
    title: '配置 AI Key',
    back: options.backToken === '' ? undefined : {
      href: `/api/panel?view=mobile&tab=account&t=${encodeURIComponent(options.backToken)}`,
      label: '← 返回我的',
    },
    body: `<div class="info">
      ${error}
      <div class="form-title">配置我的 AI Key</div>
      <div class="form-note">任意 OpenAI 兼容接口。Key 加密存储，不写入聊天和日志；保存前会试连一次。保存后默认每天最多 50 次互动，可在面板「我的 → AI 模型」里调整——上限只限花费，不防 Key 泄露。</div>
      <div class="chips">${chips}</div>
      <form method="post" action="${escapeHtml(action)}">
        <label>接口地址（Base URL）<input name="baseUrl" value="${escapeHtml(options.baseUrl)}" placeholder="https://api.deepseek.com/v1" inputmode="url" autocomplete="off"></label>
        <label>模型名<input name="model" value="${escapeHtml(options.model)}" placeholder="deepseek-flash" autocomplete="off"></label>
        <label>API Key<input name="apiKey" type="password" placeholder="sk-…" autocomplete="new-password"></label>
        <button type="submit" class="wide">保存并试连</button>
      </form>
    </div>`,
  });
}

export default async function handler(
  req: SetKeyRequest,
  res: HtmlResponse,
): Promise<void> {
  const method = req.method ?? 'GET';

  // b 是面板 token，只用来拼返回链接，不参与任何鉴权。
  const backToken = firstParam(req.query, 'b') ?? '';
  const backUrl = `/api/panel?view=mobile&tab=account&t=${encodeURIComponent(backToken)}`;
  const reply = (
    status: number,
    title: string,
    message: string,
    extra = '',
  ): void => {
    sendHtml(
      res,
      status,
      mobileDocument({
        title,
        back: backToken === '' ? undefined : { href: backUrl, label: '← 返回我的' },
        body: `<div class="notice"><h1>${escapeHtml(title)}</h1><div>${escapeHtml(message)}</div>${extra}</div>`,
      }),
    );
  };

  if (method !== 'GET' && method !== 'POST') {
    reply(405, '请求方式不支持', '本端点支持 GET / POST。');
    return;
  }

  const token = firstParam(req.query, 't');
  if (!token) {
    reply(400, '链接无效', '缺少设置参数，请回微信重新发「设置模型」。');
    return;
  }
  const claim = verifySetKeyToken(token);
  if (!claim) {
    reply(400, '链接无效或已过期', '请回微信重新发「设置模型」获取新链接。');
    return;
  }
  if (await isUsed(claim.jti)) {
    reply(400, '链接已使用', '这个链接已经用过了，请回微信重新发「设置模型」。');
    return;
  }

  const formWith = (options: {
    baseUrl?: string;
    model?: string;
    error?: string;
  }): string => {
    const values = prefill(req.query, options.baseUrl === undefined ? undefined : options);
    return mobileFormPage({
      token,
      backToken,
      baseUrl: values.baseUrl,
      model: values.model,
      error: options.error,
    });
  };

  if (method === 'GET') {
    sendHtml(res, 200, formWith({}));
    return;
  }

  const fields = readBodyFields(req.body);
  const validated = validateUserLlmInput({
    baseUrl: fields.baseUrl,
    model: fields.model,
    apiKey: fields.apiKey,
  });
  if (!validated.ok) {
    sendHtml(
      res,
      400,
      formWith({ baseUrl: fields.baseUrl, model: fields.model, error: validated.error }),
    );
    return;
  }

  const ping = await pingLlm(validated.config);
  if (!ping.ok) {
    sendHtml(
      res,
      400,
      formWith({
        baseUrl: validated.config.baseUrl,
        model: validated.config.model,
        error: `试连失败，配置未保存。${ping.error}`,
      }),
    );
    return;
  }

  try {
    await saveUserLlm(claim.userid, validated.config);
  } catch (err) {
    // 只记原因：err 里可能带 SQL 参数（含密文），不打印对象本身。
    console.error(
      'set-key save failed:',
      err instanceof Error ? err.message : 'unknown error',
    );
    reply(400, '保存失败', '保存时出了点问题，请稍后重试或回微信重新发「设置模型」。');
    return;
  }
  await markUsed(claim.jti);

  reply(
    200,
    '已保存',
    '回到微信继续提问即可 —— 之后的互动使用你自己的 Key。',
  );
}
