import { resolveBaseUrl } from '../email/tokens.js';
import { productionBaseUrl } from '../http/base-url.js';
import { signPanelToken } from '../panel/token.js';
import { getPanelVersion } from '../panel/version.js';
import { sendWeComText } from './api.js';
import type { InboundMessage } from './router.js';

/**
 * 「我的面板」：发一条 7 天有效的签名链接。
 *
 * 面板不是每日入口；只在用户主动要、或跟踪变化摘要末尾按需给链接。
 * 链接里只有 userid 与版本号（HMAC 签名），不暴露任何凭证。
 */

export const PANEL_UNAVAILABLE_REPLY = '面板链接暂时不可用，请稍后再试。';

/**
 * 生成面板链接；没有公网域名（本地/测试）时返回 null。
 *
 * 抽出来是为了让欢迎语也能给入口——那边要的是同一个地址、同一套签名，
 * 而不是再拼一遍 URL（拼错了只会在线上才发现点不开）。
 */
export async function buildPanelUrl(userid: string): Promise<string | null> {
  try {
    // 优先正式生产域名；本地/测试没有公网域名时不发点不开的链接。
    const base = productionBaseUrl() ?? resolveBaseUrl();
    if (/localhost|127\.0\.0\.1/.test(base)) return null;
    const version = await getPanelVersion(userid);
    const token = signPanelToken(userid, version);
    return `${base}/api/panel?view=mobile&t=${encodeURIComponent(token)}`;
  } catch (err) {
    console.error('buildPanelUrl failed:', err);
    return null;
  }
}

export async function handleMyPanel(msg: InboundMessage): Promise<void> {
  try {
    const url = await buildPanelUrl(msg.fromUserName);
    if (url === null) {
      await sendWeComText(msg.fromUserName, PANEL_UNAVAILABLE_REPLY);
      return;
    }
    await sendWeComText(
      msg.fromUserName,
      [
        '🔗 你的控制面板（7 天有效）：',
        url,
        '可以管理跟踪、看往期简报、收藏与订阅设置；随时发「我的面板」可重新获取。',
      ].join('\n'),
    );
  } catch (err) {
    console.error('handleMyPanel failed:', err);
    await sendWeComText(msg.fromUserName, PANEL_UNAVAILABLE_REPLY);
  }
}
