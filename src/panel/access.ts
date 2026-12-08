import {
  addPanelBinding,
  hashPanelSecret,
  isNavigationRequest,
  isPanelDevice,
  PANEL_DEVICE_TTL_MS,
  panelSessionCookie,
  readPanelBinding,
} from './session.js';

/**
 * 一次面板请求的「设备准入」判定。
 *
 * 三种放行路径，按信任层级从高到低：
 * 1. 这个 token 已经绑过这台设备 → 直接放行；
 * 2. 这台设备被本人确认过（90 天）→ 把新 token 绑上，直接放行；
 * 3. 新设备 → 交给 /api/join 的验证码页（本模块只负责判定与跳转）。
 *
 * 这里刻意不发任何消息：验证码由验证页在用户点「获取验证码」或首次打开时
 * 发送（见 api/join.ts）。抓取器/扫描器不跳验证页，直接回推广页——
 * 访客看不到任何个人数据，也不会触发一条验证短信。
 */

export type PanelAccess =
  | { kind: 'allow'; setCookie: string }
  | { kind: 'waiting' }
  | { kind: 'promo' }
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

    // 抓取器/扫描器不进入验证流程，也不渲染任何东西。
    if (!isNavigationRequest(params.headers)) return { kind: 'promo' };

    return { kind: 'waiting' };
  } catch (err) {
    console.warn(
      '[panel-access] check failed:',
      err instanceof Error ? err.message : err,
    );
    return { kind: 'unavailable' };
  }
}
