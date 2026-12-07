import { readFile } from 'node:fs/promises';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Agent, AgentRunEvent, AgentRunHandle, AgentRunResult, AgentsService, Message, RunAgentOptions } from '@hive/contracts';
import { createTestApp, type TestApp } from '../../../test/helpers.ts';
import { answersAsGuest, asksPlanFirst, buildAgentPrompt, runWhereOf } from './agent-runner.ts';
import { mentionMarkup } from './mentions.ts';
import type { ChannelSummary } from './types.ts';

/**
 * A 1:1 DM stays a 1:1: an agent @mentioned in a private conversation it is not part of answers
 * that turn as a guest (labelled, paid by the sender, private to the DM) and does not join.
 */

let t: TestApp;
let ala: { token: string; id: string };
let bob: { token: string; id: string };
let orgId: string;

const A_ID = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1';
const B_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb2';
const runs: { agentId: string; options: RunAgentOptions }[] = [];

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

const openDm = async (token: string, members: { kind: 'user' | 'agent'; id: string }[]) => {
  const res = await api<{ channel: ChannelSummary }>('POST', '/dms', token, { members });
  expect(res.status).toBe(201);
  return res.body.channel;
};
const members = async (token: string, channelId: string) =>
  (await api<{ members: { kind: string; id: string }[] }>('GET', `/channels/${channelId}/members`, token)).body.members.map((m) => `${m.kind}:${m.id}`).sort();
const messages = async (token: string, channelId: string, conversation?: string) =>
  (await api<{ messages: Message[] }>('GET', `/channels/${channelId}/messages${conversation ? `?conversation=${conversation}` : ''}`, token)).body.messages;

/** post and wait until every agent reply it triggered has finished */
async function postAndSettle(token: string, channelId: string, body: string, replies: number, extra: Record<string, unknown> = {}) {
  let seen = 0;
  const all = new Promise<void>((resolve) => {
    const off = t.bus.on('chat.message.streaming', (p) => {
      if (p.channelId === channelId && p.done && ++seen >= replies) {
        off();
        resolve();
      }
    });
  });
  const res = await api<{ message: Message }>('POST', `/channels/${channelId}/messages`, token, { body, ...extra });
  expect(res.status).toBe(201);
  await all;
  await t.bus.idle();
  return res.body.message;
}

