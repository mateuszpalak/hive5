import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  isRouterPass,
  mayBecomeRouterPass,
  type Agent,
  type AgentRunEvent,
  type AgentRunHandle,
  type AgentRunResult,
  type AgentsService,
  type Message,
  type QuickJudgeInput,
  type QuickJudgeResult,
  type RouterDecision,
  type RunAgentOptions,
} from '@hive/contracts';
import { createTestApp, type TestApp } from '../../../test/helpers.ts';
import { mentionMarkup } from './mentions.ts';
import { parseJudgeScores, pickCandidates, routable } from './router.ts';
import type { ChannelSummary } from './types.ts';

// ---- pure parts --------------------------------------------------------------------------------

const tester = { id: 't', name: 'Tester', slug: 'tester', role: 'QA, testy regresji', description: 'Pisze i uruchamia testy end-to-end', skills: ['playwright'] };
const writer = { id: 'w', name: 'Copy', slug: 'copywriter', role: 'Teksty marketingowe', description: 'Pisze treści na stronę', skills: [] };

describe('router candidates (code, no model)', () => {
  it('matches role / skill words with Polish inflection, at most 3', () => {
    const c = pickCandidates({ body: 'Czy ktoś odpali testów regresji na stagingu?', agents: [tester, writer], topics: {}, recentAgentIds: new Set() });
    expect(c.map((x) => x.agentId)).toEqual(['t']);
    expect(c[0]!.signals).toEqual(['keyword']);
    const many = Array.from({ length: 5 }, (_, i) => ({ ...tester, id: `t${i}` }));
    expect(pickCandidates({ body: 'testy regresji', agents: many, topics: {}, recentAgentIds: new Set() })).toHaveLength(3);
  });

  it('uses topics set for the agent in the channel and recent participation', () => {
    const c = pickCandidates({ body: 'Mamy nowy cennik na stronę', agents: [tester, writer], topics: { t: ['cennik'] }, recentAgentIds: new Set(['w']) });
    expect(c.map((x) => [x.agentId, x.signals])).toEqual([
      ['t', ['topic']],
      ['w', ['keyword', 'thread']],
    ]);
  });

  it('returns nobody for small talk', () => {
    expect(pickCandidates({ body: 'dzięki, super!', agents: [tester, writer], topics: {}, recentAgentIds: new Set() })).toEqual([]);
  });

  it('parses the judge reply tolerantly and clamps scores', () => {
    const s = parseJudgeScores('```json\n{"scores":[{"id":"a1","score":1.4,"reason":"prosi o testy"},{"id":"zz","score":1},{"id":"a2","score":"0.2"}]}\n```', ['a1', 'a2']);
    expect([...s]).toEqual([
      ['a1', { score: 1, reason: 'prosi o testy' }],
      ['a2', { score: 0.2, reason: '' }],
    ]);
    expect(parseJudgeScores('nie wiem', ['a1']).size).toBe(0);
  });

  it('recognises a pass and hides text that may still become one', () => {
    expect(isRouterPass('[PASS]')).toBe(true);
    expect(isRouterPass(' `[pass]`. ')).toBe(true);
    expect(isRouterPass('[PASS] ale jednak…')).toBe(false);
    expect(mayBecomeRouterPass('[PA')).toBe(true);
    expect(mayBecomeRouterPass('')).toBe(true);
    expect(mayBecomeRouterPass('Jasne')).toBe(false);
  });

  it('looks only at unaddressed human messages in channels', () => {
    const base = { author: { kind: 'user', id: 'u' }, deletedAt: null, mentions: [], metadata: {}, body: 'odpal testy regresji' } as unknown as Message;
    const channel = { kind: 'public', archivedAt: null } as const;
    expect(routable(base, channel)).toBe(true);
    expect(routable({ ...base, mentions: [{ kind: 'user', id: 'x' }] }, channel)).toBe(false);
    expect(routable(base, { kind: 'dm', archivedAt: null })).toBe(false);
    expect(routable({ ...base, author: { kind: 'agent', id: 'a' } }, channel)).toBe(false);
    expect(routable({ ...base, body: '!stop' }, channel)).toBe(false);
  });
});

// ---- end to end (fake agents service and a fake scoring model) ---------------------------------

let t: TestApp;
let ala: { token: string; id: string };
let bob: { token: string; id: string };
let orgId: string;
const AGENT_ID = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const runs: RunAgentOptions[] = [];
const judgeCalls: QuickJudgeInput[] = [];
let judge: (input: QuickJudgeInput) => QuickJudgeResult;
let reply = 'Odpalam testy regresji.';

function handle(text: string): AgentRunHandle {
  const listeners = new Set<(e: AgentRunEvent) => void>();
  let resolve!: (r: AgentRunResult) => void;
  const done = new Promise<AgentRunResult>((r) => (resolve = r));
  const runId = crypto.randomUUID();
  setTimeout(() => {
    for (const l of listeners) l({ type: 'text_delta', text });
    for (const l of listeners) l({ type: 'message', text });
    resolve({ runId, status: 'succeeded', result: text, error: null });
  }, 5);
  return { runId, agentId: AGENT_ID, events: (async function* () {})(), onEvent: (l) => (listeners.add(l), () => listeners.delete(l)), done, cancel: async () => {} };
}

