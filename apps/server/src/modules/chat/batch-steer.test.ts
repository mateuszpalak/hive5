import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { Agent, AgentRunEvent, AgentRunHandle, AgentRunResult, AgentsService, Message, RunAgentOptions } from '@hive/contracts';
import { HttpError } from '../../core/errors.ts';
import { createTestApp, type TestApp } from '../../../test/helpers.ts';
import { loadConfig } from '../../core/config.ts';
import { batchDelay, batchWindow, buildAgentPrompt, steerText, turnKey } from './agent-runner.ts';
import { mentionMarkup } from './mentions.ts';
import type { ChannelSummary } from './types.ts';

/**
 * Idea F4: a burst of messages to an agent is answered by one turn (after a short quiet window),
 * and a message written while the agent's turn runs is steered into it, or, when that run cannot
 * take it (in-process SDK runs), queued for the next turn with a visible marker.
 */

// generous: the whole server suite runs in parallel and requests get slow
const WINDOW_MS = 1000;

let t: TestApp;
let ala: { token: string; id: string };
let bob: { token: string; id: string };
let orgId: string;

const AGENT_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaf4';
const runs: { agentId: string; options: RunAgentOptions; runId: string; finish: () => void }[] = [];
const steers: { runId: string; text: string; author: { id: string; name: string } }[] = [];
/** null = steering works; otherwise steerRun throws this (SDK fallback) */
let steerError: Error | null = null;
/** runs finish on their own after 5 ms unless held (then `finish()` ends them) */
let hold = false;

function handle(agentId: string, runId: string): { handle: AgentRunHandle; finish: () => void } {
  const listeners = new Set<(e: AgentRunEvent) => void>();
  let resolve!: (r: AgentRunResult) => void;
  const done = new Promise<AgentRunResult>((r) => (resolve = r));
  const finish = () => {
    for (const l of listeners) l({ type: 'message', text: 'Reply' });
    resolve({ runId, status: 'succeeded', result: 'Reply', error: null });
  };
  if (!hold) setTimeout(finish, 5);
  return {
    handle: { runId, agentId, events: (async function* () {})(), onEvent: (l) => (listeners.add(l), () => listeners.delete(l)), done, cancel: async () => {} },
    finish,
  };
}

async function api<T = any>(method: string, url: string, token: string, payload?: unknown): Promise<{ status: number; body: T }> {
  const res = await t.app.inject({ method: method as 'GET', url: `/api/chat${url}`, headers: t.bearer(token), ...(payload !== undefined ? { payload: payload as object } : {}) });
  return { status: res.statusCode, body: (res.body ? res.json() : undefined) as T };
}

const send = async (token: string, channelId: string, body: string, extra: Record<string, unknown> = {}) =>
  (await api<{ message: Message }>('POST', `/channels/${channelId}/messages`, token, { body, ...extra })).body.message;
const getMessage = async (id: string) => (await api<{ message: Message }>('GET', `/messages/${id}`, ala.token)).body.message;
const until = async (cond: () => boolean | Promise<boolean>, ms = 3000) => {
  const end = Date.now() + ms;
  while (!(await cond())) {
    if (Date.now() > end) throw new Error('timeout');
    await new Promise((r) => setTimeout(r, 10));
  }
};

