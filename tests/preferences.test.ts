import { describe, expect, it } from 'vitest';
import { normalizePreferences, normalizePushTime } from '../src/agent/preferences';

describe('normalizePreferences — opportunityCount', () => {
  it('缺省 3 条', () => {
    expect(normalizePreferences({}).opportunityCount).toBe(3);
  });

  it('0 是合法值（不推机会）', () => {
    expect(normalizePreferences({ opportunityCount: 0 }).opportunityCount).toBe(0);
  });

  it('clamp 到 0–3', () => {
    expect(normalizePreferences({ opportunityCount: 9 }).opportunityCount).toBe(3);
    expect(normalizePreferences({ opportunityCount: -2 }).opportunityCount).toBe(0);
  });

  it('非数字按默认值', () => {
    expect(normalizePreferences({ opportunityCount: '2' }).opportunityCount).toBe(3);
  });
});

describe('normalizePushTime — 只保留整点 / 半点', () => {
  it('整点与半点原样保留', () => {
    expect(normalizePushTime('10:00')).toBe('10:00');
    expect(normalizePushTime('10:30')).toBe('10:30');
  });

  it('非半点向上取整（宁可晚，不提前）', () => {
    expect(normalizePushTime('10:15')).toBe('10:30');
    expect(normalizePushTime('10:01')).toBe('10:30');
    expect(normalizePushTime('10:45')).toBe('11:00');
  });

  it('早于 09:00 抬到 09:00，晚于 23:30 压到 23:30', () => {
    expect(normalizePushTime('08:00')).toBe('09:00');
    expect(normalizePushTime('23:45')).toBe('23:30');
  });

  it('非法值回默认 09:00', () => {
    expect(normalizePushTime('25:00')).toBe('09:00');
    expect(normalizePushTime('')).toBe('09:00');
  });
});
