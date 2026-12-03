import { describe, expect, it } from 'vitest';
import { displayRepoName, shortRepoName } from '../src/shared/repo-display.js';

describe('shortRepoName', () => {
  it('取最后一个 / 后的仓库名', () => {
    expect(shortRepoName('volcengine/OpenViking')).toBe('OpenViking');
    expect(shortRepoName('OpenViking')).toBe('OpenViking');
  });
});

describe('displayRepoName — 同名才显示 owner', () => {
  it('短名唯一 → 只显示 repo 名', () => {
    expect(displayRepoName('volcengine/OpenViking', ['volcengine/OpenViking', 'mem0ai/mem0']))
      .toBe('OpenViking');
  });

  it('短名重复 → 保留完整 owner/repo', () => {
    const names = ['foo/agent', 'bar/agent'];
    expect(displayRepoName('foo/agent', names)).toBe('foo/agent');
    expect(displayRepoName('bar/agent', names)).toBe('bar/agent');
  });

  it('大小写不敏感', () => {
    expect(displayRepoName('Foo/Agent', ['Foo/Agent', 'bar/AGENT'])).toBe('Foo/Agent');
  });

  it('空列表 → 只显示短名', () => {
    expect(displayRepoName('o/r', [])).toBe('r');
  });
});
