import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { messageChoices, type Agent, type AgentsService, type Decision, type DecisionOutcome, type HiveNotification, type Message } from '@hive/contracts';
import type { EventMeta } from '../src/sdk.ts';
import { createTestApp, type TestApp } from './helpers.ts';
import { buildHiveTools } from '../src/modules/agents/tools.ts';
import { chatChoicesDashboard } from '../src/modules/chat/decision-dashboard.ts';
import type { Chat } from '../src/modules/chat/service.ts';
import type { ChannelSummary } from '../src/modules/chat/types.ts';

/**
 * PLQ-432 — decision requests: the hive tool `request_decision` blocks until a person answers the
 * card (or the time runs out); scripts ask through `/api/chat/decisions` with a decision token.
 * One table for both, first answer wins, the card answer posts no reply and starts no agent turn.
 */

let t: TestApp;
let ala: { token: string; id: string };
let bob: { token: string; id: string };
let orgId: string;
let chat: Chat;

const A_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaad1';
let runs = 0;
const notifications: { to: string[]; n: HiveNotification }[] = [];

function audienceUsers(meta: EventMeta): string[] {
  const list = Array.isArray(meta.audience) ? meta.audience : meta.audience ? [meta.audience] : [];
  return list.flatMap((a) => ('users' in a ? a.users : []));
}

async function api<T = any>(method: string, url: string, token: string | null, payload?: unknown): Promise<{ status: number; body: T }> {
  const res = await t.app.inject({
    method: method as 'GET',
    url: `/api/chat${url}`,
    headers: token ? t.bearer(token) : {},
    ...(payload !== undefined ? { payload: payload as object } : {}),
  });
  return { status: res.statusCode, body: (res.body ? res.json() : undefined) as T };
}

const messages = async (token: string, channelId: string) => (await api<{ messages: Message[] }>('GET', `/channels/${channelId}/messages`, token)).body.messages;

async function until<T>(fn: () => Promise<T | null | undefined>, ms = 3000): Promise<T> {
  const end = Date.now() + ms;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > end) throw new Error('timed out waiting');
    await new Promise((r) => setTimeout(r, 20));
  }
}

const cardFor = (token: string, channelId: string, decisionId: string) => until(async () => (await messages(token, channelId)).find((m) => m.metadata['decisionId'] === decisionId));

function agentTools(channelId: string | undefined, signal?: AbortSignal) {
  const tools = buildHiveTools({
    services: t.services as never,
    agent: { id: A_ID, name: 'Asystent', orgId, knowledgeScope: { kind: 'org' } },
    orgId,
    actingUserId: ala.id,
    runId: crypto.randomUUID(),
    context: channelId ? { channelId } : {},
    requestApproval: async () => ({ status: 'cancelled', approved: false, comment: null, decidedBy: null }),
  });
  const tool = tools.find((x) => x.name === 'request_decision')!;
  return (input: unknown) => tool.handler(tool.inputSchema.parse(input), { orgId, actingUserId: ala.id, ...(signal ? { signal } : {}) });
}

async function newToken(token: string, body: Record<string, unknown> = {}): Promise<string> {
  const res = await api<{ token: string }>('POST', '/decision-tokens', token, { name: 'CI', ...body });
  expect(res.status).toBe(201);
  return res.body.token;
}

beforeAll(async () => {
  t = await createTestApp({ modules: ['chat'] });
  const a = await t.login('ala@decisions.test', 'Ala Kowalska');
  const b = await t.login('bob@decisions.test', 'Bob Nowak');
  ala = { token: a.token, id: a.user.id };
  bob = { token: b.token, id: b.user.id };
  orgId = (await t.identity.listOrgs(ala.id))[0]!.id;
  chat = t.services.optional('chat') as unknown as Chat;
  const now = new Date().toISOString();
  const agent = {
    id: A_ID,
    orgId,
    slug: 'asystent',
    name: 'Asystent',
    avatar: null,
    role: '',
    description: '',
    persona: '',
    instructions: '',
    model: 'sonnet',
    provider: 'claude',
    skills: [],
    apps: [],
    permissions: 'read_only',
    knowledgeScope: { kind: 'org' },
    authorId: null,
    version: '1.0.0',
    source: 'custom',
    status: 'idle',
    createdAt: now,
    updatedAt: now,
  } as unknown as Agent;
  const agents: Partial<AgentsService> = {
    getAgent: async (id) => (id === A_ID ? agent : null),
    listAgents: async () => [agent],
    getAgentBySlug: async (_o, slug) => (slug === 'asystent' ? agent : null),
    runAgent: async () => {
      runs++;
      throw new Error('no agent turn expected');
    },
  };
  t.services.provide('agents', agents as AgentsService);
  t.bus.on('notification', (p, meta) => void notifications.push({ to: audienceUsers(meta), n: p.notification }));
});

