import { describe, expect, it } from 'vitest';
import { decideTextRoute, parseApprovalCommand } from '../src/wecom/route-decision';

describe('面板命令路由', () => {
  it.each(['我的面板', '面板', '打开面板'])('%s → panel handler', (text) => {
    expect(decideTextRoute(text)).toEqual({
      kind: 'handler',
      handler: 'panel',
    });
  });

  it('带尾标点的「打开面板。」同样命中', () => {
    expect(decideTextRoute('打开面板。')).toEqual({
      kind: 'handler',
      handler: 'panel',
    });
  });

  it('不吞长句：带后缀的说法照常落搜索', () => {
    for (const text of ['打开面板的链接', '面板在哪里看', '打开面板看看']) {
      expect(decideTextRoute(text)).toEqual({ kind: 'handler', handler: 'search' });
    }
  });
});

describe('面板设备确认命令', () => {
  it.each(['允许', '允许 1234', '允许1234', '同意 1234', '批准 1234'])(
    '%s → approval handler',
    (text) => {
      expect(decideTextRoute(text)).toEqual({ kind: 'handler', handler: 'approval' });
    },
  );

  it.each(['拒绝', '拒绝 1234', '不同意 1234'])('%s → approval handler', (text) => {
    expect(decideTextRoute(text)).toEqual({ kind: 'handler', handler: 'approval' });
  });

  it('全角数字也认', () => {
    expect(decideTextRoute('允许 １２３４')).toEqual({
      kind: 'handler',
      handler: 'approval',
    });
    expect(parseApprovalCommand('允许 １２３４')).toEqual({
      decision: 'approve',
      code: '1234',
    });
  });

  it('解析出允许/拒绝与可选编号', () => {
    expect(parseApprovalCommand('允许 4821')).toEqual({ decision: 'approve', code: '4821' });
    expect(parseApprovalCommand('拒绝 4821')).toEqual({ decision: 'deny', code: '4821' });
    expect(parseApprovalCommand('允许')).toEqual({ decision: 'approve' });
    expect(parseApprovalCommand('同意')).toEqual({ decision: 'approve' });
    expect(parseApprovalCommand('不同意 0001')).toEqual({ decision: 'deny', code: '0001' });
  });

  it('不吞长句：带宾语的说法照常落搜索', () => {
    for (const text of ['允许我看看这个项目', '拒绝这个方案', '允许了 1234']) {
      expect(decideTextRoute(text)).toEqual({ kind: 'handler', handler: 'search' });
      expect(parseApprovalCommand(text)).toBeNull();
    }
  });
});
