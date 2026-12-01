import { describe, expect, it } from 'vitest';
import { cleanup, type SqlExecutor } from '../scripts/cleanup.js';

function fakeSql(responses: unknown[][]): {
  sql: SqlExecutor;
  calls: Array<{ text: string; params: unknown[] }>;
} {
  const calls: Array<{ text: string; params: unknown[] }> = [];
  let i = 0;
  const sql: SqlExecutor = async (strings, ...values) => {
    calls.push({ text: strings.join(''), params: values });
    return responses[i++] ?? [];
  };
  return { sql, calls };
}

describe('cleanup', () => {
  const now = new Date('2026-11-28T00:00:00.000Z');

  it('deletes rows older than 30 days from trace tables, 90 days from clicks', async () => {
    const { sql, calls } = fakeSql([[{}, {}, {}], [{}], [{}, {}]]);
    const result = await cleanup(sql, now);

    expect(result).toEqual({ agentRuns: 3, toolCalls: 1, repoClicks: 2 });
    expect(calls).toHaveLength(3);
    expect(calls[0]!.text).toContain('agent_runs');
    expect(calls[1]!.text).toContain('tool_calls');
    expect(calls[2]!.text).toContain('repo_clicks');
  });

  it('uses a 30-day cutoff for traces and a 90-day cutoff for clicks', async () => {
    const { sql, calls } = fakeSql([[], [], []]);
    await cleanup(sql, now);

    const traceCutoff = new Date('2026-10-29T00:00:00.000Z').toISOString();
    const clickCutoff = new Date('2026-08-30T00:00:00.000Z').toISOString();
    expect(calls[0]!.params).toEqual([traceCutoff]);
    expect(calls[1]!.params).toEqual([traceCutoff]);
    expect(calls[2]!.params).toEqual([clickCutoff]);
  });

  it('handles empty result sets without error', async () => {
    const { sql } = fakeSql([[], [], []]);
    expect(await cleanup(sql, now)).toEqual({
      agentRuns: 0,
      toolCalls: 0,
      repoClicks: 0,
    });
  });
});