const api = async <T = any>(method: string, url: string, token: string, payload?: unknown): Promise<{ status: number; body: T }> => {
  const res = await t.app.inject({ method: method as 'GET', url: `/api/chat${url}`, headers: t.bearer(token), ...(payload !== undefined ? { payload: payload as object } : {}) });
  return { status: res.statusCode, body: (res.body ? res.json() : undefined) as T };
};

async function channelWithAgent(name: string, router?: object): Promise<ChannelSummary> {
  const ch = (
    await api<{ channel: ChannelSummary }>('POST', '/channels', ala.token, {
      name,
      members: [
        { kind: 'agent', id: AGENT_ID },
        { kind: 'user', id: bob.id },
      ],
    })
  ).body.channel;
  if (router) expect((await api('PATCH', `/channels/${ch.id}`, ala.token, { agentRouter: router })).status).toBe(200);
  return ch;
}

async function post(ch: ChannelSummary, token: string, body: string): Promise<void> {
  await api('POST', `/channels/${ch.id}/messages`, token, { body });
  await t.bus.idle();
  // the turn runs in the background: wait for the fake run to finish and the reply to settle
  await new Promise((r) => setTimeout(r, 40));
  await t.bus.idle();
}

const log = async (ch: ChannelSummary) => (await api<{ decisions: RouterDecision[] }>('GET', `/channels/${ch.id}/router-log`, ala.token)).body.decisions;
const messages = async (ch: ChannelSummary) => (await api<{ messages: Message[] }>('GET', `/channels/${ch.id}/messages`, ala.token)).body.messages;

beforeAll(async () => {
  t = await createTestApp({ modules: ['chat'] });
  const a = await t.login('ala@router.test', 'Ala Router');
  const b = await t.login('bob@router.test', 'Bob Router');
  ala = { token: a.token, id: a.user.id };
  bob = { token: b.token, id: b.user.id };
  orgId = (await t.identity.listOrgs(ala.id))[0]!.id;
  const agent: Agent = {
    id: AGENT_ID,
    orgId,
    slug: 'tester',
    name: 'Tester',
    avatar: null,
    role: 'QA, testy regresji',
    description: 'Pisze i uruchamia testy end-to-end',
    persona: '',
    instructions: '',
    model: 'sonnet',
    provider: 'claude',
    skills: [],
    apps: [],
    permissions: 'read_only',
    knowledgeScope: { kind: 'org' },
    authorId: ala.id,
    version: '1.0.0',
    source: 'custom',
    status: 'idle',
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };
  const agents: Partial<AgentsService> = {
    getAgent: async (id) => (id === AGENT_ID ? agent : null),
    listAgents: async () => [agent],
    getAgentBySlug: async (_o, slug) => (slug === agent.slug ? agent : null),
    runAgent: async (_id, options) => {
      runs.push(options);
      return handle(reply);
    },
    quickJudge: async (input) => {
      judgeCalls.push(input);
      return judge(input);
    },
  };
  t.services.provide('agents', agents as AgentsService);
});

afterAll(() => t.close());

beforeEach(() => {
  runs.length = 0;
  judgeCalls.length = 0;
  reply = 'Odpalam testy regresji.';
  judge = () => ({ ok: true, text: '{"scores":[{"id":"a1","score":0.9,"reason":"prośba o testy regresji"}]}', model: 'haiku' });
});

