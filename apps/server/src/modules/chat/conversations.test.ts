import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type {
  Agent,
  AgentRunEvent,
  AgentRunHandle,
  AgentRunResult,
  AgentsService,
  ChatConversationSummary,
  HiveEventMap,
  Message,
  RunAgentOptions,
} from '@hive/contracts';
import { createTestApp, type TestApp } from '../../../test/helpers.ts';
import type { EventMeta } from '../../sdk.ts';
import { chatConversationKey } from './agent-runner.ts';
import { autoTitle, type ConversationList } from './conversations.ts';
import { mentionMarkup } from './mentions.ts';
import type { ChannelSummary } from './types.ts';

/** PLQ-407: tabs in private conversations. */

describe('autoTitle', () => {
  it('takes the first readable line, without markup, cut on a word', () => {
    expect(autoTitle('Plan wdrożenia na piątek')).toBe('Plan wdrożenia na piątek');
    expect(autoTitle('\n\n## Ustalenia z  **retro**\nreszta')).toBe('Ustalenia z retro');
    expect(autoTitle(`${mentionMarkup('agent', 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', 'Reviewer')} sprawdź [PR](https://x.y/1)?`)).toBe('@Reviewer sprawdź PR');
    expect(autoTitle('```\ncode only\n```')).toBe('');
    expect(autoTitle('')).toBe('');
    const long = autoTitle('Czy możesz przygotować podsumowanie wszystkich zmian z ostatniego sprintu dla zarządu');
    expect(long.endsWith('…')).toBe(true);
    expect(long.length).toBeLessThanOrEqual(49);
    expect(long).toBe('Czy możesz przygotować podsumowanie wszystkich…');
  });
});

let t: TestApp;
let ala: { token: string; id: string };
let bob: { token: string; id: string };
let cid: { token: string; id: string };
let orgId: string;

const AGENT_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const runs: { agentId: string; options: RunAgentOptions }[] = [];
type Notification = HiveEventMap['notification']['notification'];
const notifications: { to: string[]; n: Notification }[] = [];

function audienceUsers(meta: EventMeta): string[] {
  const list = Array.isArray(meta.audience) ? meta.audience : meta.audience ? [meta.audience] : [];
  return list.flatMap((a) => ('users' in a ? a.users : []));
}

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

async function post(token: string, channelId: string, body: string, extra: Record<string, unknown> = {}): Promise<Message> {
  const res = await api<{ message: Message }>('POST', `/channels/${channelId}/messages`, token, { body, ...extra });
  expect(res.status).toBe(201);
  return res.body.message;
}

async function newTab(token: string, channelId: string, title?: string): Promise<ChatConversationSummary> {
  const res = await api<{ conversation: ChatConversationSummary }>('POST', `/channels/${channelId}/conversations`, token, title ? { title } : {});
  expect(res.status).toBe(201);
  return res.body.conversation;
}

const tabs = async (token: string, channelId: string) => (await api<ConversationList>('GET', `/channels/${channelId}/conversations`, token)).body;
const summary = async (token: string, channelId: string) => (await api<{ channel: ChannelSummary }>('GET', `/channels/${channelId}`, token)).body.channel;
const messages = async (token: string, channelId: string, conversation?: string) =>
  (await api<{ messages: Message[] }>('GET', `/channels/${channelId}/messages${conversation ? `?conversation=${conversation}` : ''}`, token)).body.messages;

beforeAll(async () => {
  t = await createTestApp({ modules: ['chat'] });
  const a = await t.login('ala@example.com', 'Ala Kowalska');
  const b = await t.login('bob@example.com', 'Bob Nowak');
  const c = await t.login('cid@example.com', 'Cyprian Wiśniewski');
  ala = { token: a.token, id: a.user.id };
  bob = { token: b.token, id: b.user.id };
  cid = { token: c.token, id: c.user.id };
  orgId = (await t.identity.listOrgs(ala.id))[0]!.id;
  const now = new Date().toISOString();
  const agent = {
    id: AGENT_ID,
    orgId,
    slug: 'helper',
    name: 'Helper',
    avatar: null,
    role: 'Pomocnik',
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
    getAgent: async (id) => (id === AGENT_ID ? agent : null),
    listAgents: async () => [agent],
    getAgentBySlug: async (_o, slug) => (slug === agent.slug ? agent : null),
    runAgent: async (agentId, options) => {
      runs.push({ agentId, options });
      const text = `Odpowiedź ${runs.length}`;
      return fakeHandle(agentId, { runId: crypto.randomUUID(), status: 'succeeded', result: text, error: null }, [{ type: 'message', text }]);
    },
  };
  t.services.provide('agents', agents as AgentsService);
  t.bus.on('notification', (p, meta) => void notifications.push({ to: audienceUsers(meta), n: p.notification }));
});

afterAll(() => t.close());

