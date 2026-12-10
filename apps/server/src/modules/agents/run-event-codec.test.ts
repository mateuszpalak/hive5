import { describe, expect, it } from 'vitest';
import { UNTRUSTED_RUN_PROVENANCE } from '@hive/contracts';
import { runIsTrusted, runProvenanceOf } from './autonomy.ts';
import { decodeRunEvents } from './run-event-codec.ts';

function capture() {
  const calls: { obj: object; msg: string }[] = [];
  return { calls, log: { warn: (obj: object, msg: string) => void calls.push({ obj, msg }) } };
}

describe('decodeRunEvents', () => {
  it('reads every event shape the server writes, older ones included', () => {
    const { calls, log } = capture();
    const long = 'x'.repeat(1_100_000);
    const rows = [
      { type: 'status', status: 'running' },
      { type: 'message', text: long },
      { type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'ls' } },
      { type: 'tool_result', id: 't1' },
      { type: 'tool_result', id: 't2', output: 'ok', isError: true, extra: 1 },
      { type: 'approval_auto', requestId: 'a', title: 'Run ls', rule: 'allowed' },
      { type: 'usage', usage: { inputTokens: 1, outputTokens: 2, costUsd: null } },
      { type: 'rate_limit', limits: { provider: 'claude', windows: [{ id: 'w', label: '5h', usedPercent: 1200, resetsAt: null }], fetchedAt: 'now', stale: false } },
      { type: 'guard', guard: 'reply_guard', message: 'm' },
      { type: 'done', result: null, status: 'succeeded' },
    ].map((data, i) => ({ seq: i + 1, data, createdAt: '2026-12-01T00:00:00.000Z' }));
    const out = decodeRunEvents('run-1', rows, log);
    expect(out.map((e) => e.seq)).toEqual(rows.map((r) => r.seq));
    expect(out[3]!.data).toEqual({ type: 'tool_result', id: 't1', output: undefined, isError: false });
    expect(out[4]!.data).toEqual({ type: 'tool_result', id: 't2', output: 'ok', isError: true });
    expect(out[6]!.data).toEqual({ type: 'usage', usage: { inputTokens: 1, outputTokens: 2, cacheReadTokens: undefined, cacheWriteTokens: undefined, costUsd: undefined } });
    expect(calls).toEqual([]);
  });

  it('skips malformed rows and logs their position without content', () => {
    const { calls, log } = capture();
    const rows = [
      { seq: 1, data: { type: 'message', text: 'kept' } },
      { seq: 2, data: { type: 'message', text: { secret: 'the secret' } } },
      { seq: 3, data: 'the secret string' },
      { seq: 4, data: null },
      { seq: 5, data: { type: 'unknown_kind', text: 'the secret' } },
      { seq: 6, data: { text: 'the secret without a type' } },
    ];
    const out = decodeRunEvents('run-1', rows, log);
    expect(out).toEqual([{ seq: 1, data: { type: 'message', text: 'kept' }, createdAt: undefined }]);
    expect(calls).toHaveLength(1);
    expect(calls[0]!.obj).toMatchObject({ column: 'agent_run_events.data', runId: 'run-1', skipped: 5 });
    expect(JSON.stringify(calls)).not.toContain('secret');
  });
});

describe('runProvenanceOf', () => {
  const run = (context: Record<string, unknown> | null) => ({ id: 'r1', orgId: 'o1', agentId: 'a1', actingUserId: 'u1', context });

  it('reads a stored provenance, including one with a long source id', () => {
    const { calls, log } = capture();
    const provenance = { kind: 'user', actorId: 'u1', sourceId: 's'.repeat(400), onBehalfOfOwner: false };
    expect(runProvenanceOf(run({ provenance }), log)).toEqual(provenance);
    expect(runIsTrusted(run({ provenance }), log)).toBe(true);
    expect(calls).toEqual([]);
  });

  it('keeps a missing provenance missing', () => {
    const { calls, log } = capture();
    expect(runProvenanceOf(run({}), log)).toBeNull();
    expect(runProvenanceOf(run(null), log)).toBeNull();
    expect(runProvenanceOf(run({ provenance: null }), log)).toBeNull();
    expect(calls).toEqual([]);
  });

  it('never widens authority for a malformed provenance', () => {
    const { calls, log } = capture();
    const bad = run({ provenance: { kind: 'user', actorId: 'u1', onBehalfOfOwner: 'the secret' } });
    expect(runProvenanceOf(bad, log)).toEqual(UNTRUSTED_RUN_PROVENANCE);
    expect(runIsTrusted(bad, log)).toBe(false);
    expect(runIsTrusted(run({ provenance: 'the secret' }), log)).toBe(false);
    expect(calls.length).toBe(3);
    expect(JSON.stringify(calls)).not.toContain('secret');
  });
});
