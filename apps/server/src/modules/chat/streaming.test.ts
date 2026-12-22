import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Id, WsServerMessage } from '@hive/contracts';
import { createTestApp, type TestApp } from '../../../test/helpers.ts';
import { STREAMING_REPLY_SQL } from './agent-runner.ts';
import type { Chat, ChatMessage } from './service.ts';
import { AUDIENCE_TTL_MS, ChannelAudienceCache } from './service/audience-cache.ts';
import type { ChannelSummary } from './types.ts';

function gate(): { opened: Promise<void>; open: () => void } {
  let open!: () => void;
  const opened = new Promise<void>((resolve) => (open = resolve));
  return { opened, open };
}

describe('ChannelAudienceCache', () => {
  it('loads once, never keeps an empty list and expires', async () => {
    let now = 0;
    let members = ['ala'];
    const load = vi.fn(async () => members);
    const cache = new ChannelAudienceCache(load, () => now);
    await cache.userIds('c');
    (await cache.userIds('c')).push('intruder');
    expect(await cache.userIds('c')).toEqual(['ala']);
    expect(load).toHaveBeenCalledTimes(1);
    now = AUDIENCE_TTL_MS;
    members = [];
    expect(await cache.userIds('c')).toEqual([]);
    members = ['bob'];
    expect(await cache.userIds('c')).toEqual(['bob']);
    expect(load).toHaveBeenCalledTimes(3);
  });

  it('reads again when a removal happens while a lookup is in flight', async () => {
    const slow = gate();
    let members = ['ala', 'bob'];
    const load = vi.fn(async () => {
      const snapshot = members;
      if (load.mock.calls.length === 1) await slow.opened;
      return snapshot;
    });
    const cache = new ChannelAudienceCache(load);
    const inFlight = cache.userIds('c');
    await cache.whileRemoving(async () => void (members = ['ala']));
    slow.open();
    expect(await inFlight).toEqual(['ala']);
    expect(await cache.userIds('c')).toEqual(['ala']);
    expect(load).toHaveBeenCalledTimes(2);
  });

  it('makes lookups wait for a running removal, also when it fails', async () => {
    let members = ['ala', 'bob'];
    const load = vi.fn(async () => members);
    const cache = new ChannelAudienceCache(load);
    await cache.userIds('c');
    const commit = gate();
    const removal = cache.whileRemoving(async () => {
      await commit.opened;
      members = ['ala'];
      throw new Error('connection lost');
    });
    const during = cache.userIds('c');
    await new Promise((r) => setImmediate(r));
    expect(load).toHaveBeenCalledTimes(1);
    commit.open();
    await expect(removal).rejects.toThrow('connection lost');
    expect(await during).toEqual(['ala']);
  });
});

