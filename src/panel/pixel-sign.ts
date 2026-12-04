import { createHmac, timingSafeEqual } from 'node:crypto';
import { env } from '../config.js';

/**
 * 配图签名：`/api/panel?view=og-pixel&repo=…&s=…` 必须带这一串。
 *
 * 端点本身不校验面板 token（img 标签带不上 cookie，而且 CDN 要能缓存），
 * 于是它等于一个「输入任意 owner/repo，服务端就替你去 GitHub 拉一次图」的
 * 公开代理。被扫一遍就是替别人刷我们的出网额度，还能枚举任意账号头像。
 *
 * 签名绑 fullName、不含时间：同一仓库的 URL 永远一样，CDN 才能吃满 7 天缓存；
 * 泄露了也只能换同一张图，换不出新东西。换个说法——这不是「防盗链」，
 * 是「只允许我们自己的页面生成 URL」。
 */

const SIGN_PREFIX = 'pixel:v1:';

/** 96 bit，够用且 URL 短：卡片图会被渲染上千次，多一个字符都嫌长。 */
const SIGN_LENGTH = 16;

export function signPixelRepo(fullName: string): string {
  return createHmac('sha256', `${SIGN_PREFIX}${env.TOKEN_ENCRYPT_KEY}`)
    .update(fullName.toLowerCase(), 'utf8')
    .digest('base64url')
    .slice(0, SIGN_LENGTH);
}

export function verifyPixelRepo(fullName: string, signature: string): boolean {
  if (signature === '') return false;
  const expected = Buffer.from(signPixelRepo(fullName));
  const actual = Buffer.from(signature);
  return expected.length === actual.length && timingSafeEqual(expected, actual);
}
