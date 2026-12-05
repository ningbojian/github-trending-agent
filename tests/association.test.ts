import { describe, expect, it, vi } from 'vitest';

vi.mock('../src/db/client', () => ({ db: () => ({}) }));
vi.mock('../src/panel/click', () => ({ loadUserClicks: vi.fn(async () => []) }));
// 语义重排是可选增强层：测试里让它降级（返回 null），验证规则层独立可用。
vi.mock('../src/agent/llm', () => ({ generateObjectSafe: vi.fn(async () => null) }));

import {
  associationTasteBoost,
  buildRerankPrompt,
  extractThemes,
  tastePromptNote,
  type AssociationCandidate,
} from '../src/agent/association.js';
import { emptySignals } from '../src/agent/taste.js';
import { buildAssociationArticles } from '../src/agent/association-command.js';
import type { AttentionEntry } from '../src/agent/attention.js';

function attention(entries: Array<[string, number]>): Map<string, AttentionEntry> {
  return new Map(
    entries.map(([repo, weight]) => [
      repo,
      { repo, weight, seen: true, source: 'click' as const },
    ]),
  );
}

describe('extractThemes — 从 attention 提取主题', () => {
  it('从 repo 名里取词，按权重排序', () => {
    const a = attention([
      ['owner/agent-skills', 5],
      ['owner/memory-graph', 3],
      ['owner/codegraph', 1],
    ]);
    const themes = extractThemes(a);
    expect(themes[0]).toEqual({ token: 'agent', weight: 5 });
    expect(themes.some((t) => t.token === 'skills')).toBe(true);
    expect(themes.some((t) => t.token === 'memory')).toBe(true);
  });

  it('过滤太短的词（避免噪音主题）', () => {
    const a = attention([['owner/ai-x', 10]]);
    expect(extractThemes(a)).toEqual([]);
  });

  it('限制主题数量', () => {
    const a = attention([
      ['o/aaa-bbb-ccc', 9],
      ['o/ddd-eee-fff', 8],
      ['o/ggg-hhh-iii', 7],
    ]);
    expect(extractThemes(a, 2)).toHaveLength(2);
  });
});

describe('buildRerankPrompt — 重排提示词', () => {
  const pool: AssociationCandidate[] = [
    {
      fullName: 'o/r',
      description: 'a repo',
      stars: 10,
      htmlUrl: 'https://github.com/o/r',
      matchedTheme: 'agent',
      score: 1,
      language: null,
      topics: [],
    },
  ];

  it('没填背景时不含「用户背景」段（不浪费 token）', () => {
    const prompt = buildRerankPrompt(pool, ['seen/repo'], 3);
    expect(prompt).toContain('o/r');
    expect(prompt).not.toContain('用户背景');
  });

  it('填了背景就注入，并且明确「只影响措辞、不改挑选」', () => {
    const prompt = buildRerankPrompt(pool, ['seen/repo'], 3, '用户背景（用户自己写下…）：\n- 我在做前端');
    expect(prompt).toContain('我在做前端');
    // 两句话必须同时在：一句授权它改角度，一句禁止它改排序
    expect(prompt).toContain('只用来决定 reason 从什么角度说');
    expect(prompt).toContain('不能改变你挑哪几个仓库');
  });

  it('条数上限写进提示词', () => {
    expect(buildRerankPrompt(pool, [], 2)).toContain('最多挑 2 个');
  });

  it('「少看」提示放在候选清单之前（模型先看到约束再挑）', () => {
    const note = '用户最近明确表示少看：go。不要挑这些方向。';
    const prompt = buildRerankPrompt(pool, ['seen/repo'], 3, '', note);
    expect(prompt).toContain(note);
    expect(prompt.indexOf(note)).toBeLessThan(prompt.indexOf('候选仓库：'));
  });
});

describe('tastePromptNote — 只把用户亲口说的「少看」带进重排', () => {
  it('没有负信号时返回空串（不占 prompt 一行）', () => {
    expect(tastePromptNote(emptySignals())).toBe('');
  });

  it('屏蔽语言 + 负话题去重后列出，正话题不算少看', () => {
    const signals = emptySignals();
    signals.suppressed.add('go');
    signals.topicBoost.set('blockchain', -2);
    signals.topicBoost.set('agent', 1);
    expect(tastePromptNote(signals)).toBe(
      '用户最近明确表示少看：go、blockchain。不要挑这些方向。',
    );
  });
});

describe('associationTasteBoost — 口味只挪位置，不压过主题相关性', () => {
  it('没有画像时是 0', () => {
    expect(associationTasteBoost('go', ['agent'], emptySignals())).toBe(0);
  });

  it('语言 + 话题叠加后整体夹在 ±3', () => {
    const signals = emptySignals();
    signals.languageBoost.set('go', 3);
    signals.topicBoost.set('agent', 2);
    signals.topicBoost.set('cli', 2);

    expect(associationTasteBoost('Go', ['agent', 'cli'], signals)).toBe(3);

    signals.languageBoost.set('go', -3);
    signals.topicBoost.set('agent', -2);
    signals.topicBoost.set('cli', -2);
    expect(associationTasteBoost('Go', ['agent', 'cli'], signals)).toBe(-3);
  });
});

describe('buildAssociationArticles — 联想卡片', () => {
  const candidates: AssociationCandidate[] = [
    {
      fullName: 'volcengine/OpenViking',
      description: 'Self-evolving context database for agents',
      stars: 42000,
      htmlUrl: 'https://github.com/volcengine/OpenViking',
      matchedTheme: 'memory',
      score: 3.2,
      language: 'TypeScript', topics: ['agent', 'memory'],
    },
    {
      fullName: 'colbymchenry/codegraph',
      description: 'Pre-indexed code knowledge graph',
      stars: 79000,
      htmlUrl: 'https://github.com/colbymchenry/codegraph',
      matchedTheme: 'graph',
      score: 2.8,
      language: 'TypeScript', topics: ['graph'],
    },
  ];

  it('标题带主题线索，第一张带 OG 图', () => {
    const articles = buildAssociationArticles(candidates);
    expect(articles).toHaveLength(2);
    expect(articles[0]!.title).toContain('volcengine/OpenViking');
    expect(articles[0]!.title).toContain('memory');
    expect(articles[0]!.picurl).toContain('opengraph.githubassets.com');
    expect(articles[1]!.picurl).toBeUndefined();
  });

  it('标题不超 128 字节', () => {
    const long = [
      {
        ...candidates[0]!,
        fullName: 'extremely-long-owner-name/' + 'a'.repeat(200),
      },
    ];
    const articles = buildAssociationArticles(long);
    expect(Buffer.byteLength(articles[0]!.title, 'utf8')).toBeLessThanOrEqual(128);
  });

  it('最多 8 张卡片', () => {
    const many = Array.from({ length: 12 }, (_, i) => ({
      ...candidates[0]!,
      fullName: `o/repo${i}`,
    }));
    expect(buildAssociationArticles(many)).toHaveLength(8);
  });
});