describe('streaming against Postgres', () => {
  let t: TestApp;
  let chat: Chat;
  let ala: { token: string; id: Id };
  let bob: { token: string; id: Id };
  let orgId: Id;
  const delivered: Id[][] = [];

  const request = async <T>(method: 'POST' | 'DELETE', url: string, payload?: object): Promise<T> => {
    const res = await t.app.inject({ method, url: `/api/chat${url}`, headers: t.bearer(ala.token), ...(payload ? { payload } : {}) });
    expect(res.statusCode, res.body).toBeLessThan(300);
    return (res.body ? res.json() : undefined) as T;
  };
  const createChannel = async (name: string) => (await request<{ channel: ChannelSummary }>('POST', '/channels', { name, kind: 'private', members: [{ kind: 'user', id: bob.id }] })).channel.id;
  const removeBob = (channelId: Id) => request('DELETE', `/channels/${channelId}/members/user/${bob.id}`);
  const streamFrame = async (channelId: Id): Promise<Id[]> => {
    delivered.length = 0;
    await t.bus.emit('chat.message.streaming', { channelId, messageId: crypto.randomUUID(), text: 'secret', done: false }, { audience: [{ channel: channelId }] });
    return delivered.flat().sort();
  };
  const both = () => [ala.id, bob.id].sort();

  beforeAll(async () => {
    t = await createTestApp({ modules: ['chat'] });
    chat = t.services.chat as Chat;
    const a = await t.login('ala@example.com', 'Ala');
    const b = await t.login('bob@example.com', 'Bob');
    ala = { token: a.token, id: a.user.id };
    bob = { token: b.token, id: b.user.id };
    orgId = (await t.identity.listOrgs(ala.id))[0]!.id;
    t.bus.setTransport({
      sendToUsers: (userIds, message: WsServerMessage) => {
        if (message.t === 'event' && message.type === 'chat.message.streaming') delivered.push([...userIds]);
      },
      sendToTopic: () => {},
    });
  });
  afterAll(() => t.close());

  it('looks the audience up once for many frames and follows additions and removals', async () => {
    const channelId = await createChannel('cached-audience');
    chat.audienceCache.invalidate();
    const lookups = vi.spyOn(chat, 'getCurrentChannelUserIds');
    for (let i = 0; i < 20; i++) expect(await streamFrame(channelId)).toEqual(both());
    expect(lookups).toHaveBeenCalledTimes(1);
    lookups.mockRestore();

    await removeBob(channelId);
    expect(await streamFrame(channelId)).toEqual([ala.id]);
    await request('POST', `/channels/${channelId}/members`, { members: [{ kind: 'user', id: bob.id }] });
    expect(await streamFrame(channelId)).toEqual(both());
  });

  it('sends a removed member nothing when the lookup started before the removal', async () => {
    const channelId = await createChannel('removal-race');
    const read = chat.getCurrentChannelUserIds;
    chat.audienceCache.invalidate();
    const [snapshotTaken, release] = [gate(), gate()];
    const lookups = vi.spyOn(chat, 'getCurrentChannelUserIds').mockImplementationOnce(async (id) => {
      const beforeRemoval = await read(id);
      snapshotTaken.open();
      await release.opened;
      return beforeRemoval;
    });
    const frame = streamFrame(channelId);
    await snapshotTaken.opened;
    await removeBob(channelId);
    release.open();
    expect(await frame).toEqual([ala.id]);
    expect(await streamFrame(channelId)).toEqual([ala.id]);
    lookups.mockRestore();
  });

  it('adds a new org member to the cached audience of the default channel', async () => {
    await chat.ensureDefaults(orgId, ala.id);
    const [general] = await t.db<{ id: Id }[]>`SELECT id FROM chat_channels WHERE org_id = ${orgId} AND is_default`;
    await streamFrame(general!.id);
    const carol = await t.login('carol@example.com', 'Carol');
    await chat.ensureDefaults(orgId, carol.user.id);
    expect(await streamFrame(general!.id)).toContain(carol.user.id);
  });

  it('reads the same thread context as slicing the whole thread', async () => {
    const channelId = await createChannel('long-thread');
    const root = await chat.createMessage({ channelId, author: { kind: 'user', id: ala.id }, body: 'root' });
    const replies: ChatMessage[] = [];
    for (let i = 0; i < 12; i++) replies.push(await chat.createMessage({ channelId, threadId: root.id, author: { kind: 'user', id: ala.id }, body: `reply ${i}` }));
    await chat.toggleReaction(ala.id, replies[11]!.id, '👍');
    await chat.deleteMessage(ala.id, replies[4]!.id);
    await chat.deleteMessage(ala.id, replies[10]!.id);

    const wholeThreadSliced = async (threadId: Id, limit: number) => {
      const thread = await chat.getThread(threadId);
      return thread ? [thread.root, ...thread.replies].slice(-limit) : [];
    };
    const expectSame = async () => {
      for (const threadId of [root.id, replies[2]!.id, crypto.randomUUID()])
        for (const limit of [1, 5, 9, 10, 11, 12, 30]) expect(await chat.recentContext(channelId, threadId, limit), `limit ${limit}`).toEqual(await wholeThreadSliced(threadId, limit));
    };
    await expectSame();
    expect((await chat.recentContext(channelId, root.id, 10)).map((m) => m.body)).not.toContain('root');
    expect((await chat.recentContext(channelId, root.id, 11)).map((m) => m.body)).toEqual(['root', ...[0, 1, 2, 3, 5, 6, 7, 8, 9, 11].map((i) => `reply ${i}`)]);
    await chat.deleteMessage(ala.id, root.id);
    await expectSame();
  });

  it('finds the streaming reply of a run through the partial index', async () => {
    const channelId = await createChannel('many-runs');
    await t.db`
      INSERT INTO chat_messages (org_id, channel_id, author_kind, author_id, body, metadata)
      SELECT ${orgId}, ${channelId}, 'agent', gen_random_uuid(), 'reply ' || n,
             CASE WHEN n % 3 = 0 THEN jsonb_build_object('clientId', gen_random_uuid())
                  ELSE jsonb_build_object('runId', gen_random_uuid(), 'streaming', n % 1000 = 1, 'status', 'succeeded') END
      FROM generate_series(1, 20000) n`;
    await t.db`ANALYZE chat_messages`;
    const [target] = await t.db<{ id: Id; runId: string }[]>`
      SELECT id, metadata ->> 'runId' AS run_id FROM chat_messages WHERE channel_id = ${channelId} AND metadata @> '{"streaming": true}'::jsonb LIMIT 1`;
    expect(await t.db.unsafe(STREAMING_REPLY_SQL, [target!.runId])).toEqual([{ id: target!.id }]);

    const planOf = (rows: Iterable<Record<string, unknown>>) => [...rows].map((r) => Object.values(r)[0]).join('\n');
    expect(planOf(await t.db.unsafe(`EXPLAIN ${STREAMING_REPLY_SQL}`, [target!.runId]))).toContain('chat_messages_streaming_run_idx');
    const connection = await t.db.reserve();
    try {
      await connection.unsafe('SET plan_cache_mode = force_generic_plan');
      await connection.unsafe(`PREPARE streaming_reply(text) AS ${STREAMING_REPLY_SQL}`);
      const generic = planOf(await connection.unsafe(`EXPLAIN EXECUTE streaming_reply('${target!.runId}')`));
      expect(generic).toContain('chat_messages_streaming_run_idx');
      expect(generic).toContain('$1');
      await connection.unsafe('DEALLOCATE streaming_reply');
      await connection.unsafe('RESET plan_cache_mode');
    } finally {
      connection.release();
    }
  });
});
