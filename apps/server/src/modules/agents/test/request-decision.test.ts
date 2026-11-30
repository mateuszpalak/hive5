import { describe, expect, it } from 'vitest';
import { decisionChoiceOptions, type ChatDecisionsService, type Decision, type RequestDecisionInput } from '@hive/contracts';
import type { ServiceRegistry } from '../../../sdk.ts';
import { callsLongRunningTool } from '../run-mcp.ts';
import { buildHiveTools } from '../tools.ts';

/** PLQ-432 — the `request_decision` tool against a fake decisions service (no DB). */

const pending: Decision = {
  id: 'd1',
  orgId: 'org',
  status: 'pending',
  question: 'Q?',
  options: decisionChoiceOptions([]),
  allowFreeText: false,
  context: null,
  channelId: 'c1',
  messageId: 'm1',
  link: '/chat/c1?message=m1',
  addressedTo: null,
  askedBy: { kind: 'agent', id: 'agent1', name: 'A' },
  via: 'agent',
  expiresAt: new Date(Date.now() + 60_000).toISOString(),
  createdAt: new Date().toISOString(),
  answer: null,
};

function setup(wait: (opts: { timeoutMs: number; signal?: AbortSignal }) => Promise<Decision>, context: Record<string, unknown> = { channelId: 'c1', threadId: 't1' }) {
  const requests: RequestDecisionInput[] = [];
  const waits: number[] = [];
  const cancelled: string[] = [];
  const decisions: ChatDecisionsService = {
    request: async (input) => (requests.push(input), pending),
    get: async () => pending,
    wait: async (_id, opts) => (waits.push(opts.timeoutMs), wait(opts)),
    cancel: async (id) => void cancelled.push(id),
  };
  const services = { optional: (name: string) => (name === 'chat' ? { decisions } : undefined) } as unknown as ServiceRegistry;
  const tools = buildHiveTools({
    services,
    agent: { id: 'agent1', name: 'A', orgId: 'org', knowledgeScope: { kind: 'org' } },
    orgId: 'org',
    actingUserId: 'u1',
    runId: 'r1',
    context,
    requestApproval: async () => ({ approved: false, status: 'cancelled', comment: null, decidedBy: null }),
  });
  const tool = tools.find((t) => t.name === 'request_decision')!;
  const call = (input: unknown, signal?: AbortSignal) => tool.handler(tool.inputSchema.parse(input), { orgId: 'org', actingUserId: 'u1', ...(signal ? { signal } : {}) });
  return { requests, waits, cancelled, call, tool };
}

describe('request_decision', () => {
  it('asks in the run’s conversation as the agent for the acting user and waits for the timeout', async () => {
    const s = setup(async () => ({ ...pending, status: 'expired' }));
    const before = Date.now();
    const out = await s.call({ question: 'Run it?', options: [{ label: 'Yes' }, { label: 'No', recommended: true }], timeout: '10m', addressee: '@bob', allow_free_text: true });
    expect(out).toEqual({ content: { status: 'timed_out', decision_id: 'd1', expires_at: pending.expiresAt } });
    const r = s.requests[0]!;
    expect(r).toMatchObject({ orgId: 'org', asker: { kind: 'agent', id: 'agent1', onBehalfOf: 'u1', runId: 'r1' }, channelId: 'c1', threadId: 't1', addressee: '@bob', allowFreeText: true });
    expect(r.expiresAt.getTime() - before).toBeGreaterThanOrEqual(600_000);
    expect(r.expiresAt.getTime() - before).toBeLessThan(605_000);
    // waits a little longer than the card lives, so the server expires it first
    expect(s.waits[0]).toBe(601_000);
  });

  it('returns the answer', async () => {
    const s = setup(async () => ({ ...pending, status: 'answered', answer: { key: 'A', label: 'Yes', text: null, answeredBy: { id: 'u1', name: 'Ala' }, answeredAt: '2026-11-29T09:00:00.000Z' } }));
    expect((await s.call({ question: 'Run it?' })).content).toMatchObject({ status: 'answered', choice: 'Yes', key: 'A', answered_by: { id: 'u1', name: 'Ala' } });
    // default: 30 minutes, a DM when the run has no conversation
    const dm = setup(async () => ({ ...pending, status: 'expired' }), {});
    await dm.call({ question: 'Run it?' });
    expect(dm.requests[0]).toMatchObject({ channelId: null });
    expect(dm.waits[0]).toBe(30 * 60_000 + 1000);
  });

  it('withdraws the question when the run stops while waiting', async () => {
    const abort = new AbortController();
    const s = setup(async () => pending);
    abort.abort();
    const out = await s.call({ question: 'Run it?' }, abort.signal);
    expect(out.isError).toBe(true);
    expect(s.cancelled).toEqual(['d1']);
  });

  it('refuses bad timeouts and a single option', async () => {
    const s = setup(async () => pending);
    expect((await s.call({ question: 'X?', timeout: 'tomorrow' })).isError).toBe(true);
    expect((await s.call({ question: 'X?', timeout: '2d' })).isError).toBe(true);
    expect((await s.call({ question: 'X?', timeout: '5s' })).isError).toBe(true);
    expect(s.tool.inputSchema.safeParse({ question: 'X?', options: [{ label: 'A' }] }).success).toBe(false);
    expect(s.requests).toHaveLength(0);
    expect(s.tool.readOnly).toBe(true);
  });

  it('/mcp/run streams (with keepalives) only the calls that wait for a person', () => {
    expect(callsLongRunningTool({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'request_decision', arguments: {} } })).toBe(true);
    expect(callsLongRunningTool([{ method: 'tools/call', params: { name: 'request_approval' } }])).toBe(true);
    expect(callsLongRunningTool({ method: 'tools/call', params: { name: 'search_knowledge' } })).toBe(false);
    expect(callsLongRunningTool({ method: 'tools/list' })).toBe(false);
    expect(callsLongRunningTool(null)).toBe(false);
  });
});
