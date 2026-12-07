import { beforeEach, describe, expect, it, vi } from 'vitest';

const approvalMock = vi.hoisted(() => ({
  resolve: vi.fn(async () => ({ ok: true, text: '已允许。' })),
}));
const sendMock = vi.hoisted(() => ({ send: vi.fn(async () => {}) }));

vi.mock('../src/panel/approval.js', () => ({
  resolveApproval: approvalMock.resolve,
}));
vi.mock('../src/wecom/api.js', () => ({
  sendWeComText: sendMock.send,
}));

import { handleApprovalCommand } from '../src/wecom/approval-command.js';

beforeEach(() => {
  approvalMock.resolve.mockClear();
  approvalMock.resolve.mockResolvedValue({ ok: true, text: '已允许。' });
  sendMock.send.mockClear();
  sendMock.send.mockResolvedValue(undefined);
});

describe('handleApprovalCommand', () => {
  it('「允许 1234」→ 按编号批准，并把结果回给本人', async () => {
    await handleApprovalCommand({ fromUserName: 'alice', content: '允许 1234' });
    expect(approvalMock.resolve).toHaveBeenCalledWith('alice', 'approve', '1234');
    expect(sendMock.send).toHaveBeenCalledWith('alice', '已允许。');
  });

  it('「拒绝」→ 不带编号拒绝（用最近一次请求）', async () => {
    await handleApprovalCommand({ fromUserName: 'alice', content: '拒绝' });
    expect(approvalMock.resolve).toHaveBeenCalledWith('alice', 'deny', undefined);
  });

  it('不是确认命令 → 不处理，也不回复', async () => {
    await handleApprovalCommand({ fromUserName: 'alice', content: '允许我看看' });
    expect(approvalMock.resolve).not.toHaveBeenCalled();
    expect(sendMock.send).not.toHaveBeenCalled();
  });

  it('状态机抛错 → 回固定失败文案，不让回调卡住', async () => {
    approvalMock.resolve.mockRejectedValueOnce(new Error('db down'));
    await handleApprovalCommand({ fromUserName: 'alice', content: '允许 1234' });
    expect(sendMock.send).toHaveBeenCalledWith('alice', '确认失败，请稍后再试。');
  });
});
