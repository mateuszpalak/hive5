import { describe, expect, it } from 'vitest';
import {
  agentDecisionInputSchema,
  decisionChoiceOptions,
  type AgentDecision,
  type AgentDecisionInput,
  type ChatDecisionsService,
  type Decision,
  type DecisionMode,
  type PostMessageInput,
  type RequestDecisionInput,
} from '@hive/contracts';
import type { ServiceRegistry } from '../../../sdk.ts';
import { callsLongRunningTool } from '../run-mcp.ts';
import { buildHiveTools } from '../tools.ts';

/** PLQ-432: the `request_decision` tool against a fake decisions service (no DB). */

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

function setup(wait: (opts: { timeoutMs: number; signal?: AbortSignal }) => Promise<Decision>, context: Record<string, unknown> = { channelId: 'c1', threadId: 't1' }, mode?: DecisionMode) {
  const requests: RequestDecisionInput[] = [];
  const recorded: AgentDecisionInput[] = [];
  const posted: PostMessageInput[] = [];
  const waits: number[] = [];
  const cancelled: string[] = [];
  const decisions: ChatDecisionsService = {
    request: async (input) => (requests.push(input), pending),
    get: async () => pending,
    wait: async (_id, opts) => (waits.push(opts.timeoutMs), wait(opts)),
    cancel: async (id) => void cancelled.push(id),
  };
  const postMessage = async (input: PostMessageInput) => (posted.push(input), { id: 'm2', channelId: input.channelId, threadId: null });
  const services = { optional: (name: string) => (name === 'chat' ? { decisions, postMessage } : undefined) } as unknown as ServiceRegistry;
  // the real recordDecision validates with the same schema
  const recordDecision = async (input: AgentDecisionInput): Promise<AgentDecision> => {
    const d = agentDecisionInputSchema.parse(input);
    recorded.push(input);
    return { id: 'ad1', reason: d.reason, chosenKey: d.chosenKey } as AgentDecision;
  };
  const tools = buildHiveTools({
    services,
    agent: { id: 'agent1', name: 'A', orgId: 'org', knowledgeScope: { kind: 'org' } },
    orgId: 'org',
    actingUserId: 'u1',
    runId: 'r1',
    context,
    requestApproval: async () => ({ approved: false, status: 'cancelled', comment: null, decidedBy: null }),
    ...(mode ? { decisionMode: mode, recordDecision } : {}),
  });
  const tool = tools.find((t) => t.name === 'request_decision')!;
  const choices = tools.find((t) => t.name === 'ask_choices')!;
  const call = (input: unknown, signal?: AbortSignal) => tool.handler(tool.inputSchema.parse(input), { orgId: 'org', actingUserId: 'u1', ...(signal ? { signal } : {}) });
  const ask = (input: unknown) => choices.handler(choices.inputSchema.parse(input), { orgId: 'org', actingUserId: 'u1' });
  return { requests, waits, cancelled, recorded, posted, call, ask, tool, choices };
}

