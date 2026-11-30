import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  choiceAnswerText,
  messageChoices,
  type Agent,
  type AgentRunEvent,
  type AgentRunHandle,
  type AgentRunResult,
  type AgentsService,
  type ChatConversationSummary,
  type Message,
  type RunAgentOptions,
} from '@hive/contracts';
import { createTestApp, type TestApp } from './helpers.ts';
import { buildHiveTools } from '../src/modules/agents/tools.ts';
import { choiceAnswerAgent } from '../src/modules/chat/agent-runner.ts';
import { mentionMarkup } from '../src/modules/chat/mentions.ts';
import type { ChannelSummary } from '../src/modules/chat/types.ts';

/**
 * Choice cards: the hive tool `ask_choices` posts a card into the run's conversation; a person's
 * answer is posted as their reply and starts the agent's next turn on their limit.
 */

let t: TestApp;
let ala: { token: string; id: string };
let bob: { token: string; id: string };
let orgId: string;

const A_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1';
const runs: { agentId: string; options: RunAgentOptions }[] = [];
/** the next run calls ask_choices with this input (then ends without text) */
let nextAsk: Record<string, unknown> | null = null;

function fakeHandle(agentId: string, result: AgentRunResult, events: AgentRunEvent[]): AgentRunHandle {
  const listeners = new Set<(e: AgentRunEvent) => void>();
  let resolve!: (r: AgentRunResult) => void;
  const done = new Promise<AgentRunResult>((r) => (resolve = r));
  setTimeout(() => {
    for (const e of events) for (const l of listeners) l(e);
    resolve(result);
  }, 5);
  return { runId: result.runId, agentId, events: (async function* () {})(), onEvent: (l) => (listeners.add(l), () => listeners.delete(l)), done, cancel: async () => {} };
}

async function api<T = any>(method: string, url: string, token: string, payload?: unknown): Promise<{ status: number; body: T }> {
  const res = await t.app.inject({ method: method as 'GET', url: `/api/chat${url}`, headers: t.bearer(token), ...(payload !== undefined ? { payload: payload as object } : {}) });
  return { status: res.statusCode, body: (res.body ? res.json() : undefined) as T };
}

const messages = async (token: string, channelId: string, conversation?: string) =>
  (await api<{ messages: Message[] }>('GET', `/channels/${channelId}/messages${conversation ? `?conversation=${conversation}` : ''}`, token)).body.messages;

/** wait until `n` agent replies streaming into the channel finished */
function settled(channelId: string, n: number): Promise<void> {
  let seen = 0;
  return new Promise<void>((resolve) => {
    const off = t.bus.on('chat.message.streaming', (p) => {
      if (p.channelId === channelId && p.done && ++seen >= n) {
        off();
        resolve();
      }
    });
  });
}

async function post(token: string, channelId: string, body: string, extra: Record<string, unknown> = {}) {
  const done = settled(channelId, 1);
  const res = await api<{ message: Message }>('POST', `/channels/${channelId}/messages`, token, { body, ...extra });
  expect(res.status).toBe(201);
  await done;
  await t.bus.idle();
  return res.body.message;
}

async function answer(token: string, card: Message, payload: unknown, expectRun = true) {
  const done = expectRun ? settled(card.channelId, 1) : null;
  const res = await api<{ message: Message; reply: Message }>('POST', `/messages/${card.id}/choice`, token, payload);
  if (res.status === 201) {
    await done;
    await t.bus.idle();
  }
  return res;
}

const cardIn = async (token: string, channelId: string, conversation?: string) => (await messages(token, channelId, conversation)).filter((m) => messageChoices(m.metadata)).at(-1)!;

const ASK = { question: 'Which database do we choose?', options: [{ label: 'SQLite', description: 'one file' }, { label: 'Postgres' }, { label: 'No database' }] };

