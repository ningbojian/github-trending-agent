import { describe, expect, it, vi } from 'vitest';

vi.mock('../src/config', () => ({
  env: { TOKEN_ENCRYPT_KEY: 'test-key' },
}));

import { signPixelRepo, verifyPixelRepo } from '../src/panel/pixel-sign.js';

describe('配图签名', () => {
  it('同一仓库签名稳定（CDN 才能缓存），不同仓库不同', () => {
    expect(signPixelRepo('vercel/next.js')).toBe(signPixelRepo('vercel/next.js'));
    expect(signPixelRepo('vercel/next.js')).not.toBe(signPixelRepo('facebook/react'));
  });

  it('大小写不敏感：同一个仓库不该出现两张 URL', () => {
    expect(signPixelRepo('Vercel/Next.js')).toBe(signPixelRepo('vercel/next.js'));
  });

  it('签名短：96 bit，URL 不会被撑长', () => {
    expect(signPixelRepo('o/r')).toHaveLength(16);
  });

  it('验签通过；改仓库名或改签名都过不去', () => {
    const sig = signPixelRepo('o/r');
    expect(verifyPixelRepo('o/r', sig)).toBe(true);
    expect(verifyPixelRepo('evil/repo', sig)).toBe(false);
    expect(verifyPixelRepo('o/r', `${sig.slice(0, -1)}x`)).toBe(false);
    expect(verifyPixelRepo('o/r', '')).toBe(false);
  });

  it('换密钥就验不过（部署轮换密钥后旧图失效，符合预期）', async () => {
    const sig = signPixelRepo('o/r');
    vi.resetModules();
    vi.doMock('../src/config', () => ({ env: { TOKEN_ENCRYPT_KEY: 'another-key' } }));
    const rotated = await import('../src/panel/pixel-sign.js');
    expect(rotated.verifyPixelRepo('o/r', sig)).toBe(false);
    vi.doUnmock('../src/config');
  });
});
