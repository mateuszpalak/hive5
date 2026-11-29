import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Agent, AgentRunEvent, AgentRunHandle, AgentRunResult, AgentsService, Message, QuickJudgeInput, RouterDecision, RunAgentOptions } from '@hive/contracts';
import { createTestApp, type TestApp } from '../../../test/helpers.ts';
import type { ChannelSummary } from './types.ts';

/**
 * Idea F3 × F4: unaddressed messages go through the same quiet window as messages to an agent — a
 * burst from one person is one routing decision and one turn; a routed turn in progress takes that
 * person's next messages (never another person's); a pass works for a batched turn.
 */

const WINDOW_MS = 1000;
process.env['HIVE_CHAT_BATCH_MS'] = String(WINDOW_MS);

let t: TestApp;
let ala: { token: string; id: string };
let bob: { token: string; id: string };
let orgId: string;
const AGENT_ID = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const runs: { options: RunAgentOptions; runId: string; finish: () => void }[] = [];
const steers: { runId: string; author: { id: string } }[] = [];
const judgeCalls: QuickJudgeInput[] = [];
let reply = 'Odpalam testy.';
let hold = false;

function handle(runId: string): { handle: AgentRunHandle; finish: () => void } {
  const listeners = new Set<(e: AgentRunEvent) => void>();
  let resolve!: (r: AgentRunResult) => void;
  const done = new Promise<AgentRunResult>((r) => (resolve = r));
  const text = reply;
  const finish = () => {
    for (const l of listeners) l({ type: 'message', text });
    resolve({ runId, status: 'succeeded', result: text, error: null });
  };
  if (!hold) setTimeout(finish, 5);
  return { handle: { runId, agentId: AGENT_ID, events: (async function* () {})(), onEvent: (l) => (listeners.add(l), () => listeners.delete(l)), done, cancel: async () => {} }, finish };
}

const api = async <T = any>(method: string, url: string, token: string, payload?: unknown): Promise<{ status: number; body: T }> => {
  const res = await t.app.inject({ method: method as 'GET', url: `/api/chat${url}`, headers: t.bearer(token), ...(payload !== undefined ? { payload: payload as object } : {}) });
  return { status: res.statusCode, body: (res.body ? res.json() : undefined) as T };
};
const send = async (token: string, channelId: string, body: string) => (await api<{ message: Message }>('POST', `/channels/${channelId}/messages`, token, { body })).body.message;
const until = async (cond: () => boolean | Promise<boolean>, ms = 5000) => {
  const end = Date.now() + ms;
  while (!(await cond())) {
    if (Date.now() > end) throw new Error('timeout');
    await new Promise((r) => setTimeout(r, 10));
  }
};
const log = async (ch: ChannelSummary) => (await api<{ decisions: RouterDecision[] }>('GET', `/channels/${ch.id}/router-log`, ala.token)).body.decisions;

async function routedChannel(name: string): Promise<ChannelSummary> {
  const ch = (
    await api<{ channel: ChannelSummary }>('POST', '/channels', ala.token, {
      name,
      members: [
        { kind: 'agent', id: AGENT_ID },
        { kind: 'user', id: bob.id },
      ],
    })
  ).body.channel;
  await api('PATCH', `/channels/${ch.id}`, ala.token, { agentRouter: { enabled: true, maxPerHour: 30 } });
  return ch;
}

beforeAll(async () => {
  t = await createTestApp({ modules: ['chat'] });
  const a = await t.login('ala@routerbatch.test', 'Ala Kowalska');
  const b = await t.login('bob@routerbatch.test', 'Bob Nowak');
  ala = { token: a.token, id: a.user.id };
  bob = { token: b.token, id: b.user.id };
  orgId = (await t.identity.listOrgs(ala.id))[0]!.id;
  const agent = { id: AGENT_ID, orgId, slug: 'tester', name: 'Tester', role: 'QA, testy regresji', description: '', skills: [], provider: 'claude', model: 'sonnet' } as unknown as Agent;
  const agents: Partial<AgentsService> = {
    getAgent: async (id) => (id === AGENT_ID ? agent : null),
    listAgents: async () => [agent],
    getAgentBySlug: async (_o, slug) => (slug === agent.slug ? agent : null),
    runAgent: async (_id, options) => {
      const runId = crypto.randomUUID();
      const h = handle(runId);
      runs.push({ options, runId, finish: h.finish });
      return h.handle;
    },
    steerRun: async (runId, _text, author) => void steers.push({ runId, author }),
    quickJudge: async (input) => {
      judgeCalls.push(input);
      return { ok: true, text: '{"scores":[{"id":"a1","score":0.9,"reason":"prośba o testy"}]}', model: 'haiku' };
    },
  };
  t.services.provide('agents', agents as AgentsService);
});

afterAll(() => t.close());

beforeEach(() => {
  runs.length = 0;
  steers.length = 0;
  judgeCalls.length = 0;
  reply = 'Odpalam testy.';
  hold = false;
});