beforeAll(async () => {
  t = await createTestApp({ modules: ['chat'] });
  const a = await t.login('ala@example.com', 'Ala Kowalska');
  const b = await t.login('bob@example.com', 'Bob Nowak');
  ala = { token: a.token, id: a.user.id };
  bob = { token: b.token, id: b.user.id };
  orgId = (await t.identity.listOrgs(ala.id))[0]!.id;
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
    runAgent: async (agentId, options) => {
      runs.push({ agentId, options });
      const runId = crypto.randomUUID();
      const ask = nextAsk;
      nextAsk = null;
      if (ask) {
        // the real hive tool, invoked the way a provider would
        const tools = buildHiveTools({
          services: t.services as never,
          agent: { id: A_ID, name: 'Asystent', orgId, knowledgeScope: { kind: 'org' } },
          orgId,
          actingUserId: options.actingUserId,
          runId,
          context: options.context ?? {},
          requestApproval: async () => ({ status: 'cancelled', approved: false, comment: null, decidedBy: null }),
        });
        const tool = tools.find((x) => x.name === 'ask_choices')!;
        const out = await tool.handler(tool.inputSchema.parse(ask), { orgId, actingUserId: options.actingUserId });
        expect(out.isError).toBeFalsy();
        return fakeHandle(agentId, { runId, status: 'succeeded', result: '', error: null }, []);
      }
      return fakeHandle(agentId, { runId, status: 'succeeded', result: 'Thanks, saved.', error: null }, [{ type: 'message', text: 'Thanks, saved.' }]);
    },
  };
  t.services.provide('agents', agents as AgentsService);
});

beforeEach(() => {
  runs.length = 0;
  nextAsk = null;
});

afterAll(() => t.close());