beforeEach(() => {
  runs = 0;
  notifications.length = 0;
});

afterAll(() => t.close());

describe('request_decision (hive tool)', () => {
  it('blocks until the person answers, returns the answer; first answer wins and nothing starts a turn', async () => {
    const dm = (await api<{ channel: ChannelSummary }>('POST', '/dms', ala.token, { members: [{ kind: 'agent', id: A_ID }] })).body.channel;
    let settled = false;
    const pending = agentTools(dm.id)({
      question: 'Which database do we choose?',
      options: [{ label: 'SQLite' }, { label: 'Postgres', recommended: true }],
      context: '**Postgres** needs a container.',
      timeout: '10m',
    }).then((r) => ((settled = true), r));

    const card = await until(async () => (await messages(ala.token, dm.id)).find((m) => messageChoices(m.metadata)?.question === 'Which database do we choose?'));
    const choices = messageChoices(card.metadata)!;
    // the 1:1 DM's person is the default addressee; the card renders like any choice card
    expect(choices).toMatchObject({ agentId: A_ID, addressedTo: ala.id, multiple: false, allowOther: false, decision: { via: 'agent', context: '**Postgres** needs a container.' } });
    expect(choices.options).toEqual([
      { key: 'A', label: 'SQLite' },
      { key: 'B', label: 'Postgres', recommended: true },
    ]);
    // the waiting sound: an `approval` notification for the addressee, even in a DM
    // (the notification follows the card's creation — wait for it)
    const heard = await until(async () => notifications.find((x) => x.to.includes(ala.id))?.n);
    expect(heard).toMatchObject({ kind: 'approval', title: 'Asystent is waiting for your decision' });
    expect(settled).toBe(false);

    // not a member of the DM → no access
    expect((await api('POST', `/messages/${card.id}/choice`, bob.token, { keys: ['A'] })).status).toBe(404);
    expect((await api('POST', `/messages/${card.id}/choice`, ala.token, { keys: ['A', 'B'] })).status).toBe(400);
    const res = await api<{ message: Message; reply: Message | null }>('POST', `/messages/${card.id}/choice`, ala.token, { keys: ['B'] });
    expect(res.status).toBe(201);
    expect(res.body.reply).toBeNull();
    expect(messageChoices(res.body.message.metadata)!.answer).toMatchObject({ userId: ala.id, keys: ['B'] });

    const out = await pending;
    expect(out.isError).toBeFalsy();
    expect(out.content).toMatchObject({ status: 'answered', choice: 'Postgres', key: 'B', text: null, answered_by: { id: ala.id, name: 'Ala Kowalska' } } satisfies Partial<DecisionOutcome>);

    // idempotent: the second answer is refused and says who answered
    const again = await api<{ error: { message: string; details: { answeredBy: { id: string } } } }>('POST', `/messages/${card.id}/choice`, ala.token, { keys: ['A'] });
    expect(again.status).toBe(409);
    expect(again.body.error.details.answeredBy.id).toBe(ala.id);
    await t.bus.idle();
    expect(runs).toBe(0);
    // no reply message was posted
    expect((await messages(ala.token, dm.id)).filter((m) => m.author.kind === 'user')).toHaveLength(0);
  });

  it('times out with `timed_out`; the card then refuses answers', async () => {
    const dm = (await api<{ channel: ChannelSummary }>('POST', '/dms', ala.token, { members: [{ kind: 'agent', id: A_ID }] })).body.channel;
    const decision = await chat.decisions.request({
      orgId,
      asker: { kind: 'agent', id: A_ID, onBehalfOf: ala.id, runId: null },
      channelId: dm.id,
      addressee: null,
      question: 'Will you make it?',
      options: [],
      allowFreeText: false,
      expiresAt: new Date(Date.now() + 400),
    });
    expect(decision.options.map((o) => o.label)).toEqual(['Yes', 'No']);
    const done = await chat.decisions.wait(decision.id, { timeoutMs: 5000 });
    expect(done.status).toBe('expired');
    const card = await cardFor(ala.token, dm.id, decision.id);
    const late = await api<{ error: { message: string } }>('POST', `/messages/${card.id}/choice`, ala.token, { keys: ['A'] });
    expect(late.status).toBe(409);
    expect(late.body.error.message).toBe('The time to answer is over');
  });

  it('a stopped run withdraws its question', async () => {
    const abort = new AbortController();
    const dm = (await api<{ channel: ChannelSummary }>('POST', '/dms', ala.token, { members: [{ kind: 'agent', id: A_ID }] })).body.channel;
    const pending = agentTools(dm.id, abort.signal)({ question: 'Continue?' });
    const card = await until(async () => (await messages(ala.token, dm.id)).find((m) => messageChoices(m.metadata)?.question === 'Continue?'));
    abort.abort();
    expect((await pending).isError).toBe(true);
    const after = await until(async () => {
      const m = (await messages(ala.token, dm.id)).find((x) => x.id === card.id);
      return messageChoices(m?.metadata)?.decision?.cancelled ? m : null;
    });
    expect(after).toBeTruthy();
    expect((await api('POST', `/messages/${card.id}/choice`, ala.token, { keys: ['A'] })).status).toBe(409);
  });
});

