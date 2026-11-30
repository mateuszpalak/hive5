import { rm } from 'node:fs/promises';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  lessonFromFeedback,
  type AgentFeedbackResult,
  type AgentFeedbackSummary,
  type AgentInstructionProposal,
  type AuthTokenResponse,
  type Channel,
  type ChatService,
  type Id,
  type MemoryItem,
  type Message,
} from '@hive/contracts';
import { createTestApp, type TestApp } from '../../../../test/helpers.ts';
import { buildSystemPrompt } from '../prompt.ts';
import { isPendingSuggestion, replyStylePerson } from '../learning.ts';
import { lessonState, saveLesson } from '../lessons.ts';
import { fakeState, writeFakePlugins } from '../../../../test/fake-provider.ts';

/** Agents learn from people: private feedback → lessons, reply style per person, instruction proposals. */

process.env['HIVE_TEAM_BACKGROUND'] = '0';

const A = '11111111-1111-4111-8111-111111111111';

describe('learning (pure)', () => {
  it('builds a lesson only when there is something to learn', () => {
    expect(lessonFromFeedback({ reasons: [], comment: '  ' })).toBeNull();
    expect(lessonFromFeedback({ reasons: ['too_long', 'tone'], comment: '' })).toBe('Lesson from a reply rating: the reply was too long: write shorter; the tone of the reply did not fit.');
    expect(lessonFromFeedback({ reasons: [], comment: 'Give\nlinks to the PR' })).toBe('Lesson from a reply rating. What to improve: Give links to the PR');
  });

  it('a suggestion of someone else stays out of runs until the owner shares it', () => {
    expect(isPendingSuggestion({ visibility: 'owner', tags: ['lekcja', 'sugestia'] })).toBe(true);
    expect(isPendingSuggestion({ visibility: 'team', tags: ['lekcja', 'sugestia'] })).toBe(false);
    expect(isPendingSuggestion({ visibility: 'owner', tags: ['lekcja'] })).toBe(false);
  });

  it('one lesson rule for every source: the owner shares, anyone else suggests', async () => {
    expect(lessonState({ ownerId: A, authorId: null }, A)).toBe('shared');
    expect(lessonState({ ownerId: null, authorId: A }, A)).toBe('shared');
    expect(lessonState({ ownerId: A, authorId: 'x' }, 'x')).toBe('suggested');
    const calls: unknown[] = [];
    const knowledge = { remember: async (i: unknown) => (calls.push(i), { id: 'm1' }) as never };
    const notified: string[] = [];
    const agent = { id: 'ag', orgId: 'o', name: 'X', ownerId: A, authorId: null };
    expect(await saveLesson(knowledge, { agent, giverId: 'u2', content: ' Shorter ', tags: ['odmowa'], notifyOwner: async (o) => void notified.push(o) })).toEqual({
      state: 'suggested',
      memoryId: 'm1',
    });
    expect(calls[0]).toEqual({ orgId: 'o', owner: { kind: 'agent', id: 'ag' }, content: 'Shorter', tags: ['lekcja', 'odmowa', 'sugestia'], visibility: 'owner' });
    expect(notified).toEqual([A]);
    expect(await saveLesson(knowledge, { agent, giverId: A, content: 'Shorter' })).toEqual({ state: 'shared', memoryId: 'm1' });
    expect(calls[1]).toMatchObject({ tags: ['lekcja'], visibility: 'team' });
    expect(await saveLesson(knowledge, { agent, giverId: A, content: '  ' })).toBeNull();
  });

  it('reply style follows the person behind the run, never a webhook', () => {
    expect(replyStylePerson(null, A)).toBe(A);
    expect(replyStylePerson({ kind: 'webhook' } as never, A)).toBeNull();
    expect(replyStylePerson({ kind: 'event' } as never, A)).toBeNull();
    expect(replyStylePerson({ kind: 'user', actorId: 'x' } as never, A)).toBe('x');
    expect(replyStylePerson({ kind: 'schedule' } as never, A)).toBe(A);
  });

  it('adds the style line to the system prompt', () => {
    const base = {
      agent: { name: 'Bee', role: '', description: '', persona: '', traits: [], instructions: 'Help.', permissions: 'full' as const },
      user: null,
      org: null,
      project: null,
      guidelines: '',
      userMemories: [],
      agentMemories: [],
      context: {},
      skills: [],
      tools: [],
      workspace: { cwd: '/tmp/x', kind: 'scratch' as const },
    };
    expect(buildSystemPrompt(base)).not.toContain('This person chose the reply style');
    expect(buildSystemPrompt({ ...base, replyStyle: 'simple' })).toContain('Reply simply, without jargon');
    expect(buildSystemPrompt({ ...base, replyStyle: 'technical' })).toContain('Reply technically, with details');
  });
});