describe('conversation tabs in DMs', () => {
  let dm: ChannelSummary;

  beforeAll(async () => {
    dm = (await api<{ channel: ChannelSummary }>('POST', '/dms', ala.token, { members: [{ kind: 'user', id: bob.id }] })).body.channel;
  });

  it('keeps the existing history in the main tab and separates new tabs', async () => {
    const old = await post(ala.token, dm.id, 'Stara historia');
    expect(old.conversationId).toBeUndefined();

    const tab = await newTab(ala.token, dm.id);
    expect(tab).toMatchObject({ channelId: dm.id, title: '', titleSource: 'auto', archivedAt: null, hidden: false });
    const first = await post(ala.token, dm.id, 'Plan wdrożenia na piątek', { conversationId: tab.id });
    expect(first.conversationId).toBe(tab.id);
    await post(ala.token, dm.id, 'Drugie zdanie nie zmienia tytułu', { conversationId: tab.id });

    expect((await messages(ala.token, dm.id)).map((m) => m.body)).toEqual(['Stara historia']);
    expect((await messages(ala.token, dm.id, tab.id)).map((m) => m.body)).toEqual(['Plan wdrożenia na piątek', 'Drugie zdanie nie zmienia tytułu']);

    const list = await tabs(ala.token, dm.id);
    expect(list.conversations).toHaveLength(1);
    expect(list.conversations[0]).toMatchObject({ id: tab.id, title: 'Plan wdrożenia na piątek', titleSource: 'auto', unread: 0 });
    expect(list.conversations[0]!.lastMessageAt).not.toBeNull();
  });

  it('counts unread per tab and per person, and in the channel total', async () => {
    const tab = await newTab(ala.token, dm.id, 'Budżet');
    await api('POST', `/channels/${dm.id}/read`, bob.token, {});
    await post(ala.token, dm.id, 'Główna: hej');
    await post(ala.token, dm.id, `Budżet: ${mentionMarkup('user', bob.id, 'Bob Nowak')} zerknij`, { conversationId: tab.id });
    await post(ala.token, dm.id, 'Budżet: druga', { conversationId: tab.id });

    let bobs = await tabs(bob.token, dm.id);
    expect(bobs.main.unread).toBe(1);
    const budget = bobs.conversations.find((c) => c.id === tab.id)!;
    expect(budget).toMatchObject({ unread: 2, mentions: 1, title: 'Budżet', titleSource: 'manual' });
    const before = await summary(bob.token, dm.id);
    // the first tab of the previous test is unread for Bob too
    expect(before.unread).toBe(1 + 2 + 2);
    expect(before.mentions).toBe(1);

    // reading one tab leaves the others unread
    const read = await api<{ unread: number; mentions: number }>('POST', `/channels/${dm.id}/read`, bob.token, { conversationId: tab.id });
    expect(read.status).toBe(200);
    expect(read.body).toMatchObject({ unread: 3, mentions: 0 });
    bobs = await tabs(bob.token, dm.id);
    expect(bobs.conversations.find((c) => c.id === tab.id)!.unread).toBe(0);
    expect(bobs.main.unread).toBe(1);
    // Ala wrote everything herself
    expect((await summary(ala.token, dm.id)).unread).toBe(0);
    // Esc: the main tab and every tab at once
    const all = await api<{ unread: number }>('POST', `/channels/${dm.id}/read`, bob.token, { allTabs: true });
    expect(all.body.unread).toBe(0);
    expect((await tabs(bob.token, dm.id)).conversations.every((c) => c.unread === 0)).toBe(true);
  });

  it('closing a tab is personal and a new message reopens it; archive is shared and read-only', async () => {
    const tab = await newTab(ala.token, dm.id, 'Do zamknięcia');
    const hidden = await api<{ conversation: ChatConversationSummary }>('PATCH', `/conversations/${tab.id}`, bob.token, { hidden: true });
    expect(hidden.body.conversation.hidden).toBe(true);
    expect((await tabs(ala.token, dm.id)).conversations.find((c) => c.id === tab.id)!.hidden).toBe(false);

    await post(ala.token, dm.id, 'Wracamy do tematu', { conversationId: tab.id });
    expect((await tabs(bob.token, dm.id)).conversations.find((c) => c.id === tab.id)!.hidden).toBe(false);

    const archived = await api<{ conversation: ChatConversationSummary }>('PATCH', `/conversations/${tab.id}`, bob.token, { archived: true });
    expect(archived.body.conversation.archivedAt).not.toBeNull();
    expect(archived.body.conversation.hidden).toBe(true);
    const alaView = (await tabs(ala.token, dm.id)).conversations.find((c) => c.id === tab.id)!;
    expect(alaView.archivedAt).not.toBeNull();
    const blocked = await api('POST', `/channels/${dm.id}/messages`, ala.token, { body: 'nie wolno', conversationId: tab.id });
    expect(blocked.status).toBe(400);

    // archived tabs do not count as unread; reopening brings them back
    const reopened = await api<{ conversation: ChatConversationSummary }>('PATCH', `/conversations/${tab.id}`, ala.token, { archived: false, hidden: false });
    expect(reopened.body.conversation).toMatchObject({ archivedAt: null, hidden: false });
    await post(ala.token, dm.id, 'Znowu otwarte', { conversationId: tab.id });
  });

  it('renames, and an emptied name goes back to the automatic one', async () => {
    const tab = await newTab(ala.token, dm.id);
    await post(ala.token, dm.id, 'Wyjazd integracyjny', { conversationId: tab.id });
    const renamed = await api<{ conversation: ChatConversationSummary }>('PATCH', `/conversations/${tab.id}`, bob.token, { title: '  Integracja   2026 ' });
    expect(renamed.body.conversation).toMatchObject({ title: 'Integracja 2026', titleSource: 'manual' });
    const reset = await api<{ conversation: ChatConversationSummary }>('PATCH', `/conversations/${tab.id}`, ala.token, { title: '' });
    expect(reset.body.conversation).toMatchObject({ title: 'Wyjazd integracyjny', titleSource: 'auto' });
  });

  it('keeps thread replies in the tab of their root and links notifications to the tab', async () => {
    const tab = await newTab(ala.token, dm.id, 'Wątki');
    const root = await post(ala.token, dm.id, 'Korzeń', { conversationId: tab.id });
    notifications.length = 0;
    // no conversationId given: the reply follows its root anyway
    const reply = await post(bob.token, dm.id, 'Odpowiedź', { threadId: root.id });
    expect(reply.conversationId).toBe(tab.id);
    await t.bus.idle();
    const n = notifications.find((x) => x.to.includes(ala.id));
    expect(n?.n.link).toBe(`/chat/${dm.id}?c=${tab.id}&thread=${root.id}&message=${reply.id}`);

    const hits = await api<{ results: { message: Message }[] }>('GET', `/search?q=Korzeń&channelId=${dm.id}`, ala.token);
    expect(hits.body.results[0]?.message.conversationId).toBe(tab.id);
  });

  it('rejects foreign tabs, outsiders and tabs outside DMs', async () => {
    const tab = await newTab(ala.token, dm.id);
    const other = (await api<{ channel: ChannelSummary }>('POST', '/dms', ala.token, { members: [{ kind: 'user', id: cid.id }] })).body.channel;
    expect((await api('POST', `/channels/${other.id}/messages`, ala.token, { body: 'x', conversationId: tab.id })).status).toBe(400);
    expect((await api('GET', `/channels/${other.id}/messages?conversation=${tab.id}`, ala.token)).status).toBe(404);
    expect((await api('GET', `/channels/${dm.id}/conversations`, cid.token)).status).toBe(404);
    expect((await api('PATCH', `/conversations/${tab.id}`, cid.token, { title: 'x' })).status).toBe(404);
    const channel = (await api<{ channel: ChannelSummary }>('POST', '/channels', ala.token, { name: 'bez-kart' })).body.channel;
    expect((await api('POST', `/channels/${channel.id}/conversations`, ala.token, {})).status).toBe(400);
    // a tab of another conversation cannot be used in a channel
    expect((await api('POST', `/channels/${channel.id}/messages`, ala.token, { body: 'x', conversationId: tab.id })).status).toBe(400);
  });
});

