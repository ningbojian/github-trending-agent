import {
  approvalMessage,
  beginApproval,
  cancelApproval,
  markApprovalSent,
} from './approval.js';
import {
  addPanelBinding,
  describeDevice,
  hashPanelSecret,
  isNavigationRequest,
  isPanelDevice,
  PANEL_DEVICE_TTL_MS,
  PANEL_PENDING_COOKIE_MAX_AGE,
  panelSessionCookie,
  panelTokenHash,
  readPanelBinding,
  rememberPanelDevice,
} from './session.js';

/**
 * 一次面板请求的「设备准入」判定。
 *
 * 三种放行路径，按信任层级从高到低：
 * 1. 这个 token 已经绑过这台设备 → 直接放行；
 * 2. 这台设备被本人确认过（90 天）→ 把新 token 绑上，直接放行；
 * 3. 新设备 → 发起本人确认（企微消息），等待页轮询。
 *
 * 非浏览器导航（链接预览、安全扫描器）不发起确认，直接回推广页；
 * 已拒绝/已过期同样回推广页——访客看不到任何个人数据。
 */

export type PanelAccess =
  | { kind: 'allow'; setCookie: string }
  | { kind: 'waiting'; setCookie: string; code: string; platform: string }
  | { kind: 'promo' }
  | { kind: 'throttled' }
  | { kind: 'full' }
  | { kind: 'unavailable' };

export async function checkPanelAccess(params: {
  token: string;
  userid: string;
  expiresAt: number;
  sid: string;
  headers: Record<string, string | string[] | undefined> | undefined;
  now?: number;
}): Promise<PanelAccess> {
  const now = params.now ?? Date.now();
  const sidHash = hashPanelSecret(params.sid);
  const tokenHash = panelTokenHash(params.token);
  const deviceMaxAge = Math.floor(PANEL_DEVICE_TTL_MS / 1000);

  try {
    const binding = await readPanelBinding(params.token, now);
    if (binding !== null && binding.sidHashes.includes(sidHash)) {
      return {
        kind: 'allow',
        setCookie: panelSessionCookie(params.sid, deviceMaxAge),
      };
    }

    // 已确认过的设备：新 token 直接绑，不再打扰本人。
    if (await isPanelDevice(params.userid, sidHash, now)) {
      const added = await addPanelBinding(params.token, sidHash, params.expiresAt);
      return added
        ? { kind: 'allow', setCookie: panelSessionCookie(params.sid, deviceMaxAge) }
        : { kind: 'full' };
    }

    // 抓取器/扫描器不触发确认，也不渲染任何东西。
    if (!isNavigationRequest(params.headers)) return { kind: 'promo' };

    const platform = describeDevice(params.headers);
    const approval = await beginApproval({
      userid: params.userid,
      tokenHash,
      sidHash,
      platform,
      now,
    });

    if (approval.kind === 'denied') return { kind: 'promo' };
    if (approval.kind === 'throttled') return { kind: 'throttled' };

    if (approval.kind === 'approved') {
      const added = await addPanelBinding(params.token, sidHash, params.expiresAt);
      if (!added) return { kind: 'full' };
      await rememberPanelDevice(params.userid, sidHash, now);
      return {
        kind: 'allow',
        setCookie: panelSessionCookie(params.sid, deviceMaxAge),
      };
    }

    if (approval.kind === 'new') {
      try {
        const { sendWeComText } = await import('../shared/wecom-api.js');
        await sendWeComText(params.userid, approvalMessage(approval.code, platform));
        await markApprovalSent(params.userid, now);
      } catch (err) {
        console.warn(
          '[panel-access] approval message failed:',
          err instanceof Error ? err.message : err,
        );
        await cancelApproval(tokenHash, sidHash);
        return { kind: 'unavailable' };
      }
    }

    return {
      kind: 'waiting',
      setCookie: panelSessionCookie(params.sid, PANEL_PENDING_COOKIE_MAX_AGE),
      code: approval.code,
      platform,
    };
  } catch (err) {
    console.warn(
      '[panel-access] check failed:',
      err instanceof Error ? err.message : err,
    );
    return { kind: 'unavailable' };
  }
}