function agent(id: string, slug: string, name: string): Agent {
  const now = new Date().toISOString();
  return {
    id,
    orgId,
    slug,
    name,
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
}

beforeAll(async () => {
  t = await createTestApp({ modules: ['chat'] });
  const a = await t.login('ala@example.com', 'Ala Kowalska');
  const b = await t.login('bob@example.com', 'Bob Nowak');
  ala = { token: a.token, id: a.user.id };
  bob = { token: b.token, id: b.user.id };
  orgId = (await t.identity.listOrgs(ala.id))[0]!.id;
  const list = [agent(A_ID, 'asystent', 'Asystent'), agent(B_ID, 'recenzent', 'Recenzent')];
  const agents: Partial<AgentsService> = {
    getAgent: async (id) => list.find((x) => x.id === id) ?? null,
    listAgents: async () => list,
    getAgentBySlug: async (_o, slug) => list.find((x) => x.slug === slug) ?? null,
    runAgent: async (agentId, options) => {
      runs.push({ agentId, options });
      const text = `Reply from ${agentId === A_ID ? 'A' : 'B'}`;
      return fakeHandle(agentId, { runId: crypto.randomUUID(), status: 'succeeded', result: text, error: null }, [{ type: 'message', text }]);
    },
  };
  t.services.provide('agents', agents as AgentsService);
});

afterAll(() => t.close());

const atB = mentionMarkup('agent', B_ID, 'Recenzent');

describe('guest agents in private conversations', () => {
  it('pure rules: guests only in private conversations, a guest prompt says so', () => {
    expect(answersAsGuest('dm', false)).toBe(true);
    expect(answersAsGuest('group_dm', false)).toBe(true);
    expect(answersAsGuest('dm', true)).toBe(false);
    expect(answersAsGuest('public', false)).toBe(false);
    expect(answersAsGuest('private', false)).toBe(false);
    const p = buildAgentPrompt({ agentName: 'B', where: 'direct message', transcript: '', trigger: { authorName: 'Ala', body: 'hey' }, inThread: false, guest: true });
    expect(p).toContain('as a guest');
    expect(buildAgentPrompt({ agentName: 'B', where: 'x', transcript: '', trigger: { authorName: 'Ala', body: 'hey' }, inThread: false })).not.toContain('guest');
  });

  it('a mention in a 1:1 with an agent: the other agent answers once as a guest and the DM stays 1:1', async () => {
    const dm = await openDm(ala.token, [{ kind: 'agent', id: A_ID }]);
    runs.length = 0;
    const trigger = await postAndSettle(ala.token, dm.id, `${atB} what do you think?`, 2);

    // A (the DM's agent) and B (mentioned) both answered, both on Ala's account
    expect(runs.map((r) => r.agentId).sort()).toEqual([A_ID, B_ID].sort());
    expect(runs.every((r) => r.options.actingUserId === ala.id)).toBe(true);
    const bRun = runs.find((r) => r.agentId === B_ID)!;
    // the guest's run belongs to this DM (private: admins see usage only, PLQ-414)
    expect(bRun.options.context).toMatchObject({ channelId: dm.id, conversationKey: `chat:${dm.id}:main` });
    expect(bRun.options.prompt).toContain('as a guest');
    expect(runs.find((r) => r.agentId === A_ID)!.options.prompt).not.toContain('as a guest');

    const list = await messages(ala.token, dm.id);
    const guestReply = list.find((m) => m.author.kind === 'agent' && m.author.id === B_ID)!;
    expect(guestReply.metadata).toMatchObject({ guest: true, invitedBy: ala.id, payerId: ala.id, inReplyTo: trigger.id, status: 'succeeded' });
    const hostReply = list.find((m) => m.author.kind === 'agent' && m.author.id === A_ID)!;
    expect(hostReply.metadata['guest']).toBeUndefined();

    // B did not join: members, kind and key are unchanged
    expect(await members(ala.token, dm.id)).toEqual([`agent:${A_ID}`, `user:${ala.id}`].sort());
    const after = (await api<{ channel: ChannelSummary }>('GET', `/channels/${dm.id}`, ala.token)).body.channel;
    expect(after.kind).toBe('dm');

    // the next message is again only for A
    runs.length = 0;
    await postAndSettle(ala.token, dm.id, 'and now only to you', 1);
    expect(runs.map((r) => r.agentId)).toEqual([A_ID]);

    // "Send a message" to A still opens this very 1:1; a 1:1 with B is its own conversation
    expect((await openDm(ala.token, [{ kind: 'agent', id: A_ID }])).id).toBe(dm.id);
    const withB = await openDm(ala.token, [{ kind: 'agent', id: B_ID }]);
    expect(withB.id).not.toBe(dm.id);
    expect(withB.kind).toBe('dm');
  });

  it('a guest answers in the DM tab it was called from', async () => {
    const dm = await openDm(ala.token, [{ kind: 'agent', id: A_ID }]);
    const tab = (await api<{ conversation: { id: string } }>('POST', `/channels/${dm.id}/conversations`, ala.token, {})).body.conversation;
    runs.length = 0;
    await postAndSettle(ala.token, dm.id, `${atB} w karcie`, 2, { conversationId: tab.id });
    const inTab = await messages(ala.token, dm.id, tab.id);
    expect(inTab.find((m) => m.author.id === B_ID)).toMatchObject({ conversationId: tab.id, metadata: { guest: true } });
    expect(runs.find((r) => r.agentId === B_ID)!.options.context).toMatchObject({ conversationId: tab.id, conversationKey: `chat:${dm.id}:${tab.id}` });
    expect(await members(ala.token, dm.id)).toEqual([`agent:${A_ID}`, `user:${ala.id}`].sort());
  });

  it('the same in a 1:1 between people: the agent is a guest paid by whoever mentioned it', async () => {
    const dm = await openDm(ala.token, [{ kind: 'user', id: bob.id }]);
    runs.length = 0;
    await postAndSettle(bob.token, dm.id, `${atB} can you help?`, 1);
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({ agentId: B_ID, options: { actingUserId: bob.id } });
    const reply = (await messages(ala.token, dm.id)).find((m) => m.author.id === B_ID)!;
    expect(reply.metadata).toMatchObject({ guest: true, invitedBy: bob.id, payerId: bob.id });
    expect(await members(ala.token, dm.id)).toEqual([`user:${ala.id}`, `user:${bob.id}`].sort());
    // a plain message afterwards does not wake the agent
    runs.length = 0;
    await api('POST', `/channels/${dm.id}/messages`, ala.token, { body: 'thanks' });
    await t.bus.idle();
    expect(runs).toHaveLength(0);
  });

  it('"Create a group conversation": a separate group DM, the 1:1 untouched', async () => {
    const dm = await openDm(ala.token, [{ kind: 'agent', id: A_ID }]);
    const group = await openDm(ala.token, [
      { kind: 'agent', id: A_ID },
      { kind: 'agent', id: B_ID },
    ]);
    expect(group.kind).toBe('group_dm');
    expect(group.id).not.toBe(dm.id);
    // in the group B is a member (group DMs: agents answer when mentioned); not a guest
    runs.length = 0;
    await postAndSettle(ala.token, group.id, `${atB} hi`, 1);
    expect(runs.map((r) => r.agentId)).toEqual([B_ID]);
    expect((await messages(ala.token, group.id)).find((m) => m.author.id === B_ID)?.metadata['guest']).toBeUndefined();
    expect(await members(ala.token, dm.id)).toEqual([`agent:${A_ID}`, `user:${ala.id}`].sort());
  });

  it('channels keep the join-on-mention rule; private conversations refuse new members', async () => {
    const ch = (await api<{ channel: ChannelSummary }>('POST', '/channels', ala.token, { name: 'goscie' })).body.channel;
    await postAndSettle(ala.token, ch.id, `${atB} hey`, 1);
    expect(await members(ala.token, ch.id)).toContain(`agent:${B_ID}`);
    const reply = (await messages(ala.token, ch.id)).find((m) => m.author.id === B_ID);
    expect(reply?.metadata['guest']).toBeUndefined();

    const dm = await openDm(ala.token, [{ kind: 'agent', id: A_ID }]);
    await expect(t.services.chat.addMembers(dm.id, [{ kind: 'agent', id: B_ID }], { kind: 'user', id: ala.id })).rejects.toThrow(/direct conversation/);
  });
});

describe('repair of DMs converted by an old mention (107_chat_dm_mention_guests.sql)', () => {
  it('turns them into the group DM they look like and frees the 1:1', async () => {
    const repair = await readFile(new URL('./migrations/107_chat_dm_mention_guests.sql', import.meta.url), 'utf8');
    // the old behaviour: Bob's 1:1 with A, B joined by a mention: still `dm` under the 1:1 key
    const polluted = await openDm(bob.token, [{ kind: 'agent', id: A_ID }]);
    await t.db`INSERT INTO chat_channel_members (channel_id, member_kind, member_id) VALUES (${polluted.id}, 'agent', ${B_ID})`;
    // …and a people-only 1:1 where the agent joined
    const people = await openDm(bob.token, [{ kind: 'user', id: ala.id }]);
    await t.db`INSERT INTO chat_channel_members (channel_id, member_kind, member_id) VALUES (${people.id}, 'agent', ${B_ID})`;
    // a group DM someone left (members ⊂ key) is not touched
    const cid = await t.login('cid@example.com', 'Cid');
    const left = await openDm(bob.token, [
      { kind: 'user', id: ala.id },
      { kind: 'user', id: cid.user.id },
    ]);
    await api('POST', `/channels/${left.id}/leave`, cid.token);
    const [leftBefore] = await t.db<{ dmKey: string }[]>`SELECT dm_key FROM chat_channels WHERE id = ${left.id}`;
    const historyBefore = (await messages(bob.token, polluted.id)).length;

    await t.db.unsafe(repair);
    await t.db.unsafe(repair); // idempotent

    const fixed = (await api<{ channel: ChannelSummary }>('GET', `/channels/${polluted.id}`, bob.token)).body.channel;
    expect(fixed.kind).toBe('group_dm');
    expect(await members(bob.token, polluted.id)).toEqual([`agent:${A_ID}`, `agent:${B_ID}`, `user:${bob.id}`].sort());
    expect((await messages(bob.token, polluted.id)).length).toBe(historyBefore);
    // "Send a message" to A now opens a fresh 1:1; the 3-way one is what "A + B" resolves to
    const fresh = await openDm(bob.token, [{ kind: 'agent', id: A_ID }]);
    expect(fresh.id).not.toBe(polluted.id);
    expect(fresh.kind).toBe('dm');
    expect(
      (
        await openDm(bob.token, [
          { kind: 'agent', id: A_ID },
          { kind: 'agent', id: B_ID },
        ])
      ).id,
    ).toBe(polluted.id);

    const freshPeople = await openDm(ala.token, [{ kind: 'user', id: bob.id }]);
    expect(freshPeople.id).not.toBe(people.id);
    expect((await api<{ channel: ChannelSummary }>('GET', `/channels/${people.id}`, ala.token)).body.channel.kind).toBe('group_dm');

    const [leftAfter] = await t.db<{ dmKey: string; kind: string }[]>`SELECT dm_key, kind FROM chat_channels WHERE id = ${left.id}`;
    expect(leftAfter).toEqual({ dmKey: leftBefore!.dmKey, kind: 'group_dm' });
  });

  it('a conflicting member set keeps both conversations reachable', async () => {
    const repair = await readFile(new URL('./migrations/107_chat_dm_mention_guests.sql', import.meta.url), 'utf8');
    const dave = await t.login('dave@example.com', 'Dave');
    const group = await openDm(dave.token, [
      { kind: 'agent', id: A_ID },
      { kind: 'agent', id: B_ID },
    ]);
    const polluted = await openDm(dave.token, [{ kind: 'agent', id: A_ID }]);
    await t.db`INSERT INTO chat_channel_members (channel_id, member_kind, member_id) VALUES (${polluted.id}, 'agent', ${B_ID})`;
    await t.db.unsafe(repair);
    const [row] = await t.db<{ dmKey: string; kind: string }[]>`SELECT dm_key, kind FROM chat_channels WHERE id = ${polluted.id}`;
    expect(row!.kind).toBe('group_dm');
    expect(row!.dmKey.endsWith(`#${polluted.id}`)).toBe(true);
    expect(
      (
        await openDm(dave.token, [
          { kind: 'agent', id: A_ID },
          { kind: 'agent', id: B_ID },
        ])
      ).id,
    ).toBe(group.id);
    expect((await openDm(dave.token, [{ kind: 'agent', id: A_ID }])).id).not.toBe(polluted.id);
    // still in Dave's list
    const mine = (await api<{ channels: ChannelSummary[] }>('GET', '/channels', dave.token)).body.channels.map((c) => c.id);
    expect(mine).toEqual(expect.arrayContaining([polluted.id, group.id]));
  });
});

describe('D82: "Plan" in the composer', () => {
  it('starts the agent of this one message plan first; the next message plans only if asked again', async () => {
    const dm = await openDm(ala.token, [{ kind: 'agent', id: A_ID }]);
    runs.length = 0;
    const planned = await postAndSettle(ala.token, dm.id, 'plan the refactor', 1, { planFirst: true });
    expect(runs).toHaveLength(1);
    expect(runs[0]!.options.context?.planFirst).toBe(true);
    expect(planned.metadata['planFirst']).toBe(true);

    runs.length = 0;
    await postAndSettle(ala.token, dm.id, 'and now just do it', 1);
    expect(runs).toHaveLength(1);
    expect(runs[0]!.options.context?.planFirst).toBeUndefined();
  });

  it('only a person asks to plan: an agent message carrying the flag does not', () => {
    expect(asksPlanFirst([{ author: { kind: 'user', id: 'u' }, metadata: { planFirst: true } }])).toBe(true);
    expect(asksPlanFirst([{ author: { kind: 'agent', id: 'a' }, metadata: { planFirst: true } }])).toBe(false);
    expect(asksPlanFirst([{ author: { kind: 'user', id: 'u' }, metadata: { planFirst: 'yes' } }])).toBe(false);
  });
});

describe('D83: device and repository from the composer', () => {
  const DEVICE = 'device:dddddddd-dddd-4ddd-8ddd-dddddddddddd';
  const REPO = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee';

  it("a message passes the sender's device and repository to the run it starts; the next one without them does not", async () => {
    const dm = await openDm(ala.token, [{ kind: 'agent', id: A_ID }]);
    runs.length = 0;
    const sent = await postAndSettle(ala.token, dm.id, 'fix the cart', 1, { runnerTarget: DEVICE, repoId: REPO });
    expect(sent.metadata['runWhere']).toEqual({ runnerTarget: DEVICE, repoId: REPO });
    expect(runs[0]!.options.runnerTarget).toBe(DEVICE);
    expect(runs[0]!.options.context?.repoId).toBe(REPO);

    runs.length = 0;
    await postAndSettle(ala.token, dm.id, 'thanks', 1);
    expect(runs[0]!.options.runnerTarget).toBeUndefined();
    expect(runs[0]!.options.context?.repoId).toBeUndefined();
  });

  it("refuses a malformed target; only the payer's own message counts", async () => {
    const dm = await openDm(ala.token, [{ kind: 'agent', id: A_ID }]);
    expect((await api('POST', `/channels/${dm.id}/messages`, ala.token, { body: 'x', runnerTarget: 'server' })).status).toBe(400);
    expect((await api('POST', `/channels/${dm.id}/messages`, ala.token, { body: 'x', runnerTarget: 'device:../etc' })).status).toBe(400);

    const mine = { author: { kind: 'user' as const, id: 'ala' }, metadata: { runWhere: { runnerTarget: DEVICE, repoId: REPO } } };
    const bobs = { author: { kind: 'user' as const, id: 'bob' }, metadata: { runWhere: { runnerTarget: 'device:bbbb', repoId: 'r2' } } };
    const agents = { author: { kind: 'agent' as const, id: A_ID }, metadata: { runWhere: { runnerTarget: 'device:aaaa' } } };
    expect(runWhereOf([mine, bobs, agents], 'ala')).toEqual({ runnerTarget: DEVICE, repoId: REPO });
    expect(runWhereOf([bobs, agents], 'ala')).toEqual({});
    expect(runWhereOf([{ author: mine.author, metadata: { runWhere: { runnerTarget: 'server' } } }], 'ala')).toEqual({});
  });
});
