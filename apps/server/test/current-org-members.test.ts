import type { AddressInfo } from 'node:net';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import WebSocket from 'ws';
import type { AgentDetails, AuthTokenResponse, HiveNotification, Id, Reminder, WsServerMessage } from '@hive/contracts';
import { EventBus } from '../src/core/bus.ts';
import type { Chat } from '../src/modules/chat/service.ts';
import { createTestApp, waitUntil, type TestApp } from './helpers.ts';

type EventFrame = Extract<WsServerMessage, { t: 'event' }>;

let t: TestApp;
let chat: Chat;
let ala: AuthTokenResponse;
let bob: AuthTokenResponse;
let firstOrg: Id;
let secondOrg: Id;
let socket: WebSocket;
let frames: WsServerMessage[] = [];

function gate(): { opened: Promise<void>; open: () => void } {
  let open!: () => void;
  const opened = new Promise<void>((resolve) => (open = resolve));
  return { opened, open };
}

async function api<T>(method: 'GET' | 'POST' | 'PATCH' | 'DELETE' | 'PUT', url: string, as: AuthTokenResponse, orgId: Id, payload?: object): Promise<T> {
  const res = await t.app.inject({ method, url, headers: { ...t.bearer(as.token), 'x-hive-org': orgId }, ...(payload ? { payload } : {}) });
  expect(res.statusCode, `${method} ${url}: ${res.body}`).toBeLessThan(300);
  return (res.body ? res.json() : undefined) as T;
}

const createChannel = async (orgId: Id, name: string, kind: 'public' | 'private') =>
  (await api<{ channel: { id: Id } }>('POST', '/api/chat/channels', ala, orgId, { name, kind, members: [{ kind: 'user', id: bob.user.id }] })).channel.id;
const createDm = async (orgId: Id) => (await api<{ channel: { id: Id } }>('POST', '/api/chat/dms', ala, orgId, { members: [{ kind: 'user', id: bob.user.id }] })).channel.id;
const post = (channelId: Id, body: string, extra: object = {}) => chat.createMessage({ channelId, author: { kind: 'user', id: ala.user.id }, body, ...extra });
const removeBob = () => api('DELETE', `/api/orgs/${firstOrg}/members/${bob.user.id}`, ala, firstOrg);
const removalRows = () => t.db`SELECT 1 FROM org_member_removals WHERE org_id = ${firstOrg} AND user_id = ${bob.user.id}`;

async function addBobAgain(): Promise<void> {
  await api('POST', `/api/orgs/${firstOrg}/invites`, ala, firstOrg, { email: bob.user.email });
  await t.login(bob.user.email);
}

async function received(): Promise<WsServerMessage[]> {
  await t.bus.idle();
  const id = crypto.randomUUID();
  socket.send(JSON.stringify({ t: 'ping', id }));
  await waitUntil(() => frames.some((f) => f.t === 'pong' && f.id === id));
  return frames.filter((f) => f.t !== 'pong');
}
const receivedEvents = async () => (await received()).filter((f): f is EventFrame => f.t === 'event');

async function subscribe(topics: string[]): Promise<{ topics: string[]; denied: string[] }> {
  frames = [];
  socket.send(JSON.stringify({ t: 'subscribe', topics }));
  const answer = await waitUntil(() => frames.find((f): f is Extract<WsServerMessage, { t: 'subscribed' }> => f.t === 'subscribed'));
  return { topics: answer.topics, denied: answer.denied };
}

beforeAll(async () => {
  t = await createTestApp({ modules: ['chat', 'agents'] });
  chat = t.services.chat as Chat;
  await t.app.listen({ host: '127.0.0.1', port: 0 });
  ala = await t.login('ala@example.com', 'Ala');
  bob = await t.login('bob@example.com', 'Bob');
  firstOrg = (await t.identity.listOrgs(ala.user.id))[0]!.id;
  const [org] = await t.db<{ id: Id }[]>`INSERT INTO orgs (name, slug) VALUES ('Second', 'second') RETURNING id`;
  secondOrg = org!.id;
  await t.db`INSERT INTO org_members (org_id, user_id, role) VALUES (${secondOrg}, ${ala.user.id}, 'owner'), (${secondOrg}, ${bob.user.id}, 'member')`;
  socket = new WebSocket(`ws://127.0.0.1:${(t.app.server.address() as AddressInfo).port}/ws`, { headers: t.bearer(bob.token) });
  socket.on('message', (raw) => frames.push(JSON.parse((raw as Buffer).toString()) as WsServerMessage));
  await waitUntil(() => frames.some((f) => f.t === 'hello'));
});
afterAll(async () => {
  socket?.close();
  await t?.close();
});
beforeEach(async () => {
  if ((await removalRows()).length) await addBobAgain();
  await received();
  frames = [];
});