let t: TestApp;
let pluginsDir: string;
let ala: AuthTokenResponse; // owner of the agent (first user → org owner)
let bartek: AuthTokenResponse; // member
let cezary: AuthTokenResponse; // member, no access to the private channel
let agentId: Id;
let orgId = '';

const channels = new Map<string, Channel & { members: string[] }>();
const messages = new Map<string, Message>();

const fakeChat = {
  getMessage: async (id: string) => messages.get(id) ?? null,
  getChannel: async (id: string) => channels.get(id) ?? null,
  canRead: async (userId: string, id: string) => {
    const c = channels.get(id);
    return Boolean(c && (c.kind === 'public' || c.members.includes(userId)));
  },
  canWrite: async (userId: string, id: string) => fakeChat.canRead(userId, id),
  postMessage: async () => ({ id: crypto.randomUUID() }),
  getChannelUserIds: async (id: string) => channels.get(id)?.members ?? [],
} as unknown as ChatService;

function channel(kind: Channel['kind'], members: string[]): Channel & { members: string[] } {
  const c = { id: crypto.randomUUID(), orgId, kind, name: 'general', topic: '', projectId: null, createdAt: new Date().toISOString(), archivedAt: null, members } as unknown as Channel & {
    members: string[];
  };
  channels.set(c.id, c);
  return c;
}

function agentMessage(ch: Channel, metadata: Record<string, unknown> = {}): Message {
  const m = {
    id: crypto.randomUUID(),
    channelId: ch.id,
    threadId: null,
    author: { kind: 'agent', id: agentId },
    body: 'Long reply…',
    mentions: [],
    attachments: [],
    reactions: [],
    replyCount: 0,
    metadata,
    editedAt: null,
    deletedAt: null,
    createdAt: new Date().toISOString(),
  } as unknown as Message;
  messages.set(m.id, m);
  return m;
}

async function api<T = unknown>(method: string, url: string, token: string, payload?: unknown): Promise<{ status: number; body: T }> {
  const res = await t.app.inject({ method: method as 'GET', url, headers: t.bearer(token), ...(payload !== undefined ? { payload: payload as object } : {}) });
  return { status: res.statusCode, body: (res.body ? res.json() : undefined) as T };
}

const memories = async (token: string) => (await api<{ memories: MemoryItem[] }>('GET', `/api/knowledge/memories?agentId=${agentId}`, token)).body.memories;

type Handle = { runId: string; done: Promise<{ status: string; result: string | null; error: string | null }> };
const agents = () => t.services.agents as unknown as { runAgent(id: string, o: unknown): Promise<Handle> };

beforeAll(async () => {
  pluginsDir = await writeFakePlugins();
  t = await createTestApp({ modules: ['agents', 'knowledge', 'dashboard'], env: { HIVE_PLUGINS_DIR: pluginsDir, HIVE_AGENT_RUNTIME: 'sdk' } });
  t.services.provide('chat', fakeChat);
  ala = await t.login('ala@learning.test', 'Ala');
  bartek = await t.login('bartek@learning.test', 'Bartek');
  cezary = await t.login('cezary@learning.test', 'Cezary');
  orgId = (await t.identity.listOrgs(ala.user.id))[0]!.id;
  const res = await api<{ agent: { id: Id } }>('POST', '/api/agents', ala.token, { name: 'Learner', permissions: 'full', instructions: 'Reply in English.\nBe polite.' });
  agentId = res.body.agent.id;
});

