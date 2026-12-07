import { resolveApproval } from '../panel/approval.js';
import { sendWeComText } from './api.js';
import { parseApprovalCommand } from './route-decision.js';

/**
 * 面板新设备确认的微信命令：「允许 1234」/「拒绝 1234」。
 *
 * 权限来自企微回调本身：fromUserName 是签名校验后的发送者，确认消息也只
 * 发给 token 的主人，所以转发链接的人无法替本人批准。
 * 解析失败（例如「允许我看看」）在路由阶段就不会进来；这里再兜一次。
 */
export async function handleApprovalCommand(msg: {
  fromUserName: string;
  content: string;
}): Promise<void> {
  const parsed = parseApprovalCommand(msg.content);
  if (parsed === null) return;

  try {
    const result = await resolveApproval(msg.fromUserName, parsed.decision, parsed.code);
    await sendWeComText(msg.fromUserName, result.text);
  } catch (err) {
    console.error('handleApprovalCommand failed:', err);
    try {
      await sendWeComText(msg.fromUserName, '确认失败，请稍后再试。');
    } catch {
      // 发送失败也只能作罢——回调不能因为一次回复失败而重试整条消息。
    }
  }
}
