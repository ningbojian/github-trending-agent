import { describe, expect, it, vi } from 'vitest';

const hoisted = vi.hoisted(() => ({
  rows: [] as Array<{ repo: string; ua: string; createdAt: Date }>,
  executeCalls: [] as string[],
}));

vi.mock('../src/config', () => ({ env: { TOKEN_ENCRYPT_KEY: 'test-key-for-click-tokens' } }));
vi.mock('../src/db/client', () => ({
  db: () => ({
    select: () => ({
      from: () => ({
        where: (_cond: unknown) => ({
          orderBy: async () => hoisted.rows,
        }),
      }),
    }),
    execute: async (_sql: unknown) => {
      hoisted.executeCalls.push('insert');
    },
  }),
}));

import {
  CLICK_SESSION_GAP_MS,
  loadUserClicks,
  recordClick,
} from '../src/panel/click.js';
import { sessionBoost } from '../src/agent/attention.js';

const WX = 'Mozilla/5.0 MicroMessenger/8.0';
const BOT = 'python-requests/2.31';
const t0 = new Date('2026-12-01T00:00:00.000Z');
const at = (min: number) => new Date(t0.getTime() + min * 60_000);

function reset() {
  hoisted.rows = [];
  hoisted.executeCalls = [];
}

describe('loadUserClicks — 画像层会话折叠', () => {
  it('2 秒三连点折叠成 1 个会话', async () => {
    reset();
    hoisted.rows = [
      { repo: 'o/r', ua: WX, createdAt: at(0) },
      { repo: 'o/r', ua: WX, createdAt: at(0.03) },
      { repo: 'o/r', ua: WX, createdAt: at(0.06) },
    ];
    const sessions = await loadUserClicks('u1');
    expect(sessions).toHaveLength(1);
    expect(sessions[0]).toMatchObject({ repo: 'o/r', sessions: 1 });
    expect(sessions[0]!.createdAt.getTime()).toBe(at(0.06).getTime());
  });

  it('隔天回访算新会话，保留持续兴趣', async () => {
    reset();
    const nextDay = at(24 * 60);
    hoisted.rows = [
      { repo: 'o/r', ua: WX, createdAt: at(0) },
      { repo: 'o/r', ua: WX, createdAt: nextDay },
    ];
    const sessions = await loadUserClicks('u1');
    expect(sessions).toHaveLength(1);
    expect(sessions[0]!.sessions).toBe(2);
    expect(sessions[0]!.createdAt.getTime()).toBe(nextDay.getTime());
  });

  it('超过会话窗口才算新会话（刚好 30 分钟边界）', async () => {
    reset();
    expect(CLICK_SESSION_GAP_MS).toBe(30 * 60_000);
    hoisted.rows = [
      { repo: 'o/r', ua: WX, createdAt: at(0) },
      { repo: 'o/r', ua: WX, createdAt: at(30) }, // 正好 30 分钟 → 同会话
      { repo: 'o/r', ua: WX, createdAt: at(61) }, // 又过 31 分钟 → 新会话
    ];
    const sessions = await loadUserClicks('u1');
    expect(sessions).toHaveLength(1);
    expect(sessions[0]!.sessions).toBe(2);
  });

  it('非真人 UA 被过滤', async () => {
    reset();
    hoisted.rows = [
      { repo: 'o/r', ua: BOT, createdAt: at(0) },
      { repo: 'o/x', ua: WX, createdAt: at(1) },
    ];
    const sessions = await loadUserClicks('u1');
    expect(sessions.map((s) => s.repo)).toEqual(['o/x']);
  });
});

describe('sessionBoost — 会话数温和加成', () => {
  it('1 次会话不加成，2 次约 1.14，增长远低于线性', () => {
    expect(sessionBoost(1)).toBe(1);
    expect(sessionBoost(2)).toBeCloseTo(1.139, 2);
    expect(sessionBoost(10)).toBeLessThan(1.5);
    expect(sessionBoost(100)).toBeLessThan(2);
  });
});

describe('recordClick — 采集层原子去重', () => {
  it('走 execute（INSERT WHERE NOT EXISTS），不是普通 insert', async () => {
    reset();
    await recordClick({ userid: 'u1', repo: 'o/r', ua: WX, now: t0 });
    expect(hoisted.executeCalls).toHaveLength(1);
  });
});