afterAll(async () => {
  await t?.close();
  await rm(pluginsDir, { recursive: true, force: true });
});

describe('feedback on agent replies (F9)', () => {
  it('a 👎 of the owner becomes a shared lesson; 👍 only counts', async () => {
    const ch = channel('public', [ala.user.id, bartek.user.id]);
    const m = agentMessage(ch);
    const up = await api<{ feedback: AgentFeedbackResult }>('PUT', '/api/agents/feedback', ala.token, { messageId: m.id, rating: 'up' });
    expect(up.status).toBe(200);
    expect(up.body.feedback).toEqual({ rating: 'up', lesson: null, memoryId: null });

    const down = await api<{ feedback: AgentFeedbackResult }>('PUT', '/api/agents/feedback', ala.token, {
      messageId: m.id,
      rating: 'down',
      reasons: ['too_long'],
      comment: 'Cut it down to 3 sentences',
    });
    expect(down.body.feedback.lesson).toBe('shared');
    const mine = (await memories(ala.token)).find((x) => x.id === down.body.feedback.memoryId)!;
    expect(mine.visibility).toBe('team');
    expect(mine.tags).toEqual(['lekcja', 'ocena']);
    expect(mine.content).toContain('Cut it down to 3 sentences');
    // everyone who calls the agent sees (and runs use) the shared lesson
    expect((await memories(bartek.token)).some((x) => x.id === mine.id)).toBe(true);

    const ratings = await api<{ ratings: Record<string, string> }>('GET', `/api/agents/feedback/mine?channelId=${ch.id}`, ala.token);
    expect(ratings.body.ratings).toEqual({ [m.id]: 'down' });
  });

  it("someone else's 👎 is a suggestion for the owner, kept out of runs until shared", async () => {
    const ch = channel('public', [ala.user.id, bartek.user.id]);
    const m = agentMessage(ch);
    const res = await api<{ feedback: AgentFeedbackResult }>('PUT', '/api/agents/feedback', bartek.token, { messageId: m.id, rating: 'down', reasons: ['wrong'], comment: 'Check the dates' });
    expect(res.body.feedback.lesson).toBe('suggested');
    const id = res.body.feedback.memoryId!;
    // bartek does not see the pending suggestion; the owner does
    expect((await memories(bartek.token)).some((x) => x.id === id)).toBe(false);
    const forOwner = (await memories(ala.token)).find((x) => x.id === id)!;
    expect(forOwner.visibility).toBe('owner');
    expect(forOwner.tags).toContain('sugestia');

    // a run of the owner does not use it yet
    fakeState().sessions.length = 0;
    await (
      await agents().runAgent(agentId, { prompt: 'hey', actingUserId: ala.user.id })
    ).done;
    expect(fakeState().sessions.at(-1)!.systemPrompt).not.toContain('Check the dates');

    // the owner accepts it ("Share with the team") → every run uses it
    expect((await api('PATCH', `/api/knowledge/memories/${id}?agentId=${agentId}`, ala.token, { visibility: 'team' })).status).toBe(200);
    await (
      await agents().runAgent(agentId, { prompt: 'hey', actingUserId: bartek.user.id })
    ).done;
    expect(fakeState().sessions.at(-1)!.systemPrompt).toContain('Check the dates');

    // withdrawing a 👎 whose lesson the owner already accepted keeps the lesson
    await api('DELETE', `/api/agents/feedback/${m.id}`, bartek.token);
    expect((await memories(ala.token)).some((x) => x.id === id)).toBe(true);
  });

  it('withdrawing a pending suggestion removes it; a 👎 without reasons writes no lesson', async () => {
    const ch = channel('public', [ala.user.id, bartek.user.id]);
    const m = agentMessage(ch);
    const res = await api<{ feedback: AgentFeedbackResult }>('PUT', '/api/agents/feedback', bartek.token, { messageId: m.id, rating: 'down', comment: 'Too few examples' });
    const id = res.body.feedback.memoryId!;
    const plain = await api<{ feedback: AgentFeedbackResult }>('PUT', '/api/agents/feedback', bartek.token, { messageId: m.id, rating: 'down' });
    expect(plain.body.feedback).toEqual({ rating: 'down', lesson: null, memoryId: null });
    expect((await memories(ala.token)).some((x) => x.id === id)).toBe(false);
  });

  it('only readable, finished agent messages can be rated', async () => {
    const priv = channel('private', [ala.user.id]);
    const m = agentMessage(priv);
    expect((await api('PUT', '/api/agents/feedback', cezary.token, { messageId: m.id, rating: 'down' })).status).toBe(404);
    const streaming = agentMessage(priv, { streaming: true });
    expect((await api('PUT', '/api/agents/feedback', ala.token, { messageId: streaming.id, rating: 'up' })).status).toBe(400);
    const human = { ...agentMessage(priv), id: crypto.randomUUID(), author: { kind: 'user', id: ala.user.id } } as Message;
    messages.set(human.id, human);
    expect((await api('PUT', '/api/agents/feedback', ala.token, { messageId: human.id, rating: 'up' })).status).toBe(404);
    expect((await api('GET', `/api/agents/feedback/mine?channelId=${priv.id}`, cezary.token)).body).toEqual({ ratings: {} });
  });

  it('stats are for the owner and admins only', async () => {
    const summary = await api<AgentFeedbackSummary>('GET', `/api/agents/${agentId}/feedback`, ala.token);
    expect(summary.status).toBe(200);
    expect(summary.body.down).toBeGreaterThanOrEqual(1);
    expect(summary.body.reasons.map((r) => r.reason)).toContain('too_long');
    expect(summary.body.recent[0]!.user.name).toBeTruthy();
    expect((await api('GET', `/api/agents/${agentId}/feedback`, bartek.token)).status).toBe(403);
  });
});