describe('router with batching (F3 × F4)', () => {
  it('a burst of unaddressed messages is one routing decision and one turn', async () => {
    const ch = await routedChannel('rb-burst');
    const finished = t.bus.waitFor('chat.message.streaming', (p) => p.channelId === ch.id && p.done);
    const m1 = await send(bob.token, ch.id, 'Hej');
    const m2 = await send(bob.token, ch.id, 'trzeba odpalić testy regresji');
    const m3 = await send(bob.token, ch.id, 'przed wydaniem');
    await finished;
    await t.bus.idle();
    expect(judgeCalls).toHaveLength(1);
    expect(judgeCalls[0]!.prompt).toContain('Hej\ntrzeba odpalić testy regresji\nprzed wydaniem');
    expect(runs).toHaveLength(1);
    expect(runs[0]!.options.prompt).toMatch(/1\. Hej\n2\. trzeba odpalić testy regresji\n3\. przed wydaniem/);
    const decisions = await log(ch);
    expect(decisions).toHaveLength(1);
    expect(decisions[0]).toMatchObject({ outcome: 'invoked', messageId: m3.id });
    const messages = (await api<{ messages: Message[] }>('GET', `/channels/${ch.id}/messages`, ala.token)).body.messages;
    expect(messages.at(-1)!.metadata).toMatchObject({ batchedIds: [m1.id, m2.id, m3.id], routed: { reason: 'prośba o testy' } });
  });

  it('a routed turn takes its person’s next message, never another person’s', async () => {
    const ch = await routedChannel('rb-steer');
    hold = true;
    await send(bob.token, ch.id, 'odpal testy regresji');
    await until(() => runs.length === 1);
    await until(async () =>
      (await t.app.inject({ method: 'GET', url: `/api/chat/channels/${ch.id}/messages`, headers: t.bearer(ala.token) })).json().messages.some((m: Message) => m.metadata['runId'] === runs[0]!.runId),
    );
    const more = await send(bob.token, ch.id, 'a jeszcze testy smoke');
    await until(() => steers.length === 1);
    expect(steers[0]).toMatchObject({ runId: runs[0]!.runId, author: { id: bob.id } });
    expect(judgeCalls).toHaveLength(1);
    // Ala's unaddressed message gets her own routing decision and turn on her limit
    await send(ala.token, ch.id, 'u mnie też testy regresji padają');
    await until(() => runs.length === 2);
    expect(steers).toHaveLength(1);
    expect(judgeCalls.map((j) => j.payerUserId)).toEqual([bob.id, ala.id]);
    expect(runs[1]!.options.actingUserId).toBe(ala.id);
    for (const r of runs) r.finish();
    await t.bus.idle();
    await until(async () => (await api<{ message: Message }>('GET', `/messages/${more.id}`, ala.token)).body.message.metadata['agentSteer'] !== undefined);
  });

  it('a batched routed turn may pass: nothing is posted', async () => {
    const ch = await routedChannel('rb-pass');
    reply = '[PASS]';
    const finished = t.bus.waitFor('chat.message.streaming', (p) => p.channelId === ch.id && p.done);
    await send(bob.token, ch.id, 'testy regresji przeszły');
    await send(bob.token, ch.id, 'dzięki wszystkim za testy');
    const done = await finished;
    await t.bus.idle();
    expect(done.text).toBe('');
    expect(runs).toHaveLength(1);
    const messages = (await api<{ messages: Message[] }>('GET', `/channels/${ch.id}/messages`, ala.token)).body.messages;
    expect(messages.every((m) => m.author.kind === 'user')).toBe(true);
    expect((await log(ch))[0]).toMatchObject({ outcome: 'passed' });
  });
  it('a routed turn that passes clears the markers of messages steered into it', async () => {
    const ch = await routedChannel('rb-pass-steer');
    hold = true;
    reply = '[PASS]';
    await send(bob.token, ch.id, 'testy regresji przeszły');
    await until(() => runs.length === 1);
    const getMsg = async (id: string) => (await api<{ message: Message }>('GET', `/messages/${id}`, ala.token)).body.message;
    const msgs = async () => (await api<{ messages: Message[] }>('GET', `/channels/${ch.id}/messages`, ala.token)).body.messages;
    await until(async () => (await msgs()).some((m) => m.metadata['runId'] === runs[0]!.runId));
    const more = await send(bob.token, ch.id, 'i smoke też');
    await until(() => steers.length === 1);
    await until(async () => (await getMsg(more.id)).metadata['agentSteer'] != null);
    const cleared = t.bus.waitFor('chat.message.updated', (p) => p.message.id === more.id && p.message.metadata['agentSteer'] == null);
    runs[0]!.finish();
    await cleared;
    await t.bus.idle();
    expect((await getMsg(more.id)).metadata['agentSteer'] ?? null).toBeNull();
    expect((await msgs()).every((m) => m.author.kind === 'user')).toBe(true);
    expect((await log(ch))[0]).toMatchObject({ outcome: 'passed' });
  });
});
