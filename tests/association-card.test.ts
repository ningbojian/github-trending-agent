import { describe, expect, it } from 'vitest';
import {
  associationRuleReason,
  isGenericAssociationReason,
} from '../src/shared/association-card.js';

describe('推荐理由', () => {
  it('旧规则层的几种笼统写法都认出来，具体理由不动', () => {
    for (const old of [
      '与你的关注「Cloud」相关',
      '与你关注的 Cloud 相关',
      '和你关注的Cloud方向相关',
      '与你的关注 Cloud 相关',
    ]) {
      expect(isGenericAssociationReason(old), old).toBe(true);
    }
    expect(isGenericAssociationReason('你关注「Cloud」 · Go · kubernetes')).toBe(false);
    expect(isGenericAssociationReason('同属「agent」方向 · 5k★')).toBe(false);
    expect(isGenericAssociationReason('这个项目把 agent 的工具链讲清楚了')).toBe(false);
  });

  it('规则层理由带上候选自己的证据，不再只有主题名', () => {
    const reason = associationRuleReason({
      fullName: 'o/agent-1',
      matchedTheme: 'agent',
      language: 'Go',
      topics: ['kubernetes', 'cli'],
      stars: 12000,
    });
    expect(reason).toContain('agent');
    expect(reason).toContain('Go');
    expect(reason).toContain('kubernetes');
    expect(reason).not.toBe('与你关注的 agent 相关');
  });

  it('语言/话题和主题同名时只留一份', () => {
    const reason = associationRuleReason({
      fullName: 'o/r',
      matchedTheme: 'Rust',
      language: 'rust',
      topics: ['Rust'],
      stars: 42000,
    });
    expect(reason).toContain('Rust');
    expect(reason).toContain('42k★');
    expect(reason.match(/Rust/g)).toHaveLength(1);
  });

  it('共现与无主题各有一句兜底，且同一仓库说法稳定', () => {
    const co = associationRuleReason({ fullName: 'o/x', matchedTheme: '共现', stars: 500 });
    expect(co).toContain('一起上过榜');
    expect(co).toContain('500★');
    const plain = associationRuleReason({ fullName: 'o/x', matchedTheme: '' });
    expect(plain).toBe('和你的关注方向相关');
    const first = associationRuleReason({ fullName: 'o/x', matchedTheme: 'agent', stars: 900 });
    const again = associationRuleReason({ fullName: 'o/x', matchedTheme: 'agent', stars: 900 });
    expect(first).toBe(again);
  });
});