describe('reply style per person (F10)', () => {
  it('runs of a person get their style line, others keep the default', async () => {
    expect((await api('PATCH', '/api/me/settings', bartek.token, { agentReplyStyle: 'simple' })).status).toBe(200);
    expect((await api('PATCH', '/api/me/settings', cezary.token, { agentReplyStyle: 'technical' })).status).toBe(200);
    fakeState().sessions.length = 0;
    await (
      await agents().runAgent(agentId, { prompt: 'hey', actingUserId: bartek.user.id })
    ).done;
    await (
      await agents().runAgent(agentId, { prompt: 'hey', actingUserId: cezary.user.id })
    ).done;
    await (
      await agents().runAgent(agentId, { prompt: 'hey', actingUserId: ala.user.id })
    ).done;
    const [b, c, a] = fakeState()
      .sessions.slice(-3)
      .map((s) => s.systemPrompt ?? '');
    expect(b).toContain('Reply simply, without jargon');
    expect(c).toContain('Reply technically, with details');
    expect(a).not.toContain('This person chose the reply style');
  });
});

describe('reply language per person (PLQ-486)', () => {
  it('runs reply in the app language of the person behind them, English by default', async () => {
    expect((await api('PATCH', '/api/me/settings', bartek.token, { locale: 'pl' })).status).toBe(200);
    expect((await api('PATCH', '/api/me/settings', cezary.token, { locale: 'en' })).status).toBe(200);
    expect((await api('PATCH', '/api/me/settings', ala.token, { locale: 'system' })).status).toBe(200);
    fakeState().sessions.length = 0;
    for (const user of [bartek, cezary, ala]) await (await agents().runAgent(agentId, { prompt: 'hey', actingUserId: user.user.id })).done;
    const [b, c, a] = fakeState()
      .sessions.slice(-3)
      .map((s) => s.systemPrompt ?? '');
    expect(b).toContain('Reply in Polish, unless the person writes to you in another language');
    expect(c).toContain('Reply in English, unless the person writes to you in another language');
    expect(a).toContain('Reply in English, unless the person writes to you in another language');
    for (const p of [c, a]) expect(p).not.toContain('Reply in Polish');
  });
});

