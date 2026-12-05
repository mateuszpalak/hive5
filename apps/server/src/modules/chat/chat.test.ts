import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Agent, AgentRunEvent, AgentRunHandle, AgentRunResult, AgentsService, KnowledgeService, Message, RunAgentOptions, Task, TasksService } from '@hive/contracts';
import { createTestApp, type TestApp } from '../../../test/helpers.ts';
import { mentionMarkup } from './mentions.ts';
import type { ChannelSummary } from './types.ts';

let t: TestApp;
let ala: { token: string; id: string };
let bob: { token: string; id: string };
let orgId: string;

const AGENT_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
let agent: Agent;
const runs: { agentId: string; options: RunAgentOptions }[] = [];
/** `delayMs`: when the fake run emits its events after it started (default 5 ms; 0 = the next turn of the event loop) */
let agentScript: (opts: RunAgentOptions) => { events: AgentRunEvent[]; result: AgentRunResult; delayMs?: number };
/** the agents module refuses the next call (invocation policy, PLAN §15.1 p.3c) */
let refuseNext: string | null = null;

function fakeHandle(agentId: string, script: { events: AgentRunEvent[]; result: AgentRunResult; delayMs?: number }): AgentRunHandle {
  const listeners = new Set<(e: AgentRunEvent) => void>();
  let resolve!: (r: AgentRunResult) => void;
  const done = new Promise<AgentRunResult>((r) => (resolve = r));
  const emit = () => {
    for (const e of script.events) for (const l of listeners) l(e);
    resolve(script.result);
  };
  if (script.delayMs === 0) setImmediate(emit);
  else setTimeout(emit, script.delayMs ?? 5);
  return {
    runId: script.result.runId,
    agentId,
    events: (async function* () {})(),
    onEvent(l) {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    done,
    cancel: async () => {},
  };
}

const tasksCreated: Parameters<TasksService['createTask']>[] = [];
const knowledgeWrites: Parameters<KnowledgeService['write']>[0][] = [];

const h = (token: string) => t.bearer(token);
async function api<T = any>(method: string, url: string, token: string, payload?: unknown): Promise<{ status: number; body: T }> {
  const res = await t.app.inject({ method: method as 'GET', url: `/api/chat${url}`, headers: h(token), ...(payload !== undefined ? { payload: payload as object } : {}) });
  return { status: res.statusCode, body: (res.body ? res.json() : undefined) as T };
}

beforeAll(async () => {
  t = await createTestApp({ modules: ['chat'] });
  const a = await t.login('ala@example.com', 'Ala Kowalska');
  const b = await t.login('bob@example.com', 'Bob Nowak');
  ala = { token: a.token, id: a.user.id };
  bob = { token: b.token, id: b.user.id };
  orgId = (await t.identity.listOrgs(ala.id))[0]!.id;

  agent = {
    id: AGENT_ID,
    orgId,
    slug: 'reviewer',
    name: 'Code Reviewer',
    avatar: '🤖',
    role: 'Review',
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
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
  agentScript = () => ({
    events: [
      { type: 'text_delta', text: 'Hi, ' },
      { type: 'text_delta', text: 'Reviewer here.' },
      { type: 'message', text: 'Hi, Reviewer here.' },
    ],
    result: { runId: crypto.randomUUID(), status: 'succeeded', result: 'Hi, Reviewer here.', error: null },
  });
  const agents: Partial<AgentsService> = {
    getAgent: async (id) => (id === AGENT_ID ? agent : null),
    listAgents: async () => [agent],
    getAgentBySlug: async (_o, slug) => (slug === agent.slug ? agent : null),
    runAgent: async (agentId, options) => {
      if (refuseNext) {
        const message = refuseNext;
        refuseNext = null;
        throw new Error(message);
      }
      runs.push({ agentId, options });
      return fakeHandle(agentId, agentScript(options));
    },
  };
  t.services.provide('agents', agents as AgentsService);
  const tasks: Partial<TasksService> = {
    createTask: async (input, actor) => {
      tasksCreated.push([input, actor]);
      return { id: crypto.randomUUID(), number: 7, title: input.title, projectId: input.projectId } as Task;
    },
  };
  t.services.provide('tasks', tasks as TasksService);
  const knowledge: Partial<KnowledgeService> = {
    write: async (input) => {
      knowledgeWrites.push(input);
      return { id: crypto.randomUUID(), title: input.title, scope: input.scope } as never;
    },
  };
  t.services.provide('knowledge', knowledge as KnowledgeService);
});

afterAll(() => t.close());

describe('channels', () => {
  it('creates the default channel and lists it for every member', async () => {
    const a = await api<{ channels: ChannelSummary[] }>('GET', '/channels', ala.token);
    expect(a.status).toBe(200);
    expect(a.body.channels.map((c) => c.name)).toEqual(['general']);
    expect(a.body.channels[0]!.isDefault).toBe(true);
    const b = await api<{ channels: ChannelSummary[] }>('GET', '/channels', bob.token);
    expect(b.body.channels.map((c) => c.id)).toEqual(a.body.channels.map((c) => c.id));
  });

  it('keeps a legacy #ogólny channel as the default instead of creating #general', async () => {
    const [def] = await t.db<{ id: string }[]>`SELECT id FROM chat_channels WHERE org_id = ${orgId} AND is_default`;
    // An org from before PLQ-487: the default channel is still called ogólny.
    await t.db`UPDATE chat_channels SET name = 'ogólny' WHERE id = ${def!.id}`;
    const renamed = await api<{ channels: ChannelSummary[] }>('GET', '/channels', ala.token);
    expect(renamed.body.channels.map((c) => [c.id, c.name, c.isDefault])).toEqual([[def!.id, 'ogólny', true]]);
    // Same org that also lost its is_default flag: the legacy channel is adopted by name.
    await t.db`UPDATE chat_channels SET is_default = false WHERE id = ${def!.id}`;
    const adopted = await api<{ channels: ChannelSummary[] }>('GET', '/channels', ala.token);
    expect(adopted.body.channels.map((c) => [c.id, c.name, c.isDefault])).toEqual([[def!.id, 'ogólny', true]]);
    await t.db`UPDATE chat_channels SET name = 'general' WHERE id = ${def!.id}`;
  });

  it('creates public channels, normalizes names and rejects duplicates', async () => {
    const res = await api<{ channel: ChannelSummary }>('POST', '/channels', ala.token, { name: '  #Team Backend ', topic: 'API' });
    expect(res.status).toBe(201);
    expect(res.body.channel).toMatchObject({ name: 'team-backend', kind: 'public', isMember: true, myRole: 'owner', memberCount: 1 });
    const dup = await api('POST', '/channels', bob.token, { name: 'team-backend' });
    expect(dup.status).toBe(400);
    const bad = await api('POST', '/channels', bob.token, { name: '!!!' });
    expect(bad.status).toBe(400);
  });

  it('keeps private channels hidden from non-members', async () => {
    const { body } = await api<{ channel: ChannelSummary }>('POST', '/channels', ala.token, { name: 'tajny', kind: 'private' });
    const id = body.channel.id;
    expect((await api('GET', `/channels/${id}`, bob.token)).status).toBe(404);
    expect((await api('GET', `/channels/${id}/messages`, bob.token)).status).toBe(404);
    expect((await api('POST', `/channels/${id}/join`, bob.token)).status).toBe(404);
    const browse = await api<{ channels: ChannelSummary[] }>('GET', '/channels/browse', bob.token);
    expect(browse.body.channels.some((c) => c.id === id)).toBe(false);

    // invite Bob → he can read and post
    expect((await api('POST', `/channels/${id}/members`, ala.token, { members: [{ kind: 'user', id: bob.id }] })).status).toBe(200);
    expect((await api('GET', `/channels/${id}/messages`, bob.token)).status).toBe(200);
    expect((await api('POST', `/channels/${id}/messages`, bob.token, { body: 'hey' })).status).toBe(201);
    // Bob is a plain member: may not remove Ala, may leave
    expect((await api('DELETE', `/channels/${id}/members/user/${ala.id}`, bob.token)).status).toBe(403);
    expect((await api('POST', `/channels/${id}/leave`, bob.token)).status).toBe(204);
    expect((await api('GET', `/channels/${id}`, bob.token)).status).toBe(404);
  });

  it('lets anyone join public channels and auto-joins on post', async () => {
    const { body } = await api<{ channel: ChannelSummary }>('POST', '/channels', ala.token, { name: 'random' });
    const view = await api<{ channel: ChannelSummary; canWrite: boolean }>('GET', `/channels/${body.channel.id}`, bob.token);
    expect(view.body.channel.isMember).toBe(false);
    expect(view.body.canWrite).toBe(true);
    expect((await api('POST', `/channels/${body.channel.id}/messages`, bob.token, { body: 'first!' })).status).toBe(201);
    const after = await api<{ channel: ChannelSummary }>('GET', `/channels/${body.channel.id}`, bob.token);
    expect(after.body.channel.isMember).toBe(true);
  });

  it('manages channel settings (owner only) and archiving', async () => {
    const { body } = await api<{ channel: ChannelSummary }>('POST', '/channels', ala.token, { name: 'do-archiwum' });
    const id = body.channel.id;
    expect((await api('PATCH', `/channels/${id}`, bob.token, { topic: 'x' })).status).toBe(403);
    const upd = await api<{ channel: ChannelSummary }>('PATCH', `/channels/${id}`, ala.token, { name: 'Archive 2026', topic: 'Old' });
    expect(upd.body.channel).toMatchObject({ name: 'archive-2026', topic: 'Old' });
    await api('PATCH', `/channels/${id}`, ala.token, { archived: true });
    expect((await api('POST', `/channels/${id}/messages`, ala.token, { body: 'x' })).status).toBe(403);
    const def = (await api<{ channels: ChannelSummary[] }>('GET', '/channels', ala.token)).body.channels.find((c) => c.isDefault)!;
    expect((await api('PATCH', `/channels/${def.id}`, ala.token, { archived: true })).status).toBe(400);
  });
});

describe('messages', () => {
  let channelId: string;
  beforeAll(async () => {
    channelId = (await api<{ channel: ChannelSummary }>('POST', '/channels', ala.token, { name: 'wiadomosci', members: [{ kind: 'user', id: bob.id }] })).body.channel.id;
  });

  it('posts, paginates, edits and deletes messages', async () => {
    for (let i = 0; i < 5; i++) await api('POST', `/channels/${channelId}/messages`, ala.token, { body: `message ${i}` });
    const page = await api<{ messages: Message[]; hasMore: boolean }>('GET', `/channels/${channelId}/messages?limit=3`, ala.token);
    expect(page.body.messages.map((m) => m.body)).toEqual(['message 2', 'message 3', 'message 4']);
    expect(page.body.hasMore).toBe(true);
    const older = await api<{ messages: Message[]; hasMore: boolean }>('GET', `/channels/${channelId}/messages?limit=3&before=${encodeURIComponent(page.body.messages[0]!.createdAt)}`, ala.token);
    expect(older.body.messages.map((m) => m.body)).toEqual(['message 0', 'message 1']);
    expect(older.body.hasMore).toBe(false);

    const target = page.body.messages[2]!;
    expect((await api('PATCH', `/messages/${target.id}`, bob.token, { body: 'hack' })).status).toBe(403);
    const edited = await api<{ message: Message }>('PATCH', `/messages/${target.id}`, ala.token, { body: 'poprawiona' });
    expect(edited.body.message.body).toBe('poprawiona');
    expect(edited.body.message.editedAt).not.toBeNull();

    expect((await api('DELETE', `/messages/${target.id}`, bob.token)).status).toBe(403);
    const deleted = t.bus.waitFor('chat.message.deleted', (p) => p.messageId === target.id);
    expect((await api('DELETE', `/messages/${target.id}`, ala.token)).status).toBe(204);
    await deleted;
    const again = await api<{ messages: Message[] }>('GET', `/channels/${channelId}/messages`, ala.token);
    expect(again.body.messages.some((m) => m.id === target.id)).toBe(false);
    expect((await api('POST', `/channels/${channelId}/messages`, ala.token, { body: '   ' })).status).toBe(400);
  });

  it('supports threads with reply counts', async () => {
    const root = (await api<{ message: Message }>('POST', `/channels/${channelId}/messages`, ala.token, { body: 'Thread topic' })).body.message;
    const r1 = (await api<{ message: Message }>('POST', `/channels/${channelId}/messages`, bob.token, { body: 'reply 1', threadId: root.id })).body.message;
    // replying to a reply lands in the same thread
    const r2 = (await api<{ message: Message }>('POST', `/channels/${channelId}/messages`, ala.token, { body: 'reply 2', threadId: r1.id })).body.message;
    expect(r2.threadId).toBe(root.id);
    const thread = await api<{ root: Message; replies: Message[] }>('GET', `/messages/${root.id}/thread`, ala.token);
    expect(thread.body.root.replyCount).toBe(2);
    expect(thread.body.replies.map((m) => m.body)).toEqual(['reply 1', 'reply 2']);
    // replies don't show at the top level
    const list = await api<{ messages: Message[] }>('GET', `/channels/${channelId}/messages`, ala.token);
    expect(list.body.messages.some((m) => m.id === r1.id)).toBe(false);
    await api('DELETE', `/messages/${r1.id}`, bob.token);
    const after = await api<{ root: Message; replies: Message[] }>('GET', `/messages/${root.id}/thread`, ala.token);
    expect(after.body.root.replyCount).toBe(1);

    const tr = await api<{ transcript: { markdown: string; messages: Message[] } }>('GET', `/messages/${root.id}/transcript`, ala.token);
    expect(tr.body.transcript.messages).toHaveLength(2);
    expect(tr.body.transcript.markdown).toMatch(/\*\*Ala Kowalska\*\* \(\d{4}-\d{2}-\d{2} \d{2}:\d{2}\): Thread topic/);
    expect(tr.body.transcript.markdown).toContain('reply 2');
  });

  it('toggles reactions', async () => {
    const m = (await api<{ message: Message }>('POST', `/channels/${channelId}/messages`, ala.token, { body: 'reaguj' })).body.message;
    await api('POST', `/messages/${m.id}/reactions`, ala.token, { emoji: '👍' });
    const r = await api<{ reactions: { emoji: string; userIds: string[] }[] }>('POST', `/messages/${m.id}/reactions`, bob.token, { emoji: '👍' });
    expect(r.body.reactions).toEqual([{ emoji: '👍', userIds: [ala.id, bob.id] }]);
    const off = await api<{ reactions: unknown[] }>('POST', `/messages/${m.id}/reactions`, ala.token, { emoji: '👍' });
    expect(off.body.reactions).toEqual([{ emoji: '👍', userIds: [bob.id] }]);
    expect((await api('POST', `/messages/${m.id}/reactions`, ala.token, { emoji: 'a b' })).status).toBe(400);
  });

  it('tracks unread counts and mentions', async () => {
    const { body } = await api<{ channel: ChannelSummary }>('POST', '/channels', ala.token, { name: 'nieprzeczytane', members: [{ kind: 'user', id: bob.id }] });
    const id = body.channel.id;
    await api('POST', `/channels/${id}/messages`, ala.token, { body: 'jeden' });
    const notif = t.bus.waitFor('notification', (p) => p.notification.kind === 'mention');
    await api('POST', `/channels/${id}/messages`, ala.token, { body: `two ${mentionMarkup('user', bob.id, 'Bob')}` });
    const n = await notif;
    expect(n.notification.title).toContain('Ala Kowalska');
    expect(n.notification.link).toContain(`/chat/${id}`);

    const bobView = (await api<{ channels: ChannelSummary[] }>('GET', '/channels', bob.token)).body.channels.find((c) => c.id === id)!;
    expect(bobView).toMatchObject({ unread: 2, mentions: 1 });
    const alaView = (await api<{ channels: ChannelSummary[] }>('GET', '/channels', ala.token)).body.channels.find((c) => c.id === id)!;
    expect(alaView).toMatchObject({ unread: 0, mentions: 0 });

    const changed = t.bus.waitFor('chat.unread.changed', (p) => p.channelId === id);
    const read = await api<{ unread: number; mentions: number }>('POST', `/channels/${id}/read`, bob.token, {});
    expect(read.body).toMatchObject({ unread: 0, mentions: 0 });
    expect(await changed).toMatchObject({ unread: 0, mentions: 0 });
  });

  it('previews the newest top-level message of each conversation in the sidebar list (D71)', async () => {
    const { body } = await api<{ channel: ChannelSummary }>('POST', '/channels', ala.token, { name: 'podglad', members: [{ kind: 'user', id: bob.id }] });
    const id = body.channel.id;
    const list = async (token: string) => (await api<{ channels: ChannelSummary[] }>('GET', '/channels', token)).body.channels;
    expect((await list(ala.token)).find((c) => c.id === id)!.lastMessage).toBeNull();

    const root = (await api<{ message: Message }>('POST', `/channels/${id}/messages`, ala.token, { body: `**Deploy** notes for ${mentionMarkup('user', bob.id, 'Bob')}:\n- [docs](https://x.test)` }))
      .body.message;
    const preview = (await list(bob.token)).find((c) => c.id === id)!.lastMessage!;
    expect(preview).toMatchObject({ id: root.id, author: { kind: 'user', id: ala.id }, text: 'Deploy notes for @Bob: docs', attachments: 0 });

    // a thread reply is not the conversation's last message, unless it was also sent to the channel
    await api('POST', `/channels/${id}/messages`, bob.token, { body: 'in the thread', threadId: root.id });
    expect((await list(bob.token)).find((c) => c.id === id)!.lastMessage!.id).toBe(root.id);
    const also = (await api<{ message: Message }>('POST', `/channels/${id}/messages`, bob.token, { body: 'x'.repeat(500), threadId: root.id, alsoSendToChannel: true })).body.message;
    const long = (await list(ala.token)).find((c) => c.id === id)!.lastMessage!;
    expect(long.id).toBe(also.id);
    expect(Array.from(long.text)).toHaveLength(120);
    expect(long.text.endsWith('…')).toBe(true);

    // a deleted message falls back to the one before it
    expect((await api('DELETE', `/messages/${also.id}`, bob.token)).status).toBe(204);
    expect((await list(ala.token)).find((c) => c.id === id)!.lastMessage!.id).toBe(root.id);

    // only conversations the person belongs to: a private channel of someone else never shows (nor its text)
    const priv = (await api<{ channel: ChannelSummary }>('POST', '/channels', ala.token, { name: 'podglad-tajny', kind: 'private' })).body.channel.id;
    await api('POST', `/channels/${priv}/messages`, ala.token, { body: 'only for Ala' });
    const bobs = await list(bob.token);
    expect(bobs.some((c) => c.id === priv)).toBe(false);
    expect(JSON.stringify(bobs)).not.toContain('only for Ala');
    expect((await list(ala.token)).find((c) => c.id === priv)!.lastMessage!.text).toBe('only for Ala');
  });

  it('resolves plain @handles of users', async () => {
    const m = (await api<{ message: Message }>('POST', `/channels/${channelId}/messages`, ala.token, { body: 'question for @bob' })).body.message;
    expect(m.mentions).toEqual([{ kind: 'user', id: bob.id }]);
    expect(m.body).toBe(`question for ${mentionMarkup('user', bob.id, 'Bob Nowak')}`);
  });

  it('searches with full-text, respecting access', async () => {
    const priv = (await api<{ channel: ChannelSummary }>('POST', '/channels', ala.token, { name: 'szukaj-prywatny', kind: 'private' })).body.channel.id;
    await api('POST', `/channels/${priv}/messages`, ala.token, { body: 'Tajny wdrożeniowy plan' });
    await api('POST', `/channels/${channelId}/messages`, ala.token, { body: 'Plan wdrożenia na produkcję w piątek' });
    const ra = await api<{ results: { snippet: string; channel: { id: string } }[] }>('GET', `/search?q=${encodeURIComponent('plan')}`, ala.token);
    expect(ra.body.results.length).toBe(2);
    const rb = await api<{ results: { snippet: string; channel: { id: string } }[] }>('GET', `/search?q=${encodeURIComponent('Plan')}`, bob.token);
    expect(rb.body.results.map((r) => r.channel.id)).toEqual([channelId]);
    // unaccent: "wdrozenia" matches "wdrożenia"
    const ru = await api<{ results: { snippet: string }[] }>('GET', `/search?q=wdrozenia`, bob.token);
    expect(ru.body.results[0]!.snippet).toContain('<mark>');
    // prefix matching for plain queries, websearch syntax still works
    expect((await api<{ results: unknown[] }>('GET', `/search?q=wdroz`, bob.token)).body.results).toHaveLength(1);
    expect((await api<{ results: unknown[] }>('GET', `/search?q=${encodeURIComponent('plan -piątek')}`, ala.token)).body.results).toHaveLength(1);
  });
});

describe('direct messages', () => {
  it('creates a unique 1:1 DM and notifies the other user', async () => {
    const notif = t.bus.waitFor('notification', (p) => p.notification.kind === 'dm');
    const a = await api<{ channel: ChannelSummary }>('POST', '/dms', ala.token, { members: [{ kind: 'user', id: bob.id }] });
    expect(a.status).toBe(201);
    expect(a.body.channel.kind).toBe('dm');
    expect(a.body.channel.members).toHaveLength(2);
    const b = await api<{ channel: ChannelSummary }>('POST', '/dms', bob.token, { members: [{ kind: 'user', id: ala.id }] });
    expect(b.body.channel.id).toBe(a.body.channel.id);
    await api('POST', `/channels/${a.body.channel.id}/messages`, ala.token, { body: 'Prywatnie' });
    expect((await notif).notification.title).toBe('Ala Kowalska wrote to you');
    const carol = await t.login('carol@example.com', 'Carol');
    expect((await api('GET', `/channels/${a.body.channel.id}/messages`, carol.token)).status).toBe(404);
    const group = await api<{ channel: ChannelSummary }>('POST', '/dms', carol.token, {
      members: [
        { kind: 'user', id: ala.id },
        { kind: 'user', id: bob.id },
      ],
    });
    expect(group.body.channel.kind).toBe('group_dm');
    expect((await api('POST', '/dms', ala.token, { members: [{ kind: 'user', id: ala.id }] })).status).toBe(400);
  });
});

describe('agents in chat', () => {
  it('runs the agent on a DM and streams the reply into the conversation', async () => {
    runs.length = 0;
    const dm = (await api<{ channel: ChannelSummary }>('POST', '/dms', ala.token, { members: [{ kind: 'agent', id: AGENT_ID }] })).body.channel;
    const streamed: string[] = [];
    const off = t.bus.on('chat.message.streaming', (p) => void streamed.push(p.text));
    const finished = t.bus.waitFor('chat.message.streaming', (p) => p.channelId === dm.id && p.done);
    await api('POST', `/channels/${dm.id}/messages`, ala.token, { body: 'Do a review' });
    const final = await finished;
    off();
    expect(final.text).toBe('Hi, Reviewer here.');
    expect(streamed.length).toBeGreaterThan(0);
    expect(runs).toHaveLength(1);
    expect(runs[0]!.options.actingUserId).toBe(ala.id);
    expect(runs[0]!.options.context?.channelId).toBe(dm.id);
    expect(runs[0]!.options.prompt).toContain('Do a review');

    await t.bus.idle();
    const list = await api<{ messages: Message[] }>('GET', `/channels/${dm.id}/messages`, ala.token);
    const reply = list.body.messages.at(-1)!;
    expect(reply.author).toEqual({ kind: 'agent', id: AGENT_ID });
    expect(reply.body).toBe('Hi, Reviewer here.');
    expect(reply.metadata).toMatchObject({ streaming: false, status: 'succeeded' });
  });

  it('an agent reply in a DM while I am online is a quiet notification (sound only, PLQ-411)', async () => {
    const dm = (await api<{ channel: ChannelSummary }>('POST', '/dms', ala.token, { members: [{ kind: 'agent', id: AGENT_ID }] })).body.channel;
    const seen: { type: string; kind: string; link?: string }[] = [];
    const offs = (['notification', 'notification.quiet'] as const).map((type) =>
      t.bus.on(type, (p) => void seen.push({ type, kind: p.notification.kind, ...(p.notification.link ? { link: p.notification.link } : {}) })),
    );
    const status = vi.spyOn(t.hub, 'status').mockImplementation((uid) => (uid === ala.id ? 'online' : 'offline'));
    try {
      const finished = t.bus.waitFor('chat.message.streaming', (p) => p.channelId === dm.id && p.done);
      await api('POST', `/channels/${dm.id}/messages`, ala.token, { body: 'Hey' });
      await finished;
      await t.bus.idle();
    } finally {
      status.mockRestore();
      offs.forEach((off) => off());
    }
    const mine = seen.filter((s) => s.link?.startsWith(`/chat/${dm.id}`));
    expect(mine).toEqual([expect.objectContaining({ type: 'notification.quiet', kind: 'dm' })]);
  });

  it('runs on @mention in a channel, adds the agent and replies in the thread', async () => {
    runs.length = 0;
    const ch = (await api<{ channel: ChannelSummary }>('POST', '/channels', ala.token, { name: 'with-agent' })).body.channel;
    const root = (await api<{ message: Message }>('POST', `/channels/${ch.id}/messages`, ala.token, { body: 'Code to review' })).body.message;
    const finished = t.bus.waitFor('chat.message.streaming', (p) => p.channelId === ch.id && p.done);
    // plain @slug is resolved to the agent
    await api('POST', `/channels/${ch.id}/messages`, bob.token, { body: '@reviewer take a look', threadId: root.id });
    await finished;
    await t.bus.idle();
    expect(runs[0]!.options.actingUserId).toBe(bob.id);
    expect(runs[0]!.options.context?.threadId).toBe(root.id);
    const thread = await api<{ replies: Message[] }>('GET', `/messages/${root.id}/thread`, ala.token);
    expect(thread.body.replies.at(-1)!.author).toEqual({ kind: 'agent', id: AGENT_ID });
    const members = await api<{ members: { kind: string; id: string; name: string }[] }>('GET', `/channels/${ch.id}/members`, ala.token);
    expect(members.body.members.find((m) => m.kind === 'agent')).toMatchObject({ id: AGENT_ID, name: 'Code Reviewer' });
  });

  it('a refused call does not add the agent to the channel (p.3c)', async () => {
    const ch = (await api<{ channel: ChannelSummary }>('POST', '/channels', ala.token, { name: 'odmowa' })).body.channel;
    refuseNext = 'Only the owner can call this agent';
    const finished = t.bus.waitFor('chat.message.streaming', (p) => p.channelId === ch.id && p.done);
    await api('POST', `/channels/${ch.id}/messages`, bob.token, { body: '@reviewer help' });
    const final = await finished;
    await t.bus.idle();
    expect(final.text).toContain('Only the owner can call this agent');
    const members = await api<{ members: { kind: string }[] }>('GET', `/channels/${ch.id}/members`, ala.token);
    expect(members.body.members.some((m) => m.kind === 'agent')).toBe(false);
  });

  it('owner commands (!stop …) do not make the agent a member', async () => {
    runs.length = 0;
    const ch = (await api<{ channel: ChannelSummary }>('POST', '/channels', ala.token, { name: 'komendy' })).body.channel;
    const finished = t.bus.waitFor('chat.message.streaming', (p) => p.channelId === ch.id && p.done);
    await api('POST', `/channels/${ch.id}/messages`, ala.token, { body: `${mentionMarkup('agent', AGENT_ID, 'Code Reviewer')} !stop` });
    await finished;
    await t.bus.idle();
    expect(runs).toHaveLength(1);
    const members = await api<{ members: { kind: string }[] }>('GET', `/channels/${ch.id}/members`, ala.token);
    expect(members.body.members.some((m) => m.kind === 'agent')).toBe(false);
  });

  it('reports a failed run in the message', async () => {
    agentScript = () => ({
      events: [{ type: 'text_delta', text: 'Zaczynam' }],
      result: { runId: crypto.randomUUID(), status: 'failed', result: null, error: 'No Claude account' },
    });
    const dm = (await api<{ channel: ChannelSummary }>('POST', '/dms', bob.token, { members: [{ kind: 'agent', id: AGENT_ID }] })).body.channel;
    const finished = t.bus.waitFor('chat.message.streaming', (p) => p.channelId === dm.id && p.done);
    await api('POST', `/channels/${dm.id}/messages`, bob.token, { body: 'hey' });
    const final = await finished;
    expect(final.text).toContain('Zaczynam');
    expect(final.text).toContain('No Claude account');
    await t.bus.idle();
  });

  it('keeps the events a run emits right after it started (no gap before the subscription)', async () => {
    // a real run streams from the moment runAgent returns and onEvent does not replay: the chat
    // must subscribe before its own awaits (run id metadata, membership), or the start is lost
    agentScript = () => ({
      events: [
        { type: 'text_delta', text: 'First words' },
        { type: 'text_delta', text: ' and the rest' },
      ],
      result: { runId: crypto.randomUUID(), status: 'failed', result: null, error: 'Stopped' },
      delayMs: 0,
    });
    const dm = (await api<{ channel: ChannelSummary }>('POST', '/dms', bob.token, { members: [{ kind: 'agent', id: AGENT_ID }] })).body.channel;
    const finished = t.bus.waitFor('chat.message.streaming', (p) => p.channelId === dm.id && p.done);
    await api('POST', `/channels/${dm.id}/messages`, bob.token, { body: 'start' });
    const final = await finished;
    expect(final.text).toContain('First words and the rest');
    await t.bus.idle();
  });

  it('W1: the streaming reply knows its run (activity event + placeholder metadata)', async () => {
    const runId = crypto.randomUUID();
    agentScript = () => ({ events: [{ type: 'message', text: 'OK' }], result: { runId, status: 'succeeded', result: 'OK', error: null } });
    const dm = (await api<{ channel: ChannelSummary }>('POST', '/dms', ala.token, { members: [{ kind: 'agent', id: AGENT_ID }] })).body.channel;
    const started = t.bus.waitFor('chat.agent.activity', (p) => p.channelId === dm.id && p.runId === runId);
    const finished = t.bus.waitFor('chat.message.streaming', (p) => p.channelId === dm.id && p.done);
    await api('POST', `/channels/${dm.id}/messages`, ala.token, { body: 'do something' });
    const activity = await started;
    expect(activity.activity).toBeNull();
    // the placeholder carries the run id before the reply is finalized
    const placeholder = await api<{ message: Message }>('GET', `/messages/${activity.messageId}`, ala.token);
    expect(placeholder.body.message.metadata['runId']).toBe(runId);
    await finished;
    await t.bus.idle();
  });

  it('PLQ-414: the caller pays; an exhausted limit offers a handoff instead of a fallback', async () => {
    runs.length = 0;
    agentScript = () => ({ events: [], result: { runId: crypto.randomUUID(), status: 'succeeded', result: 'Plan ready', error: null } });
    const ch = (await api<{ channel: ChannelSummary }>('POST', '/channels', ala.token, { name: 'platnik' })).body.channel;
    await api('POST', `/channels/${ch.id}/join`, bob.token);
    const ok = t.bus.waitFor('chat.message.streaming', (p) => p.channelId === ch.id && p.done);
    await api('POST', `/channels/${ch.id}/messages`, bob.token, { body: `${mentionMarkup('agent', AGENT_ID, 'Code Reviewer')} plan?` });
    const okDone = await ok;
    await t.bus.idle();
    expect(runs.at(-1)!.options.actingUserId).toBe(bob.id);
    const paid = await api<{ message: Message }>('GET', `/messages/${okDone.messageId}`, ala.token);
    expect(paid.body.message.metadata).toMatchObject({ payerId: bob.id });
    expect(paid.body.message.metadata['payerBlocked']).toBeUndefined();

    agentScript = () => ({ events: [], result: { runId: crypto.randomUUID(), status: 'failed', result: null, error: 'The Claude account usage limit is used up; wait for the limit reset.' } });
    const blocked = t.bus.waitFor('chat.message.streaming', (p) => p.channelId === ch.id && p.done);
    await api('POST', `/channels/${ch.id}/messages`, bob.token, { body: `${mentionMarkup('agent', AGENT_ID, 'Code Reviewer')} once more` });
    const done = await blocked;
    await t.bus.idle();
    // one run, on Bob's account: nobody else's
    expect(runs.filter((r) => r.options.actingUserId !== bob.id)).toHaveLength(0);
    expect(done.text).toContain('the Claude limit of Bob Nowak is used up');
    const msg = await api<{ message: Message }>('GET', `/messages/${done.messageId}`, ala.token);
    expect(msg.body.message.metadata).toMatchObject({ payerId: bob.id, payerBlocked: 'limit', status: 'failed' });
  });

  it('does not loop when the agent mentions itself', async () => {
    runs.length = 0;
    agentScript = () => ({
      events: [],
      result: { runId: crypto.randomUUID(), status: 'succeeded', result: `Jestem ${mentionMarkup('agent', AGENT_ID, 'Code Reviewer')}`, error: null },
    });
    const ch = (await api<{ channel: ChannelSummary }>('POST', '/channels', ala.token, { name: 'petla' })).body.channel;
    const finished = t.bus.waitFor('chat.message.streaming', (p) => p.channelId === ch.id && p.done);
    await api('POST', `/channels/${ch.id}/messages`, ala.token, { body: `${mentionMarkup('agent', AGENT_ID, 'Code Reviewer')} introduce yourself` });
    await finished;
    await t.bus.idle();
    expect(runs).toHaveLength(1);
  });
});

describe('message actions', () => {
  it('creates a task with the thread transcript as context', async () => {
    const [project] = await t.db<{ id: string }[]>`INSERT INTO projects (org_id, name, slug) VALUES (${orgId}, 'Sklep', 'sklep') RETURNING id`;
    const ch = (await api<{ channel: ChannelSummary }>('POST', '/channels', ala.token, { name: 'tasks' })).body.channel;
    const root = (await api<{ message: Message }>('POST', `/channels/${ch.id}/messages`, ala.token, { body: 'Payment bug' })).body.message;
    await api('POST', `/channels/${ch.id}/messages`, bob.token, { body: 'Confirmed, 500 from the API', threadId: root.id });
    const res = await api<{ task: Task }>('POST', `/messages/${root.id}/task`, bob.token, {
      projectId: project!.id,
      assignee: { kind: 'agent', id: AGENT_ID },
    });
    expect(res.status).toBe(201);
    const [input, actor] = tasksCreated.at(-1)!;
    expect(actor).toEqual({ kind: 'user', id: bob.id });
    expect(input).toMatchObject({ orgId, projectId: project!.id, title: 'Payment bug', assignee: { kind: 'agent', id: AGENT_ID } });
    expect(input.context?.conversation?.transcript).toContain('Confirmed, 500 from the API');
    expect(input.context?.conversation?.threadId).toBe(root.id);
    expect(input.links).toEqual([{ kind: 'message', channelId: ch.id, messageId: root.id }]);
    // confirmation in the thread
    await t.bus.idle();
    const thread = await api<{ replies: Message[] }>('GET', `/messages/${root.id}/thread`, ala.token);
    expect(thread.body.replies.at(-1)!.author.kind).toBe('system');
    expect(thread.body.replies.at(-1)!.body).toContain('#7');

    const single = await api('POST', `/messages/${root.id}/task`, bob.token, { projectId: project!.id, includeThread: false, title: 'Only root' });
    expect(single.status).toBe(201);
    expect(tasksCreated.at(-1)![0].context?.conversation?.transcript).not.toContain('Potwierdzam');
    expect((await api('POST', `/messages/${root.id}/task`, bob.token, { projectId: crypto.randomUUID() })).status).toBe(400);
  });

  it('saves a conversation to knowledge', async () => {
    const ch = (await api<{ channel: ChannelSummary }>('POST', '/channels', ala.token, { name: 'decyzje' })).body.channel;
    const m = (await api<{ message: Message }>('POST', `/channels/${ch.id}/messages`, ala.token, { body: 'We choose Postgres over Mongo' })).body.message;
    const res = await api<{ doc: { id: string } }>('POST', `/messages/${m.id}/knowledge`, ala.token, { scope: 'org', tags: ['ADR'], note: 'Team agreement' });
    expect(res.status).toBe(201);
    const w = knowledgeWrites.at(-1)!;
    expect(w.scope).toEqual({ kind: 'org', orgId });
    expect(w.title).toBe('We choose Postgres over Mongo');
    expect(w.tags).toEqual(['chat', 'adr']);
    expect(w.body).toContain('Team agreement');
    expect(w.body).toContain('We choose Postgres over Mongo');
    expect(w.body).toContain(`/chat/${ch.id}`);
    expect((await api('POST', `/messages/${m.id}/knowledge`, ala.token, { scope: 'project' })).status).toBe(400);
  });

  it('lists task options (agents; workflows when available)', async () => {
    const res = await api<{ agents: { id: string }[]; workflows: unknown[] }>('GET', '/task-options', ala.token);
    expect(res.body.agents.map((a) => a.id)).toEqual([AGENT_ID]);
    expect(res.body.workflows).toEqual([]);
  });
});

describe('service & realtime plumbing', () => {
  it('resolves channel audiences and authorizes channel topics', async () => {
    const priv = (await api<{ channel: ChannelSummary }>('POST', '/channels', ala.token, { name: 'audience', kind: 'private' })).body.channel.id;
    expect(await t.services.chat.getChannelUserIds(priv)).toEqual([ala.id]);
    const { userIds } = await t.bus.resolveAudience({ channel: priv });
    expect([...userIds]).toEqual([ala.id]);
    expect(await t.bus.authorizeTopic(ala.id, `channel:${priv}`)).toBe(true);
    expect(await t.bus.authorizeTopic(bob.id, `channel:${priv}`)).toBe(false);
    expect(await t.bus.authorizeTopic(bob.id, 'channel:not-a-uuid')).toBe(false);
  });

  it('postMessage as an agent from another module', async () => {
    const ch = (await api<{ channel: ChannelSummary }>('POST', '/channels', ala.token, { name: 'z-serwisu' })).body.channel;
    const spy = vi.fn();
    const off = t.bus.on('chat.message.created', spy);
    const msg = await t.services.chat.postMessage({ channelId: ch.id, author: { kind: 'agent', id: AGENT_ID }, body: 'Report ready' });
    off();
    expect(msg.author).toEqual({ kind: 'agent', id: AGENT_ID });
    expect(spy).toHaveBeenCalled();
    const { channelId } = await t.services.chat.ensureDirectChannel({
      orgId,
      members: [
        { kind: 'user', id: bob.id },
        { kind: 'agent', id: AGENT_ID },
      ],
    });
    const tr = await t.services.chat.getThreadTranscript({ messageId: msg.id });
    expect(tr.markdown).toContain('**Code Reviewer** [agent]');
    expect(channelId).toBeTruthy();
  });
});
