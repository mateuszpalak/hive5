import { describe, expect, it } from 'vitest';
import { serverContractInfo } from './server-contract.ts';
import { MAX_RUN_EVENT_TEXT_CHARS, agentRunEventSchema } from './run-events.ts';
import { isWsEventFrame, wsServerMessageSchema } from './events.ts';

describe('agentRunEventSchema (PLQ-515)', () => {
  const valid = [
    { type: 'status', status: 'running' },
    { type: 'text_delta', text: 'a' },
    { type: 'message', text: 'Krok 1' },
    { type: 'thinking', text: 'Planning' },
    { type: 'tool_use', id: 't1', name: 'Bash', input: { command: 'ls' } },
    { type: 'tool_result', id: 't1', output: 'ok', isError: false },
    { type: 'tool_result', id: 't1', output: [{ type: 'text', text: 'ok' }], isError: true },
    { type: 'approval_request', requestId: 'r1', title: 'Run Bash' },
    { type: 'approval_request', requestId: 'r1', title: 'Run Bash', detail: 'ls -la' },
    { type: 'approval_auto', requestId: 'r1', title: 'Run Bash', rule: 'autonomy level Auto', via: 'autonomy', level: 'auto', source: 'from project Hive5' },
    { type: 'usage', usage: { inputTokens: 10, outputTokens: 5 } },
    { type: 'usage', usage: { inputTokens: 10.5, outputTokens: 5, cacheReadTokens: 1, cacheWriteTokens: 2, costUsd: 0.01 } },
    { type: 'rate_limit', limits: { provider: 'claude', windows: [{ id: 'five_hour', label: '5h', usedPercent: null, resetsAt: null }], fetchedAt: '2026-12-01T10:00:00Z', stale: false } },
    { type: 'user_message', text: 'stop', mode: 'steer', authorId: 'u1', authorName: 'Ann' },
    { type: 'error', message: 'boom' },
    { type: 'guard', guard: 'reply_guard', message: 'nudged', count: 1 },
    { type: 'done', result: null, status: 'succeeded' },
  ];

  it.each(valid)('accepts $type', (event) => {
    expect(agentRunEventSchema.safeParse(event).success).toBe(true);
  });

  const invalid: [string, unknown][] = [
    ['an unknown type', { type: 'shell_exec', command: 'rm -rf /' }],
    ['a missing field', { type: 'message' }],
    ['a wrong field type', { type: 'tool_result', id: 't1', output: 'ok', isError: 'no' }],
    ['an unknown status', { type: 'status', status: 'owned' }],
    ['an unknown guard', { type: 'guard', guard: 'other', message: 'x' }],
    ['negative usage', { type: 'usage', usage: { inputTokens: -1, outputTokens: 0 } }],
    ['an oversized text', { type: 'message', text: 'x'.repeat(MAX_RUN_EVENT_TEXT_CHARS + 1) }],
    ['an oversized id', { type: 'tool_use', id: 'x'.repeat(5000), name: 'Bash', input: {} }],
    ['not an object', 'message'],
    ['null', null],
  ];

  it.each(invalid)('rejects %s', (_name, event) => {
    expect(agentRunEventSchema.safeParse(event).success).toBe(false);
  });

  it('strips unknown keys', () => {
    const r = agentRunEventSchema.parse({ type: 'message', text: 'hi', secret: 'x' });
    expect(r).toEqual({ type: 'message', text: 'hi' });
  });
});

describe('wsServerMessageSchema (PLQ-515)', () => {
  const valid = [
    { t: 'hello', userId: 'me', connectionId: 'c', online: [{ userId: 'u2', status: 'away' }] },
    { t: 'hello', userId: 'me', connectionId: 'c', online: [], ...serverContractInfo() },
    { t: 'presence', userId: 'u2', status: 'offline' },
    { t: 'typing', userId: 'u2', channelId: 'ch1', threadId: null },
    { t: 'subscribed', topics: ['workflow.run:1'], denied: [] },
    { t: 'pong' },
    { t: 'pong', id: 'p1' },
    { t: 'error', code: 'bad_message', message: 'Invalid WS message' },
    { t: 'event', type: 'task.created', payload: { task: { id: 't1' } }, ts: '2026-12-01T10:00:00.000Z' },
    { t: 'event', type: 'agent.run.event', payload: { runId: 'r1', agentId: 'a1', event: { type: 'text_delta', text: 'a' } }, ts: 'now' },
    { t: 'event', type: 'some.future.event', payload: {}, ts: 'now' },
  ];

  it.each(valid)('accepts $t', (msg) => {
    expect(wsServerMessageSchema.safeParse(msg).success).toBe(true);
  });

  const invalid: [string, unknown][] = [
    ['an unknown frame', { t: 'shutdown' }],
    ['no discriminant', { userId: 'me' }],
    ['hello without online', { t: 'hello', userId: 'me', connectionId: 'c' }],
    ['an unknown presence status', { t: 'presence', userId: 'u2', status: 'busy' }],
    ['an empty user id', { t: 'presence', userId: '', status: 'online' }],
    ['typing without threadId', { t: 'typing', userId: 'u2', channelId: 'ch1' }],
    ['an event without payload', { t: 'event', type: 'task.created', ts: 'now' }],
    ['an event with an array payload', { t: 'event', type: 'task.created', payload: [], ts: 'now' }],
    ['an event with an oversized type', { t: 'event', type: 'x'.repeat(201), payload: {}, ts: 'now' }],
    ['an event without ts', { t: 'event', type: 'task.created', payload: {} }],
    ['a run event without an inner event', { t: 'event', type: 'agent.run.event', payload: { runId: 'r1', agentId: 'a1' }, ts: 'now' }],
    ['a run event without an event type', { t: 'event', type: 'agent.run.event', payload: { runId: 'r1', event: { text: 'a' } }, ts: 'now' }],
    ['a string', 'hello'],
    ['null', null],
  ];

  it.each(invalid)('rejects %s', (_name, msg) => {
    expect(wsServerMessageSchema.safeParse(msg).success).toBe(false);
  });

  it('isWsEventFrame is false for control frames', () => {
    expect(isWsEventFrame({ t: 'pong' })).toBe(false);
  });
});