describe('delivery to current organization members', () => {
  it('stops channel, DM, notification and typing frames of the left organization and keeps the other one', async () => {
    const channelId = await createChannel(firstOrg, 'left-private', 'private');
    const publicId = await createChannel(firstOrg, 'left-public', 'public');
    const dmId = await createDm(firstOrg);
    const otherDmId = await createDm(secondOrg);
    await api('PUT', `/api/chat/channels/${publicId}/notifications`, bob, firstOrg, { level: 'all' });
    for (const id of [channelId, publicId, dmId]) await post(id, 'before');
    const before = await receivedEvents();
    expect(before.filter((f) => f.type === 'chat.message.created')).toHaveLength(3);
    expect(before.some((f) => f.type === 'notification')).toBe(true);

    await removeBob();
    await received();
    frames = [];
    for (const id of [channelId, publicId, dmId]) await post(id, 'after');
    await t.bus.deliver({ channel: dmId }, { t: 'typing', userId: ala.user.id, channelId: dmId, threadId: null });
    expect(await received()).toEqual([]);

    await post(otherDmId, 'other organization');
    const other = await receivedEvents();
    expect(other.map((f) => f.type)).toEqual(expect.arrayContaining(['chat.message.created', 'notification']));
    expect(await t.db`SELECT 1 FROM chat_channel_members WHERE channel_id = ${dmId} AND member_id = ${bob.user.id}`).toHaveLength(1);
  });

  it('sends nothing for a thread or a hidden conversation tab the person still has rows in', async () => {
    const publicId = await createChannel(firstOrg, 'left-thread', 'public');
    const dmId = await createDm(firstOrg);
    const root = await chat.createMessage({ channelId: publicId, author: { kind: 'user', id: bob.user.id }, body: 'root' });
    const { conversation } = await api<{ conversation: { id: Id } }>('POST', `/api/chat/channels/${dmId}/conversations`, bob, firstOrg, { title: 'Plan' });
    await t.db`
      INSERT INTO chat_conversation_members (conversation_id, user_id, hidden_at) VALUES (${conversation.id}, ${bob.user.id}, now())
      ON CONFLICT (conversation_id, user_id) DO UPDATE SET hidden_at = now()`;
    await removeBob();
    await received();
    frames = [];
    await post(publicId, 'reply', { threadId: root.id });
    await post(dmId, 'in the tab', { conversationId: conversation.id });
    expect(await received()).toEqual([]);
  });

  it('gives nothing to a lookup that started before the removal, and nothing afterwards', async () => {
    const dmId = await createDm(firstOrg);
    chat.audienceCache.invalidate();
    const [snapshotTaken, release] = [gate(), gate()];
    const read = chat.getCurrentChannelUserIds;
    const lookup = vi.spyOn(chat, 'getCurrentChannelUserIds').mockImplementationOnce(async (id) => {
      const beforeRemoval = await read(id);
      snapshotTaken.open();
      await release.opened;
      return beforeRemoval;
    });
    const typing: WsServerMessage = { t: 'typing', userId: ala.user.id, channelId: dmId, threadId: null };
    const delivery = t.bus.deliver({ channel: dmId }, typing);
    await snapshotTaken.opened;
    let removed = false;
    const removal = removeBob().then(() => (removed = true));
    await waitUntil(async () => (await removalRows()).length > 0);
    await new Promise((r) => setTimeout(r, 50));
    expect(removed).toBe(false);
    release.open();
    await Promise.all([delivery, removal]);
    lookup.mockRestore();
    await t.bus.deliver({ channel: dmId }, typing);
    expect((await received()).filter((f) => f.t === 'typing')).toEqual([]);
  });

  it('drops the topics of the left organization, also for a subscription in flight', async () => {
    const publicId = await createChannel(firstOrg, 'left-topic', 'public');
    const otherId = await createChannel(secondOrg, 'kept-topic', 'public');
    const { agent } = await api<{ agent: AgentDetails }>('POST', '/api/agents', ala, firstOrg, { name: 'Helper' });
    const [run] = await t.db<{ id: Id }[]>`
      INSERT INTO agent_runs (agent_id, org_id, acting_user_id, status, prompt, context, provider)
      VALUES (${agent.id}, ${firstOrg}, ${bob.user.id}, 'succeeded', 'x', '{}'::jsonb, 'claude') RETURNING id`;
    const left = [`channel:${publicId}`, `agent.run:${run!.id}`, `org:${firstOrg}`];
    const kept = [`channel:${otherId}`, `org:${secondOrg}`];
    expect(await subscribe([...left, ...kept])).toEqual({ topics: [...left, ...kept], denied: [] });

    const slowTopic = `channel:${await createChannel(firstOrg, 'slow-topic', 'public')}`;
    const [checked, release] = [gate(), gate()];
    const authorize = t.bus.authorizeTopic.bind(t.bus);
    const check = vi.spyOn(t.bus, 'authorizeTopic').mockImplementationOnce(async (userId, topic) => {
      const allowed = await authorize(userId, topic);
      checked.open();
      await release.opened;
      return allowed;
    });
    socket.send(JSON.stringify({ t: 'subscribe', topics: [slowTopic] }));
    await checked.opened;
    await removeBob();
    release.open();
    await waitUntil(() => frames.some((f) => f.t === 'subscribed' && f.denied.includes(slowTopic)));
    check.mockRestore();
    await received();
    frames = [];
    const typing: WsServerMessage = { t: 'typing', userId: ala.user.id, channelId: publicId, threadId: null };
    for (const topic of [...left, slowTopic]) await t.bus.deliver({ topic }, typing);
    expect(await received()).toEqual([]);
    for (const topic of kept) await t.bus.deliver({ topic }, typing);
    expect(await received()).toHaveLength(kept.length);
    expect((await subscribe(left)).denied).toEqual(left);
  });

  it('holds a due reminder back and hides its message until the person returns', async () => {
    const dmId = await createDm(firstOrg);
    const message = await post(dmId, 'private words');
    const reminder = await chat.reminders.create({
      userId: bob.user.id,
      orgId: firstOrg,
      target: { kind: 'message', channelId: dmId, messageId: message.id, threadId: null },
      remindAt: new Date(Date.now() + 60_000),
    });
    expect(reminder.preview?.excerpt).toBe('private words');
    await t.db`UPDATE chat_reminders SET remind_at = now() - interval '1 minute' WHERE id = ${reminder.id}`;
    await removeBob();
    await received();
    frames = [];
    expect(await chat.reminders.fireDue()).toEqual([]);
    expect((await chat.reminders.get(bob.user.id, reminder.id))?.preview).toBeNull();
    expect(await received()).toEqual([]);

    await addBobAgain();
    expect((await chat.reminders.fireDue()).map((r: Reminder) => r.id)).toEqual([reminder.id]);
    expect((await receivedEvents()).some((f) => f.type === 'notification' && (f.payload as { notification: HiveNotification }).notification.kind === 'reminder')).toBe(true);
  });

  it('resumes delivery to the same channels right after the person is added again', async () => {
    const channelId = await createChannel(firstOrg, 'returning', 'private');
    const dmId = await createDm(firstOrg);
    await removeBob();
    for (const id of [channelId, dmId]) await post(id, 'while away');
    await received();
    await addBobAgain();
    frames = [];
    for (const id of [channelId, dmId]) await post(id, 'back');
    const events = await receivedEvents();
    expect(events.filter((f) => f.type === 'chat.message.created')).toHaveLength(2);
    expect(events.some((f) => f.type === 'notification')).toBe(true);
  });
});

describe('EventBus user audience limited to an organization', () => {
  it('keeps only the people the organization has now', async () => {
    const bus = new EventBus();
    expect([...(await bus.resolveAudience({ users: ['u1'], org: 'o1' })).userIds]).toEqual([]);
    bus.registerAudienceResolver('org', async (id) => (id === 'o1' ? ['u1', 'u2'] : []));
    expect([...(await bus.resolveAudience([{ users: ['u1', 'u3'], org: 'o1' }, { users: ['u4'] }])).userIds]).toEqual(['u1', 'u4']);
  });
});