beforeAll(async () => {
  t = await createTestApp({ modules: ['chat'], env: { HIVE_CHAT_BATCH_MS: String(WINDOW_MS) } });
  const a = await t.login('ala@example.com', 'Ala Kowalska');
  const b = await t.login('bob@example.com', 'Bob Nowak');
  ala = { token: a.token, id: a.user.id };
  bob = { token: b.token, id: b.user.id };
  orgId = (await t.identity.listOrgs(ala.id))[0]!.id;
  const agent = { id: AGENT_ID, orgId, slug: 'pomocnik', name: 'Pomocnik', provider: 'claude', model: 'sonnet' } as Agent;
  const agents: Partial<AgentsService> = {
    getAgent: async (id) => (id === AGENT_ID ? agent : null),
    listAgents: async () => [agent],
    getAgentBySlug: async (_o, slug) => (slug === agent.slug ? agent : null),
    runAgent: async (agentId, options) => {
      const runId = crypto.randomUUID();
      const h = handle(agentId, runId);
      runs.push({ agentId, options, runId, finish: h.finish });
      return h.handle;
    },
    steerRun: async (runId, text, author) => {
      if (steerError) throw steerError;
      steers.push({ runId, text, author });
    },
  };
  t.services.provide('agents', agents as AgentsService);
});

afterAll(() => t.close());

beforeEach(() => {
  runs.length = 0;
  steers.length = 0;
  steerError = null;
  hold = false;
});

const dmWithAgent = async () => (await api<{ channel: ChannelSummary }>('POST', '/dms', ala.token, { members: [{ kind: 'agent', id: AGENT_ID }] })).body.channel;

describe('batching a burst of messages (F4)', () => {
  it('answers three quick DMs in one turn, on the sender’s limit, with a waiting indicator', async () => {
    const dm = await dmWithAgent();
    const waiting: (string | null)[] = [];
    const off = t.bus.on('chat.agent.batching', (p) => void (p.channelId === dm.id && waiting.push(p.until)));
    const finished = t.bus.waitFor('chat.message.streaming', (p) => p.channelId === dm.id && p.done);
    const m1 = await send(ala.token, dm.id, 'Hi');
    const m2 = await send(ala.token, dm.id, 'I have a question about the deploy');
    const m3 = await send(ala.token, dm.id, 'and about migrations');
    const done = await finished;
    off();
    await t.bus.idle();
    expect(runs).toHaveLength(1);
    expect(runs[0]!.options.actingUserId).toBe(ala.id);
    const prompt = runs[0]!.options.prompt;
    expect(prompt).toContain('several messages one after another');
    expect(prompt).toMatch(/1\. Hi\n2\. I have a question about the deploy\n3\. and about migrations/);
    const reply = await getMessage(done.messageId);
    expect(reply.metadata).toMatchObject({ inReplyTo: m3.id, batchedIds: [m1.id, m2.id, m3.id], payerId: ala.id });
    // "… is waiting for the rest…" while collecting, cleared when the turn starts
    expect(waiting.filter(Boolean).length).toBeGreaterThanOrEqual(3);
    expect(waiting.at(-1)).toBeNull();
  });

  it('in a channel "and also…" without a mention joins the burst; other people do not', async () => {
    const ch = (await api<{ channel: ChannelSummary }>('POST', '/channels', ala.token, { name: 'f4-channel' })).body.channel;
    await api('POST', `/channels/${ch.id}/join`, bob.token);
    const finished = t.bus.waitFor('chat.message.streaming', (p) => p.channelId === ch.id && p.done);
    await send(ala.token, ch.id, `${mentionMarkup('agent', AGENT_ID, 'Pomocnik')} check the build`);
    await send(bob.token, ch.id, 'works for me');
    await send(ala.token, ch.id, 'and also e2e tests');
    await finished;
    await t.bus.idle();
    expect(runs).toHaveLength(1);
    expect(runs[0]!.options.prompt).toMatch(/1\. @Pomocnik check the build\n2\. and also e2e tests/);
    expect(runs[0]!.options.prompt).not.toMatch(/\d\. works for me/);
  });

  it('two people writing to the agent get separate turns, each on their own limit', async () => {
    const ch = (await api<{ channel: ChannelSummary }>('POST', '/channels', ala.token, { name: 'f4-two-people' })).body.channel;
    await api('POST', `/channels/${ch.id}/join`, bob.token);
    let seen = 0;
    const both = new Promise<void>((resolve) => {
      const off: () => void = t.bus.on('chat.message.streaming', (p) => {
        if (p.channelId === ch.id && p.done && ++seen === 2) {
          off();
          resolve();
        }
      });
    });
    await send(ala.token, ch.id, `${mentionMarkup('agent', AGENT_ID, 'Pomocnik')} plan?`);
    await send(bob.token, ch.id, `${mentionMarkup('agent', AGENT_ID, 'Pomocnik')} status?`);
    await both;
    await t.bus.idle();
    expect(runs.map((r) => r.options.actingUserId).sort()).toEqual([ala.id, bob.id].sort());
  });
});