describe('request_decision', () => {
  it('asks in the run’s conversation as the agent for the acting user and waits for the timeout', async () => {
    const s = setup(async () => ({ ...pending, status: 'expired' }));
    const before = Date.now();
    const out = await s.call({ question: 'Run it?', options: [{ label: 'Yes' }, { label: 'No', recommended: true }], timeout: '10m', addressee: '@bob', allow_free_text: true });
    // PLQ-561: a timed-out question says what was recommended and asks the agent to leave a trace
    expect(out.content).toMatchObject({ status: 'timed_out', decision_id: 'd1', expires_at: pending.expiresAt, recommended: { key: 'B', choice: 'No' } });
    expect((out.content as { note: string }).note).toContain('state in your reply which option you took and why');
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

describe('PLQ-561 (D57): request_decision and ask_choices in "Decide and report"', () => {
  const options = [
    { label: 'date-fns', recommended: true },
    { label: 'luxon', description: 'bigger' },
  ];

  it('request_decision records the recommended option and returns it at once, without asking anyone', async () => {
    const s = setup(async () => pending, { channelId: 'c1' }, 'decide_and_report');
    const out = await s.call({ question: 'Which date library?', options, reason: 'Already a dependency.', context: 'For the invoices page.' });
    expect(out.isError).toBeFalsy();
    expect(out.content).toMatchObject({ status: 'decided', decided_by: 'agent', decision_id: 'ad1', key: 'A', choice: 'date-fns', reason: 'Already a dependency.' });
    expect(s.recorded).toEqual([
      {
        source: 'request_decision',
        question: 'Which date library?',
        options: [
          { key: 'A', label: 'date-fns', recommended: true },
          { key: 'B', label: 'luxon', description: 'bigger' },
        ],
        chosenKey: 'A',
        reason: 'Already a dependency.',
        impact: 'reversible',
        context: 'For the invoices page.',
      },
    ]);
    expect(s.requests).toHaveLength(0);
    expect(s.waits).toHaveLength(0);
  });

  it('ask_choices records the decision and does not end the turn or post a card', async () => {
    const s = setup(async () => pending, { channelId: 'c1' }, 'decide_and_report');
    const out = await s.ask({ question: 'Layout?', options: [{ label: 'Tabs' }, { label: 'Sidebar', recommended: true }], reason: 'Fits phone width.' });
    expect(out.content).toMatchObject({ status: 'decided', key: 'B', choice: 'Sidebar' });
    expect((out.content as { note: string }).note).toContain('without waiting or ending the turn');
    expect(s.recorded[0]).toMatchObject({ source: 'ask_choices', chosenKey: 'B' });
    expect(s.posted).toHaveLength(0);
    // no conversation needed to decide
    const noChannel = setup(async () => pending, {}, 'decide_and_report');
    expect((await noChannel.ask({ question: 'Layout?', options: [{ label: 'Tabs', recommended: true }, { label: 'Sidebar' }], reason: 'Simpler.' })).content).toMatchObject({ key: 'A' });
  });

  it('without exactly one recommended option and a reason the agent must fix the call (nothing recorded, nothing asked)', async () => {
    const s = setup(async () => pending, { channelId: 'c1' }, 'decide_and_report');
    const none = await s.call({ question: 'Q?', options: [{ label: 'A' }, { label: 'B' }], reason: 'x' });
    expect(none.isError).toBe(true);
    expect(none.content).toContain('mark exactly one option as recommended');
    const two = await s.ask({
      question: 'Q?',
      options: [
        { label: 'A', recommended: true },
        { label: 'B', recommended: true },
      ],
      reason: 'x',
    });
    expect(two.isError).toBe(true);
    const noReason = await s.call({ question: 'Q?', options, reason: '  ' });
    expect(noReason.content).toContain('give a reason');
    // Yes / No without options is not a decision the agent can make on its own
    expect((await s.call({ question: 'Deploy?', reason: 'x' })).content).toContain('give 2-6 options');
    expect(s.recorded).toHaveLength(0);
    expect(s.requests).toHaveLength(0);
  });

  it('an irreversible choice waits for a person exactly as in ask mode', async () => {
    const s = setup(
      async () => ({ ...pending, status: 'answered', answer: { key: 'B', label: 'luxon', text: null, answeredBy: { id: 'u1', name: 'Ala' }, answeredAt: '2026-12-03T09:00:00.000Z' } }),
      { channelId: 'c1' },
      'decide_and_report',
    );
    const out = await s.call({ question: 'Drop the old table?', options, reason: 'x', impact: 'irreversible', timeout: '10m' });
    expect(out.content).toMatchObject({ status: 'answered', key: 'B' });
    expect(s.requests).toHaveLength(1);
    expect(s.waits[0]).toBe(601_000);
    const card = await s.ask({ question: 'Send the e-mail?', options, impact: 'irreversible' });
    expect(card.content).toMatchObject({ posted: { id: 'm2' } });
    expect(s.posted).toHaveLength(1);
    expect(s.recorded).toHaveLength(0);
  });

  it('the schemas and descriptions tell the agent the rules; ask mode stays as it was', () => {
    const decide = setup(async () => pending, { channelId: 'c1' }, 'decide_and_report');
    for (const t of [decide.tool, decide.choices]) {
      expect(t.description).toContain('mark exactly one as recommended');
      expect(t.description).toContain('irreversible');
      expect(t.description).toContain('reported to people, who may change it');
    }
    expect(decide.tool.inputSchema.safeParse({ question: 'Q?', options, reason: 'r', impact: 'irreversible' }).success).toBe(true);
    expect(decide.tool.inputSchema.safeParse({ question: 'Q?', reason: 'x'.repeat(2001) }).success).toBe(false);
    const ask = setup(async () => pending);
    expect(ask.tool.description).not.toContain('Decide and report');
    expect(ask.choices.description).toContain('end the turn');
    // ask mode ignores the decide-only fields (zod strips them) and asks a person as before
    expect(ask.tool.inputSchema.parse({ question: 'Q?', reason: 'r', impact: 'reversible' })).not.toHaveProperty('reason');
    // a run in decide mode without a way to record falls back to asking
    const tools = buildHiveTools({
      services: { optional: () => undefined } as unknown as ServiceRegistry,
      agent: { id: 'agent1', name: 'A', orgId: 'org', knowledgeScope: { kind: 'org' } },
      orgId: 'org',
      actingUserId: 'u1',
      runId: 'r1',
      context: {},
      requestApproval: async () => ({ approved: false, status: 'cancelled', comment: null, decidedBy: null }),
      decisionMode: 'decide_and_report',
    });
    expect(tools.find((t) => t.name === 'request_decision')!.description).not.toContain('Decide and report');
  });
});