describe('/api/chat/decisions (hive ask)', () => {
  it('asks with a decision token, long-polls the answer, keys make retries idempotent', async () => {
    const channel = (await api<{ channel: ChannelSummary }>('POST', '/channels', ala.token, { name: 'rollouts', members: [{ kind: 'user', id: bob.id }] })).body.channel;
    const token = await newToken(ala.token);
    const body = { question: 'Run the migration on prod?', channel: '#rollouts', to: '@bob', key: 'deploy-42', timeoutSeconds: 600 };
    const created = await api<{ decision: Decision }>('POST', '/decisions', token, body);
    expect(created.status).toBe(201);
    expect(created.body.decision).toMatchObject({ status: 'pending', channelId: channel.id, addressedTo: { id: bob.id }, askedBy: { kind: 'user', id: ala.id }, via: 'token' });
    // a retry with the same key is the same decision
    const retry = await api<{ decision: Decision }>('POST', '/decisions', token, body);
    expect(retry.body.decision.id).toBe(created.body.decision.id);
    // the addressee hears it although nobody mentioned them on the channel (the PLQ-432 sound gap)
    await t.bus.idle();
    expect(notifications.filter((x) => x.to.includes(bob.id)).map((x) => x.n.kind)).toEqual(['approval']);

    const id = created.body.decision.id;
    // Pulpit / Skrzynka: an open decision for Bob, nothing for Ala
    const board = chatChoicesDashboard(t.db, chat);
    const forBob = await board.collect({ orgId, userId: bob.id, role: 'member', projectId: null } as never);
    expect(forBob.decisions?.find((d) => d.ref['decisionId'] === id)).toMatchObject({
      kind: 'choice',
      title: 'Ala Kowalska is waiting for your decision in #rollouts',
      detail: 'Run the migration on prod?',
    });
    expect((await board.collect({ orgId, userId: ala.id, role: 'member', projectId: null } as never)).decisions?.some((d) => d.ref['decisionId'] === id)).toBe(false);
    const poll = api<{ decision: Decision }>('GET', `/decisions/${id}?wait=10`, token);
    const card = await cardFor(bob.token, channel.id, id);
    expect(card.author).toEqual({ kind: 'user', id: ala.id });
    expect(messageChoices(card.metadata)!.decision).toMatchObject({ via: 'token', tokenName: 'CI' });
    // addressed to Bob: Ala can't answer her own question for him
    expect((await api('POST', `/messages/${card.id}/choice`, ala.token, { keys: ['A'] })).status).toBe(403);
    expect((await api('POST', `/messages/${card.id}/choice`, bob.token, { keys: ['A'] })).status).toBe(201);
    const answered = await poll;
    expect(answered.status).toBe(200);
    expect(answered.body.decision).toMatchObject({ status: 'answered', answer: { key: 'A', label: 'Yes', answeredBy: { id: bob.id, name: 'Bob Nowak' } } });
    // answered: it leaves Pulpit / Skrzynka
    expect((await board.collect({ orgId, userId: bob.id, role: 'member', projectId: null } as never)).decisions?.some((d) => d.ref['decisionId'] === id)).toBe(false);
    await t.bus.idle();
    expect(runs).toBe(0);
  });

  it('first answer wins when anyone on the channel may answer', async () => {
    const channel = (await api<{ channel: ChannelSummary }>('POST', '/channels', ala.token, { name: 'wybory', members: [{ kind: 'user', id: bob.id }] })).body.channel;
    const token = await newToken(ala.token, { channelId: channel.id });
    const created = await api<{ decision: Decision }>('POST', '/decisions', token, { question: 'Who leads?', options: [{ label: 'Ala' }, { label: 'Bob' }] });
    expect(created.body.decision).toMatchObject({ channelId: channel.id, addressedTo: null });
    const card = await cardFor(ala.token, channel.id, created.body.decision.id);
    const [x, y] = await Promise.all([api('POST', `/messages/${card.id}/choice`, ala.token, { keys: ['A'] }), api('POST', `/messages/${card.id}/choice`, bob.token, { keys: ['B'] })]);
    expect([x.status, y.status].sort()).toEqual([201, 409]);
    const final = await api<{ decision: Decision }>('GET', `/decisions/${created.body.decision.id}`, token);
    expect(final.body.decision.status).toBe('answered');
    expect([ala.id, bob.id]).toContain(final.body.decision.answer!.answeredBy.id);
  });

  it('scopes: the token only asks — in its channel, as its owner — and dies when revoked', async () => {
    const own = (await api<{ channel: ChannelSummary }>('POST', '/channels', ala.token, { name: 'only-here' })).body.channel;
    await api('POST', '/channels', ala.token, { name: 'elsewhere' });
    const token = await newToken(ala.token, { channelId: own.id });
    // a session token is not a decision token, and a decision token is not a session
    expect((await api('POST', '/decisions', ala.token, { question: 'X?' })).status).toBe(401);
    expect((await api('GET', '/channels', token)).status).toBe(401);
    expect((await api('POST', '/decisions', null, { question: 'X?' })).status).toBe(401);
    // bound to its channel
    expect((await api('POST', '/decisions', token, { question: 'X?', channel: '#elsewhere' })).status).toBe(403);
    // someone else's decisions are invisible
    const bobToken = await newToken(bob.token);
    const asked = await api<{ decision: Decision }>('POST', '/decisions', token, { question: 'Only mine?' });
    expect(asked.status).toBe(201);
    expect((await api('GET', `/decisions/${asked.body.decision.id}`, bobToken)).status).toBe(404);
    // validation: one option is not a choice
    expect((await api('POST', '/decisions', token, { question: 'X?', options: [{ label: 'A' }] })).status).toBe(400);
    // without a channel or a person there is nowhere to ask
    expect((await api('POST', '/decisions', bobToken, { question: 'Where?' })).status).toBe(400);
    // the list shows it, revoking kills it
    const list = await api<{ tokens: { id: string; channelName: string | null }[] }>('GET', '/decision-tokens', ala.token);
    const mine = list.body.tokens.find((x) => x.channelName === 'only-here')!;
    expect((await api('DELETE', `/decision-tokens/${mine.id}`, bob.token)).status).toBe(404);
    expect((await api('DELETE', `/decision-tokens/${mine.id}`, ala.token)).status).toBe(200);
    expect((await api('POST', '/decisions', token, { question: 'X?' })).status).toBe(401);
  });

  it('agent choice cards addressed to a person on a channel play the waiting sound without a mention', async () => {
    const channel = (await api<{ channel: ChannelSummary }>('POST', '/channels', ala.token, { name: 'karta', members: [{ kind: 'user', id: bob.id }] })).body.channel;
    const tools = buildHiveTools({
      services: t.services as never,
      agent: { id: A_ID, name: 'Asystent', orgId, knowledgeScope: { kind: 'org' } },
      orgId,
      actingUserId: bob.id,
      runId: crypto.randomUUID(),
      context: { channelId: channel.id },
      requestApproval: async () => ({ status: 'cancelled', approved: false, comment: null, decidedBy: null }),
    });
    const ask = tools.find((x) => x.name === 'ask_choices')!;
    await ask.handler(ask.inputSchema.parse({ question: 'Which option?', options: [{ label: 'A' }, { label: 'B' }] }), { orgId, actingUserId: bob.id });
    await t.bus.idle();
    expect(notifications.filter((x) => x.to.includes(bob.id)).map((x) => x.n.kind)).toEqual(['approval']);
    // Ala is a member at the default "mentions" level: she hears nothing
    expect(notifications.filter((x) => x.to.includes(ala.id))).toHaveLength(0);
  });
});