describe('agents in tabs', () => {
  it('gives every tab its own agent context and provider session', async () => {
    const dm = (await api<{ channel: ChannelSummary }>('POST', '/dms', ala.token, { members: [{ kind: 'agent', id: AGENT_ID }] })).body.channel;
    runs.length = 0;

    const mainReply = t.bus.waitFor('chat.message.streaming', (p) => p.channelId === dm.id && p.done);
    await post(ala.token, dm.id, 'Temat w głównej');
    await mainReply;
    await t.bus.idle();

    const tab = await newTab(ala.token, dm.id);
    const tabReply = t.bus.waitFor('chat.message.streaming', (p) => p.channelId === dm.id && p.done);
    await post(ala.token, dm.id, 'Nowy temat w karcie', { conversationId: tab.id });
    await tabReply;
    await t.bus.idle();

    expect(runs).toHaveLength(2);
    expect(runs[0]!.options.context).toMatchObject({ channelId: dm.id, conversationKey: chatConversationKey(dm.id, null) });
    expect(runs[0]!.options.context?.['conversationId']).toBeUndefined();
    expect(runs[1]!.options.context).toMatchObject({ channelId: dm.id, conversationId: tab.id, conversationKey: `chat:${dm.id}:${tab.id}` });
    // the tab's transcript does not contain the main tab
    expect(String(runs[1]!.options.context?.transcript)).toContain('Nowy temat w karcie');
    expect(String(runs[1]!.options.context?.transcript)).not.toContain('Temat w głównej');

    // the reply lands in the same tab
    const inTab = await messages(ala.token, dm.id, tab.id);
    expect(inTab.map((m) => m.author.kind)).toEqual(['user', 'agent']);
    expect(inTab[1]!.conversationId).toBe(tab.id);
    expect((await messages(ala.token, dm.id)).map((m) => m.body)).toEqual(['Temat w głównej', 'Odpowiedź 1']);
  });
});