describe('steering a turn in progress (F4)', () => {
  it('a message written while the agent works goes into that run and is marked', async () => {
    hold = true;
    const dm = await dmWithAgent();
    const started = t.bus.waitFor('chat.agent.activity', (p) => p.channelId === dm.id && Boolean(p.runId));
    await send(ala.token, dm.id, 'Prepare a report');
    const { messageId: replyId, runId } = await started;
    const extra = await send(ala.token, dm.id, 'include the costs too');
    await until(() => steers.length === 1);
    expect(steers[0]).toMatchObject({ runId, author: { id: ala.id, name: 'Ala Kowalska' } });
    expect(steers[0]!.text).toContain('include the costs too');
    await until(async () => (await getMessage(extra.id)).metadata['agentSteer'] != null);
    expect((await getMessage(extra.id)).metadata['agentSteer']).toEqual({ agentId: AGENT_ID, replyId, state: 'steered' });
    const finished = t.bus.waitFor('chat.message.streaming', (p) => p.messageId === replyId && p.done);
    runs[0]!.finish();
    await finished;
    await new Promise((r) => setTimeout(r, WINDOW_MS + 200));
    await t.bus.idle();
    // steered, not a second turn
    expect(runs).toHaveLength(1);
  });

  it('a run that cannot be steered (SDK fallback) answers the message in the next turn', async () => {
    hold = true;
    steerError = new HttpError(409, 'not_steerable', 'The run on the server does not support steering during a turn');
    const dm = await dmWithAgent();
    const started = t.bus.waitFor('chat.agent.activity', (p) => p.channelId === dm.id && Boolean(p.runId));
    await send(ala.token, dm.id, 'Prepare a report');
    const { messageId: replyId } = await started;
    const extra = await send(ala.token, dm.id, 'and add a chart');
    await until(async () => (await getMessage(extra.id)).metadata['agentSteer'] != null);
    expect((await getMessage(extra.id)).metadata['agentSteer']).toEqual({ agentId: AGENT_ID, replyId, state: 'queued' });
    hold = false;
    const next = t.bus.waitFor('chat.message.streaming', (p) => p.channelId === dm.id && p.done && p.messageId !== replyId);
    runs[0]!.finish();
    await next;
    await t.bus.idle();
    expect(runs).toHaveLength(2);
    expect(runs[1]!.options.prompt).toContain('and add a chart');
    expect(runs[1]!.options.actingUserId).toBe(ala.id);
    // the queued turn started: the marker is gone
    expect((await getMessage(extra.id)).metadata['agentSteer']).toBeNull();
  });

  it('"Stop" drops what was queued for the stopped turn', async () => {
    hold = true;
    steerError = new HttpError(409, 'not_steerable', 'no');
    const dm = await dmWithAgent();
    const started = t.bus.waitFor('chat.agent.activity', (p) => p.channelId === dm.id && Boolean(p.runId));
    await send(ala.token, dm.id, 'Long task');
    const { messageId: replyId } = await started;
    const extra = await send(ala.token, dm.id, 'this too');
    await until(async () => (await getMessage(extra.id)).metadata['agentSteer'] != null);
    const finished = t.bus.waitFor('chat.message.streaming', (p) => p.messageId === replyId && p.done);
    const res = await api<{ cancelled: boolean }>('POST', `/messages/${replyId}/cancel`, ala.token);
    expect(res.body.cancelled).toBe(true);
    runs[0]!.finish();
    await finished;
    await until(async () => (await getMessage(extra.id)).metadata['agentSteer'] === null);
    await new Promise((r) => setTimeout(r, WINDOW_MS + 200));
    expect(runs).toHaveLength(1);
  });

  it('another person’s message is not steered into someone else’s paid turn', async () => {
    hold = true;
    const ch = (await api<{ channel: ChannelSummary }>('POST', '/channels', ala.token, { name: 'f4-cudzy' })).body.channel;
    await api('POST', `/channels/${ch.id}/join`, bob.token);
    const started = t.bus.waitFor('chat.agent.activity', (p) => p.channelId === ch.id && Boolean(p.runId));
    await send(ala.token, ch.id, `${mentionMarkup('agent', AGENT_ID, 'Pomocnik')} raport`);
    const { messageId: alasReply } = await started;
    hold = false;
    const bobs = t.bus.waitFor('chat.message.streaming', (p) => p.channelId === ch.id && p.done);
    await send(bob.token, ch.id, `${mentionMarkup('agent', AGENT_ID, 'Pomocnik')} and mine?`);
    await bobs;
    expect(steers).toHaveLength(0);
    expect(runs.at(-1)!.options.actingUserId).toBe(bob.id);
    const alas = t.bus.waitFor('chat.message.streaming', (p) => p.messageId === alasReply && p.done);
    runs[0]!.finish();
    await alas;
    await t.bus.idle();
  });
});

