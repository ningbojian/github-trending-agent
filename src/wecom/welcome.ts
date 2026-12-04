import {
  buildDigestFromSnapshot,
  buildDigestWithEntries,
  markDigestSent,
  saveRecentResults,
} from '../agent/digest.js';
import { getDailySnapshot } from '../agent/digest-snapshot.js';
import { recordPush } from '../agent/push-history.js';
import { sendWeComText, sendWeComTextCard } from './api.js';
import { buildPanelUrl } from './panel-link.js';
import type { InboundMessage } from './router.js';

/**
 * 新用户礼包：欢迎语 + 面板入口卡 + 首日简报（Task 6）。
 *
 * 触发点有两处，行为一致：
 * - 用户从企业微信进入应用（event/enter_agent，含刚加入后的首次进入）；
 * - 用户直接发首条文本消息（router 的 ensureSubscriber 判定为新用户）。
 *
 * 产品决策（2026-12 调整）：欢迎语不再罗列命令。新用户第一屏最该做的是
 * 「点进去看」，不是读一张指令表——指令表放在「帮助」里，谁需要谁会问。
 * 所以改成两行身份说明 + 一张可点的面板卡，紧接着发今日简报。
 *
 * 顺序不可交换：简报写 search_caches 必须发生在随后原消息的回复写缓存之前，
 * 这样「收藏 N」始终指向用户最后看到的那条消息（搜索回复覆盖简报缓存）。
 *
 * 全链路 fail-open：任一步失败只记日志，绝不让「送礼包」把聊天主链路带崩。
 */

/** 欢迎语：我是谁 + 已开通 + 一个动作（去面板）。不列命令。 */
export const WELCOME_MESSAGE = [
  '你好，我是 Pulse，每日 09:00 的 GitHub 热榜简报已为你开通。',
  '想搜项目直接说需求；想自己逛，点下面的卡片。',
].join('\n');

/** 面板入口卡：一张能点的卡，比「文本 + 长链接」省事得多。 */
const PANEL_CARD = {
  title: 'Pulse · 今天看什么',
  description:
    '<div class="gray">每日 09:00 热榜简报</div><div class="normal">今日热榜 · 今日观察 · 机会 · 收藏</div>',
  btntxt: '打开面板',
};

/**
 * 发送欢迎语与首日简报。
 * - 简报发送成功才写 search_caches（「收藏 N」绝不指向用户没收到的列表）；
 * - 发送成功即置 last_digest_at，当天定时推送不再重复；
 * - 构建/发送失败都不标记，留给后续定时推送补发。
 */
export async function sendWelcomeFlow(msg: InboundMessage): Promise<void> {
  const userId = msg.fromUserName;

  try {
    await sendWeComText(userId, WELCOME_MESSAGE);
  } catch (err) {
    // 欢迎语失败不阻塞简报：用户拿到价值比看到自我介绍更重要。
    console.warn('welcome send failed:', err);
  }

  // 面板卡单独兜底：卡片发不出去时，至少退回一条带链接的文本——
  // 微信里的裸 URL 仍然可点，只是不如按钮好看。
  try {
    const url = await buildPanelUrl(userId);
    if (url !== null) {
      try {
        await sendWeComTextCard(userId, { ...PANEL_CARD, url });
      } catch (err) {
        console.warn('welcome card failed, fallback to link:', err);
        await sendWeComText(userId, `面板入口：${url}`);
      }
    }
  } catch (err) {
    console.warn('welcome card skipped:', err);
  }

  let digest: { content: string; entries: { fullName: string }[] };
  try {
    // 优先复用当日快照：同一份榜单当天只生成一次，礼包因此多一段概览、
    // 少一次模型调用。快照不可用才走实时构建（自带降级）。
    const snapshot = await getDailySnapshot();
    digest = snapshot
      ? await buildDigestFromSnapshot({ preferences: {} }, snapshot)
      : await buildDigestWithEntries({ preferences: {} });
  } catch (err) {
    console.error('first-day digest build failed:', err);
    return;
  }

  try {
    await sendWeComText(userId, digest.content);
  } catch (err) {
    console.error('first-day digest send failed:', err);
    return;
  }

  try {
    await saveRecentResults(userId, digest.entries);
  } catch (err) {
    // 缓存写失败不能翻转「已送达」：用户在微信里仍然收到了这份简报。
    console.error('first-day digest cache write failed:', err);
  }
  // 礼包也算「推过」：否则第二天的定时简报会把同一批仓库再发一遍。
  // 礼包本身不走任何过滤（新用户从零开始，给满最合适）。
  if (digest.entries.length > 0) {
    await recordPush(
      userId,
      digest.entries.map((entry) => entry.fullName),
    );
  }
  try {
    await markDigestSent(userId);
  } catch (err) {
    // 标记失败只意味着当天可能再收到一次定时简报，属可接受降级。
    console.error('first-day digest mark failed:', err);
  }
}