describe('instruction proposals (F8)', () => {
  const propose = async (instructions: string, actingUserId = bartek.user.id) => {
    const h = await agents().runAgent(agentId, { prompt: `tool:propose_instructions_change ${JSON.stringify({ instructions, rationale: 'Bartek asked for shorter replies' })}`, actingUserId });
    return h.done;
  };
  const pending = async (token = ala.token) => (await api<{ proposals: AgentInstructionProposal[] }>('GET', `/api/agents/${agentId}/proposals?status=pending`, token)).body.proposals;

  it('the agent proposes, the owner sees it on the dashboard and accepts an edited text', async () => {
    const done = await propose('Reply in English.\nBe polite.\nWrite at most 5 sentences.');
    expect(done.status).toBe('succeeded');
    expect(done.result).toContain('is waiting for the decision');
    const [p] = await pending();
    expect(p).toMatchObject({
      status: 'pending',
      proposedInstructions: expect.stringContaining('5 sentences'),
      currentInstructions: 'Reply in English.\nBe polite.',
      proposedBy: { id: bartek.user.id },
    });
    expect((await api('GET', `/api/agents/${agentId}/proposals`, bartek.token)).status).toBe(403);
    expect((await api('POST', `/api/agents/proposals/${p!.id}/decide`, bartek.token, { decision: 'accept' })).status).toBe(403);

    const dash = await api<{ decisions: { kind: string; ref: Record<string, string> }[] }>('GET', '/api/dashboard', ala.token);
    expect(dash.body.decisions.some((d) => d.kind === 'instructions_proposal' && d.ref['proposalId'] === p!.id)).toBe(true);

    const accepted = await api<{ proposal: AgentInstructionProposal }>('POST', `/api/agents/proposals/${p!.id}/decide`, ala.token, {
      decision: 'accept',
      instructions: 'Reply in English.\nBe polite.\nWrite at most 4 sentences.',
    });
    expect(accepted.status).toBe(200);
    expect(accepted.body.proposal).toMatchObject({ status: 'accepted', appliedInstructions: expect.stringContaining('4 sentences'), decidedBy: { id: ala.user.id } });
    const agent = await api<{ agent: { instructions: string } }>('GET', `/api/agents/${agentId}`, ala.token);
    expect(agent.body.agent.instructions).toContain('4 sentences');
    const audit = await t.db<{ action: string }[]>`SELECT action FROM audit_log WHERE target = ${agentId} ORDER BY created_at`;
    expect(audit.map((r) => r.action)).toEqual(expect.arrayContaining(['agent.instructions.proposed', 'agent.instructions.proposal.accepted']));
    // decided once
    expect((await api('POST', `/api/agents/proposals/${p!.id}/decide`, ala.token, { decision: 'reject' })).status).toBe(409);
  });

  it('a newer proposal supersedes the older; rejecting with a reason stores a lesson', async () => {
    await propose('A');
    await propose('B');
    const list = await pending();
    expect(list.map((p) => p.proposedInstructions)).toEqual(['B']);
    const res = await api<{ proposal: AgentInstructionProposal }>('POST', `/api/agents/proposals/${list[0]!.id}/decide`, ala.token, {
      decision: 'reject',
      reason: 'Do not cut the instructions down to one letter',
    });
    expect(res.body.proposal.status).toBe('rejected');
    expect((await memories(bartek.token)).some((m) => m.content.includes('Do not cut the instructions'))).toBe(true);
  });

  it('a proposal that changes nothing is refused', async () => {
    const current = (await api<{ agent: { instructions: string } }>('GET', `/api/agents/${agentId}`, ala.token)).body.agent.instructions;
    const done = await propose(current);
    expect(done.status).toBe('failed');
    expect(await pending()).toEqual([]);
  });
});