describe('choice cards', () => {
  it('pure helpers: answer text and the addressed agent', () => {
    const options = [
      { key: 'A' as const, label: 'Yes' },
      { key: 'B' as const, label: 'No' },
    ];
    expect(choiceAnswerText({ options }, ['B'])).toBe('B. No');
    expect(choiceAnswerText({ options }, ['A', 'B'])).toBe('- A. Yes\n- B. No');
    expect(choiceAnswerText({ options }, [], 'Maybe tomorrow')).toBe('Maybe tomorrow');
    expect(choiceAnswerAgent({ author: { kind: 'user', id: 'u' }, metadata: { choiceAnswer: { agentId: 'x' } } })).toBe('x');
    // only people answer cards
    expect(choiceAnswerAgent({ author: { kind: 'agent', id: 'a' }, metadata: { choiceAnswer: { agentId: 'x' } } })).toBeNull();
  });

  it('DM: the card replaces an empty reply, the answer is the person’s reply and starts the next turn', async () => {
    const dm = (await api<{ channel: ChannelSummary }>('POST', '/dms', ala.token, { members: [{ kind: 'agent', id: A_ID }] })).body.channel;
    nextAsk = ASK;
    await post(ala.token, dm.id, 'Plan a database for us');

    const list = await messages(ala.token, dm.id);
    // the empty placeholder of the turn is gone — the card is the agent's answer
    expect(list.map((m) => m.author.kind)).toEqual(['user', 'agent']);
    const card = list[1]!;
    const choices = messageChoices(card.metadata)!;
    expect(choices).toMatchObject({ question: ASK.question, allowOther: true, multiple: false, agentId: A_ID, addressedTo: ala.id, expiresAt: null });
    expect(choices.options.map((o) => `${o.key}:${o.label}`)).toEqual(['A:SQLite', 'B:Postgres', 'C:No database']);
    // readable without the card UI (transcripts, notifications)
    expect(card.body).toContain('**B.** Postgres');

    // not a member of the DM → no access
    expect((await answer(bob.token, card, { keys: ['A'] }, false)).status).toBe(404);
    // validation
    expect((await answer(ala.token, card, { keys: ['A', 'B'] }, false)).status).toBe(400);
    expect((await answer(ala.token, card, { keys: ['F'] }, false)).status).toBe(400);
    expect((await answer(ala.token, card, {}, false)).status).toBe(400);

    runs.length = 0;
    const res = await answer(ala.token, card, { keys: ['B'] });
    expect(res.status).toBe(201);
    expect(res.body.reply).toMatchObject({ author: { kind: 'user', id: ala.id }, body: 'B. Postgres', metadata: { choiceAnswer: { messageId: card.id, agentId: A_ID, keys: ['B'] } } });
    expect(messageChoices(res.body.message.metadata)!.answer).toMatchObject({ userId: ala.id, keys: ['B'], messageId: res.body.reply.id });

    // the reply triggered the agent like a normal reply, on Ala's limit
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ agentId: A_ID, options: { actingUserId: ala.id, context: { chatMessageId: res.body.reply.id } } });
    expect(runs[0]!.options.prompt).toContain('B. Postgres');
    const after = await messages(ala.token, dm.id);
    expect(after.at(-1)!.metadata).toMatchObject({ payerId: ala.id, inReplyTo: res.body.reply.id });

    // first answer wins
    expect((await answer(ala.token, card, { keys: ['A'] }, false)).status).toBe(409);
  });

  it('channel: only the person the agent works for may answer unless the agent asked anyone', async () => {
    const channel = (await api<{ channel: ChannelSummary }>('POST', '/channels', ala.token, { name: 'decyzje' })).body.channel;
    await api('POST', `/channels/${channel.id}/join`, bob.token);
    const at = mentionMarkup('agent', A_ID, 'Asystent');

    nextAsk = { ...ASK, allowOther: false };
    await post(ala.token, channel.id, `${at} which database?`);
    const card = await cardIn(ala.token, channel.id);
    expect(messageChoices(card.metadata)!.addressedTo).toBe(ala.id);
    expect((await answer(bob.token, card, { keys: ['A'] }, false)).status).toBe(403);
    expect((await answer(ala.token, card, { other: 'MySQL' }, false)).status).toBe(400);

    nextAsk = { ...ASK, answerBy: 'anyone', multiple: true };
    await post(ala.token, channel.id, `${at} what else?`);
    const open = await cardIn(ala.token, channel.id);
    expect(messageChoices(open.metadata)).toMatchObject({ addressedTo: null, multiple: true });
    const res = await answer(bob.token, open, { keys: ['C', 'A'], other: 'Redis' });
    expect(res.status).toBe(201);
    expect(res.body.reply.body).toBe('- A. SQLite\n- C. No database\n- Other answer: Redis');
    // the person who answered pays for the next turn, even without mentioning the agent
    expect(runs.at(-1)).toMatchObject({ agentId: A_ID, options: { actingUserId: bob.id } });
  });

  it('expired cards and thread / DM-tab placement', async () => {
    const dm = (await api<{ channel: ChannelSummary }>('POST', '/dms', bob.token, { members: [{ kind: 'agent', id: A_ID }] })).body.channel;
    const tab = (await api<{ conversation: ChatConversationSummary }>('POST', `/channels/${dm.id}/conversations`, bob.token, { title: 'Baza' })).body.conversation;
    nextAsk = ASK;
    await post(bob.token, dm.id, 'question in a tab', { conversationId: tab.id });
    const card = await cardIn(bob.token, dm.id, tab.id);
    expect(card.conversationId).toBe(tab.id);
    expect(await messages(bob.token, dm.id)).toHaveLength(0);
    const res = await answer(bob.token, card, { keys: ['A'] });
    expect(res.body.reply.conversationId).toBe(tab.id);
    expect(runs.at(-1)!.options.context).toMatchObject({ conversationId: tab.id });

    // in a thread: the card and the answer stay in the thread
    const root = (await api<{ message: Message }>('POST', `/channels/${dm.id}/messages`, bob.token, { body: 'thread' })).body.message;
    await t.bus.idle();
    nextAsk = { ...ASK, expiresInMinutes: 1 };
    await post(bob.token, dm.id, 'in the thread', { threadId: root.id });
    const thread = (await api<{ replies: Message[] }>('GET', `/messages/${root.id}/thread`, bob.token)).body.replies;
    const threadCard = thread.find((m) => messageChoices(m.metadata))!;
    expect(threadCard.threadId).toBe(root.id);
    expect(messageChoices(threadCard.metadata)!.expiresAt).not.toBeNull();
    // past its expiry the card is closed
    await t.db`UPDATE chat_messages SET metadata = jsonb_set(metadata, '{choices,expiresAt}', to_jsonb(${new Date(Date.now() - 1000).toISOString()}::text)) WHERE id = ${threadCard.id}`;
    expect((await answer(bob.token, threadCard, { keys: ['A'] }, false)).status).toBe(409);
  });

  it('a run that is not from a conversation cannot post a card', async () => {
    const tools = buildHiveTools({
      services: t.services as never,
      agent: { id: A_ID, name: 'Asystent', orgId, knowledgeScope: { kind: 'org' } },
      orgId,
      actingUserId: ala.id,
      runId: crypto.randomUUID(),
      context: {},
      requestApproval: async () => ({ status: 'cancelled', approved: false, comment: null, decidedBy: null }),
    });
    const tool = tools.find((x) => x.name === 'ask_choices')!;
    expect(tool.readOnly).toBe(true);
    expect(await tool.handler(tool.inputSchema.parse(ASK), { orgId, actingUserId: ala.id })).toMatchObject({ isError: true });
    expect(() => tool.inputSchema.parse({ ...ASK, options: [{ label: 'jedna' }] })).toThrow();
  });
});