describe('F4 helpers', () => {
  it('waits the window, shorter after a question, never past four windows', () => {
    expect(batchDelay('do it', 0, 2000)).toBe(2000);
    expect(batchDelay('@[A](agent:x) does it work?', 0, 2000)).toBe(600);
    expect(batchDelay('dalej', 7000, 2000)).toBe(1000);
    expect(batchDelay('dalej', 9000, 2000)).toBe(0);
    expect(batchDelay('cokolwiek', 0, 0)).toBe(0);
  });

  it('reads HIVE_CHAT_BATCH_MS (off by default in tests)', () => {
    const window = (env: Record<string, string>, isTest: boolean) => batchWindow(loadConfig(env).modules.chatBatchMs, isTest);
    expect(window({}, false)).toBe(2000);
    expect(window({}, true)).toBe(0);
    expect(window({ HIVE_CHAT_BATCH_MS: '' }, false)).toBe(2000);
    expect(window({ HIVE_CHAT_BATCH_MS: 'abc' }, true)).toBe(0);
    expect(window({ HIVE_CHAT_BATCH_MS: '0' }, false)).toBe(0);
    expect(window({ HIVE_CHAT_BATCH_MS: '2500' }, true)).toBe(2500);
    expect(window({ HIVE_CHAT_BATCH_MS: '99999' }, true)).toBe(30_000);
  });

  it('keys a turn by agent, conversation (DM tab / thread) and person', () => {
    const base = { channelId: 'c', threadId: null, conversationId: null };
    expect(turnKey('a', base, 'u')).not.toBe(turnKey('a', { ...base, conversationId: 'tab' }, 'u'));
    expect(turnKey('a', base, 'u')).not.toBe(turnKey('a', { ...base, threadId: 'root' }, 'u'));
    expect(turnKey('a', base, 'u')).not.toBe(turnKey('a', base, 'v'));
  });

  it('prompt of a single message is unchanged; a steer names the author', () => {
    const p = buildAgentPrompt({ agentName: 'A', where: 'direct message', transcript: '', trigger: { authorName: 'Ala', body: 'hey' }, inThread: false });
    expect(p).toContain('Answer the latest message from Ala:\n\nhey');
    expect(steerText('Ala', 'and costs')).toMatch(/^Ala added in the chat[\s\S]*and costs/);
  });
});