describe('channel router (idea F3)', () => {
  it('is off by default: an unaddressed message starts nothing', async () => {
    const ch = await channelWithAgent('router-off');
    expect(ch.agentRouter).toEqual({ enabled: false, maxPerHour: 6, topics: {} });
    await post(ch, bob.token, 'Czy ktoś odpali testy regresji?');
    expect(judgeCalls).toHaveLength(0);
    expect(runs).toHaveLength(0);
  });

  it('when on: code picks the candidate, the judge scores it, the agent answers with the reason', async () => {
    const ch = await channelWithAgent('router-on', { enabled: true });
    await post(ch, bob.token, 'Czy ktoś odpali testy regresji?');
    expect(judgeCalls).toHaveLength(1);
    // the author pays for the scoring
    expect(judgeCalls[0]).toMatchObject({ payerUserId: bob.id, provider: 'claude' });
    expect(judgeCalls[0]!.prompt).toContain('a1: Tester');
    expect(runs).toHaveLength(1);
    expect(runs[0]!.actingUserId).toBe(bob.id);
    expect(runs[0]!.prompt).toContain('Nobody mentioned you');
    expect(runs[0]!.context?.runTitle).toMatch(/^No mention in #router-on/);
    const last = (await messages(ch)).at(-1)!;
    expect(last.author).toEqual({ kind: 'agent', id: AGENT_ID });
    expect(last.body).toBe('Odpalam testy regresji.');
    expect(last.metadata['routed']).toMatchObject({ score: 0.9, reason: 'prośba o testy regresji' });
    expect(last.metadata['payerId']).toBe(bob.id);
    const [decision] = await log(ch);
    expect(decision).toMatchObject({ outcome: 'invoked', agentId: AGENT_ID, authorId: bob.id });
    expect(decision!.candidates[0]).toMatchObject({ agentId: AGENT_ID, signals: ['keyword'], score: 0.9 });
  });

  it('a pass posts nothing and is logged as "skipped"', async () => {
    const ch = await channelWithAgent('router-pass', { enabled: true });
    reply = '[PASS]';
    const before = (await messages(ch)).length;
    await post(ch, bob.token, 'Testy regresji przeszły, dzięki wszystkim');
    expect(runs).toHaveLength(1);
    expect((await messages(ch)).length).toBe(before + 1);
    expect((await log(ch))[0]).toMatchObject({ outcome: 'passed' });
  });

  it('below the threshold nobody answers', async () => {
    const ch = await channelWithAgent('router-low', { enabled: true });
    judge = () => ({ ok: true, text: '{"scores":[{"id":"a1","score":0.3,"reason":"rozmowa ludzi"}]}', model: 'haiku' });
    await post(ch, bob.token, 'Bob, jak tam testy u Ciebie?');
    expect(runs).toHaveLength(0);
    expect((await log(ch))[0]).toMatchObject({ outcome: 'below_threshold', score: expect.closeTo(0.3, 5) });
  });

  it('skips silently when the author has no account or no limit', async () => {
    const ch = await channelWithAgent('router-payer', { enabled: true });
    judge = () => ({ ok: false, reason: 'no_account' });
    const before = (await messages(ch)).length;
    await post(ch, bob.token, 'Czy ktoś odpali testy regresji?');
    expect(runs).toHaveLength(0);
    expect((await messages(ch)).length).toBe(before + 1);
    expect((await log(ch))[0]).toMatchObject({ outcome: 'payer_skipped' });
  });

  it('PLQ-571 (D60 f2): no online device of the author: no answer, logged as payer_skipped', async () => {
    const ch = await channelWithAgent('router-no-device', { enabled: true });
    judge = () => ({ ok: false, reason: 'no_device' });
    const before = (await messages(ch)).length;
    await post(ch, bob.token, 'Czy ktoś odpali testy regresji?');
    expect(runs).toHaveLength(0);
    expect((await messages(ch)).length).toBe(before + 1);
    expect((await log(ch))[0]).toMatchObject({ outcome: 'payer_skipped', reason: 'None of the author devices is online' });
    judge = () => ({ ok: false, reason: 'device_outdated', error: 'update' });
    await post(ch, bob.token, 'A ktoś inny odpali testy regresji?');
    expect(runs).toHaveLength(0);
    expect((await log(ch))[0]).toMatchObject({ outcome: 'payer_skipped', reason: 'The author device runs an older Hive5 app' });
  });

  it('mentions keep the old behaviour and never reach the router', async () => {
    const ch = await channelWithAgent('router-mention', { enabled: true });
    await post(ch, bob.token, `${mentionMarkup('user', ala.id, 'Ala Router')} odpalisz testy regresji?`);
    expect(judgeCalls).toHaveLength(0);
    expect(runs).toHaveLength(0);
  });

  it('caps routed turns per channel per hour', async () => {
    const ch = await channelWithAgent('router-cap', { enabled: true, maxPerHour: 1 });
    await post(ch, bob.token, 'Odpal testy regresji');
    await post(ch, bob.token, 'I jeszcze raz testy regresji');
    expect(runs).toHaveLength(1);
    expect((await log(ch))[0]).toMatchObject({ outcome: 'rate_limited' });
  });

  it('only channel managers change the setting and read the log; topics are normalised', async () => {
    const ch = await channelWithAgent('router-perm');
    expect((await api('PATCH', `/channels/${ch.id}`, bob.token, { agentRouter: { enabled: true } })).status).toBe(403);
    expect((await api('GET', `/channels/${ch.id}/router-log`, bob.token)).status).toBe(403);
    const res = await api<{ channel: ChannelSummary }>('PATCH', `/channels/${ch.id}`, ala.token, { agentRouter: { topics: { [AGENT_ID]: [' Cennik ', 'cennik', ''] } } });
    expect(res.body.channel.agentRouter).toEqual({ enabled: false, maxPerHour: 6, topics: { [AGENT_ID]: ['Cennik'] } });
    // a partial patch keeps the rest
    const on = await api<{ channel: ChannelSummary }>('PATCH', `/channels/${ch.id}`, ala.token, { agentRouter: { enabled: true } });
    expect(on.body.channel.agentRouter).toEqual({ enabled: true, maxPerHour: 6, topics: { [AGENT_ID]: ['Cennik'] } });
  });
});
