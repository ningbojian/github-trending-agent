import { describe, expect, it, vi } from 'vitest';

vi.mock('../src/config', () => ({
  env: { TOKEN_ENCRYPT_KEY: 'test-key-for-click-tokens' },
}));
vi.mock('../src/db/client', () => ({ db: () => ({}) }));

import {
  buildClickLink,
  hashUseridStrong,
  isRealUserClick,
  normalizeRepo,
  signClickToken,
  verifyClickToken,
} from '../src/panel/click.js';

const NOW = new Date('2026-12-02T00:00:00.000Z');

describe('normalizeRepo — 仓库名归一化', () => {
  it('去空白、转小写、保留合法字符', () => {
    expect(normalizeRepo('  Antropics/Skills  ')).toBe('antropics/skills');
    expect(normalizeRepo('owner/repo.name_1')).toBe('owner/repo.name_1');
  });

  it('拒绝畸形输入（防开放重定向）', () => {
    for (const bad of [
      '',
      'owner',
      'owner/repo/extra',
      'https://evil.com/x',
      'owner/repo?x=1',
      'owner /repo',
      '../etc/passwd',
    ]) {
      expect(normalizeRepo(bad)).toBeNull();
    }
  });
});

describe('click token — 签名与防篡改', () => {
  it('签发的 token 能验回 userid + repo', () => {
    const token = signClickToken('alice', 'Owner/Repo', NOW);
    expect(verifyClickToken(token, NOW)).toEqual({
      userid: 'alice',
      repo: 'owner/repo',
    });
  });

  it('repo 被篡改的 token 验不过（不是改 URL 就能乱记）', () => {
    const token = signClickToken('alice', 'owner/repo', NOW);
    const [encoded, signature] = token.split('.') as [string, string];
    const forged = Buffer.from(
      JSON.stringify({ u: 'alice', r: 'evil/malware', e: NOW.getTime() + 999999 }),
    ).toString('base64url');
    expect(verifyClickToken(`${forged}.${signature}`, NOW)).toBeNull();
    expect(encoded).toBeTruthy();
  });

  it('过期 token 验不过', () => {
    const token = signClickToken('alice', 'owner/repo', NOW);
    expect(verifyClickToken(token, new Date(NOW.getTime() + 8 * 24 * 3600_000))).toBeNull();
  });

  it('垃圾 token 验不过', () => {
    for (const bad of ['', 'x', 'a.b', '!!!.???']) {
      expect(verifyClickToken(bad, NOW)).toBeNull();
    }
  });
});

describe('buildClickLink — 短链形状', () => {
  it('生成带 view=go / t / to 的面板链接', () => {
    const link = buildClickLink('https://agent.example.com', 'alice', 'Owner/Repo', NOW);
    expect(link).toContain('https://agent.example.com/api/panel?view=go&t=');
    expect(link).toContain('&to=owner%2Frepo');
    const parsed = new URL(link);
    const token = parsed.searchParams.get('t') as string;
    expect(verifyClickToken(token, NOW)?.repo).toBe('owner/repo');
  });

  it('A/B：mode=js 追加 &mode=js，默认不带', () => {
    const plain = buildClickLink('https://agent.example.com', 'alice', 'Owner/Repo', NOW);
    const js = buildClickLink('https://agent.example.com', 'alice', 'Owner/Repo', NOW, {
      mode: 'js',
    });
    expect(plain).not.toContain('mode=js');
    expect(js).toContain('&mode=js');
    const token = new URL(js).searchParams.get('t') as string;
    expect(verifyClickToken(token, NOW)?.repo).toBe('owner/repo');
  });
});

describe('hashUseridStrong — 隐私哈希', () => {
  it('确定性、64 hex（HMAC-SHA256）、不可逆', () => {
    const h = hashUseridStrong('alice');
    expect(h).toMatch(/^[0-9a-f]{64}$/);
    expect(hashUseridStrong('alice')).toBe(h);
    expect(hashUseridStrong('bob')).not.toBe(h);
    expect(h).not.toContain('alice');
  });
});

describe('isRealUserClick — 假点击过滤', () => {
  it('微信/企微 UA 算真人', () => {
    expect(isRealUserClick('Mozilla/5.0 MicroMessenger/8.0')).toBe(true);
    expect(isRealUserClick('Mozilla/5.0 wxwork/4.0')).toBe(true);
  });

  it('爬虫/预览/安全扫描 UA 过滤掉', () => {
    expect(isRealUserClick('')).toBe(false);
    expect(isRealUserClick('python-requests/2.31')).toBe(false);
    expect(isRealUserClick('Mozilla/5.0 (Windows NT 10.0) Chrome/120')).toBe(false);
  });
});
