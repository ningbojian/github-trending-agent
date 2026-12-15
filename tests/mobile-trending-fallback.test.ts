import { beforeEach, describe, expect, it, vi } from 'vitest';

/**
 * H5 热榜在今日快照缺失/为空时，回退读取最近一期（最多往前 2 天，允许已过期行）。
 * 只测 mobileTrending 的数据选择逻辑：快照读取整体打桩，不碰库不碰模型。
 */
const snapState = vi.hoisted(() => ({
  daily: null as unknown,
  display: new Map<string, unknown>(),
  displayDates: [] as string[],
  fail: false,
}));

vi.mock('../src/config', () => ({ env: { TOKEN_ENCRYPT_KEY: 'test-key' } }));
vi.mock('../src/db/client', () => ({ db: () => ({}) }));
vi.mock('../src/agent/digest-snapshot', () => ({
  readDailySnapshotCache: async () => {
    if (snapState.fail) throw new Error('db down');
    return snapState.daily;
  },
  readSnapshotCacheForDisplay: async (date: string) => {
    if (snapState.fail) throw new Error('db down');
    snapState.displayDates.push(date);
    return snapState.display.get(date) ?? null;
  },
}));

import { mobileTrending } from '../src/panel/mobile-data.js';

const NOW = new Date('2026-12-15T03:00:00Z'); // 北京时间 2026-12-15 11:00

function snapItem(fullName: string) {
  return {
    fullName,
    summary: '中文简介',
    short: '短句',
    description: 'English description',
    stars: 120,
    starsDelta: 40,
    isNew: true,
    htmlUrl: `https://github.com/${fullName}`,
    language: 'TypeScript',
  };
}

function snapshot(date: string, names: string[]) {
  return {
    date,
    dataDate: date,
    abstract: null,
    items: names.map((name) => snapItem(name)),
  };
}

beforeEach(() => {
  snapState.daily = null;
  snapState.display = new Map();
  snapState.displayDates = [];
  snapState.fail = false;
});

describe('mobileTrending 热榜回退', () => {
  it('今日有效快照：直接用，fresh=true', async () => {
    snapState.daily = snapshot('2026-12-15', ['today/repo']);

    const data = await mobileTrending(NOW);

    expect(data.date).toBe('2026-12-15');
    expect(data.fresh).toBe(true);
    expect(data.items.map((repo) => repo.fullName)).toEqual(['today/repo']);
    expect(data.items[0]?.description).toBe('中文简介');
    expect(snapState.displayDates).toEqual([]);
  });

  it('今日快照为空：回退到昨天已过期的快照，fresh=false', async () => {
    snapState.daily = snapshot('2026-12-15', []);
    snapState.display.set('2026-12-14', snapshot('2026-12-14', ['yesterday/repo']));

    const data = await mobileTrending(NOW);

    expect(data.date).toBe('2026-12-14');
    expect(data.fresh).toBe(false);
    expect(data.items.map((repo) => repo.fullName)).toEqual(['yesterday/repo']);
    expect(snapState.displayDates).toEqual(['2026-12-14']);
  });

  it('昨天也没有：继续回退到前天（最多往前 2 天）', async () => {
    snapState.display.set('2026-12-14', snapshot('2026-12-14', []));
    snapState.display.set('2026-12-13', snapshot('2026-12-13', ['older/repo']));

    const data = await mobileTrending(NOW);

    expect(data.date).toBe('2026-12-13');
    expect(data.fresh).toBe(false);
    expect(data.items.map((repo) => repo.fullName)).toEqual(['older/repo']);
    expect(snapState.displayDates).toEqual(['2026-12-14', '2026-12-13']);
  });

  it('三天内都没有快照：返回空榜，不抛错', async () => {
    const data = await mobileTrending(NOW);

    expect(data).toEqual({ items: [], date: '', fresh: false });
    expect(snapState.displayDates).toEqual(['2026-12-14', '2026-12-13']);
  });

  it('读取异常时降级为空榜', async () => {
    snapState.fail = true;

    const data = await mobileTrending(NOW);

    expect(data).toEqual({ items: [], date: '', fresh: false });
  });
});
