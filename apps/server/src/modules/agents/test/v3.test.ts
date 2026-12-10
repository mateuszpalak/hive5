import { rm } from 'node:fs/promises';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AgentActivityRow, AgentTurnUsage, AuthTokenResponse, Channel, ChatService, KnowledgeService, Message, UsageReport, UsageTotals } from '@hive/contracts';
import { createTestApp, type TestApp } from '../../../../test/helpers.ts';
import { renderServerMessage } from '../../../sdk.ts';
import { activityFromEvents, ActivityTracker, approvalObject, countOf, isTestCommand, lineDiff, testCounts } from '../activity.ts';
import { agentsDashboard } from '../dashboard.ts';
import { buildGuardSpec, extractAcceptanceCriteria, guardSettingsOf, reinjectContext } from '../guards.ts';
import { capabilitiesFor, decideInvocation, deriveProvenance, parseOwnerCommand } from '../policy.ts';
import type { AgentDetails, AgentRunDetails, PersistedRunEvent } from '../types.ts';
import { dayKeys, TurnCostTracker } from '../usage.ts';
import { fakeState, writeFakePlugins } from '../../../../test/fake-provider.ts';

/** PLAN §15.1 p.3, p.4, p.8, p.13: agent safeguards, guard hooks, usage and readable activity. */

const OWNER = '11111111-1111-4111-8111-111111111111';
const OTHER = '22222222-2222-4222-8222-222222222222';

describe('owner commands and invocation policy (pure)', () => {
  it('parses !stop / !reset / !off / !on only as a whole message', () => {
    expect(parseOwnerCommand('@[Reviewer](agent:3f2b1c9a-1111-4111-8111-111111111111) !stop')).toBe('stop');
    expect(parseOwnerCommand('!RESET')).toBe('reset');
    expect(parseOwnerCommand('  !off.  ')).toBe('off');
    expect(parseOwnerCommand('@reviewer !on')).toBe('on');
    expect(parseOwnerCommand('Please, !stop do not do that')).toBeNull();
    expect(parseOwnerCommand('!stopping')).toBeNull();
    expect(parseOwnerCommand('Do it!')).toBeNull();
  });

  it('decides who may start the agent', () => {
    const agent = (mode: 'owner' | 'allowlist' | 'channel_members' | 'nobody', extra: Partial<AgentDetails> = {}) =>
      ({ ownerId: OWNER, authorId: OWNER, invocationPolicy: { mode, allowlist: [OTHER] }, disabledAt: null, ...extra }) as AgentDetails;
    const chat = (a: AgentDetails, callerId: string, member = true) => decideInvocation({ agent: a, callerId, callerIsAdmin: false, via: 'chat', callerIsChannelMember: member }).allowed;
    const other = (a: AgentDetails, callerId: string) => decideInvocation({ agent: a, callerId, callerIsAdmin: false, via: 'other', callerIsChannelMember: false }).allowed;

    expect(chat(agent('owner'), OWNER)).toBe(true);
    expect(chat(agent('owner'), OTHER)).toBe(false);
    expect(chat(agent('allowlist'), OTHER)).toBe(true);
    expect(chat(agent('allowlist', { invocationPolicy: { mode: 'allowlist', allowlist: [] } }), OTHER)).toBe(false);
    expect(chat(agent('channel_members'), OTHER, true)).toBe(true);
    expect(chat(agent('channel_members'), OTHER, false)).toBe(false);
    expect(chat(agent('nobody'), OWNER)).toBe(true); // the owner always may
    expect(chat(agent('nobody'), OTHER)).toBe(false);
    // workflows / automations of the owner always work; of others only under the open policy or allowlist
    expect(other(agent('nobody'), OWNER)).toBe(true);
    expect(other(agent('nobody'), OTHER)).toBe(false);
    expect(other(agent('owner'), OTHER)).toBe(false);
    expect(other(agent('channel_members'), OTHER)).toBe(true);
    // !off blocks everything, the owner included
    expect(decideInvocation({ agent: agent('channel_members', { disabledAt: '2026-01-01T00:00:00Z' }), callerId: OWNER, callerIsAdmin: false, via: 'other', callerIsChannelMember: true })).toEqual({
      allowed: false,
      reason: 'disabled',
    });
    // an agent without an owner: admins stand in for the owner
    expect(decideInvocation({ agent: agent('owner', { ownerId: null, authorId: null }), callerId: OTHER, callerIsAdmin: true, via: 'chat', callerIsChannelMember: true }).allowed).toBe(true);
  });

  it('derives provenance: onBehalfOfOwner is never trusted from the caller', () => {
    const base = { agentOwnerId: OWNER };
    expect(deriveProvenance({ ...base, actingUserId: OWNER, context: {} })).toEqual({ kind: 'user', actorId: OWNER, onBehalfOfOwner: true });
    expect(deriveProvenance({ ...base, actingUserId: OTHER, context: {} }).onBehalfOfOwner).toBe(false);
    expect(deriveProvenance({ ...base, actingUserId: OWNER, context: { workflowRunId: 'w1' } })).toEqual({ kind: 'workflow', sourceId: 'w1', onBehalfOfOwner: true });
    // a workflow started by someone else does not carry the agent owner's authority
    expect(deriveProvenance({ ...base, actingUserId: OTHER, context: { workflowRunId: 'w1' } }).onBehalfOfOwner).toBe(false);
    // automations without an explicit provenance are treated as untrusted events
    expect(deriveProvenance({ ...base, actingUserId: OWNER, context: { automationId: 'a1' } })).toEqual({ kind: 'event', sourceId: 'a1', onBehalfOfOwner: false });
    // explicit provenance: kind honoured, authority recomputed (a webhook never gets it)
    expect(deriveProvenance({ ...base, actingUserId: OWNER, context: { provenance: { kind: 'webhook', sourceId: 'delivery-1', onBehalfOfOwner: true } } })).toEqual({
      kind: 'webhook',
      sourceId: 'delivery-1',
      onBehalfOfOwner: false,
    });
    expect(deriveProvenance({ ...base, actingUserId: OWNER, context: { provenance: { kind: 'schedule', sourceId: 'a1', onBehalfOfOwner: true } } }).onBehalfOfOwner).toBe(true);
    // the actor of a "user" provenance is kept (never rewritten to the acting user); authority is recomputed
    expect(deriveProvenance({ ...base, actingUserId: OTHER, context: { provenance: { kind: 'user', actorId: OWNER, onBehalfOfOwner: true } } })).toMatchObject({
      actorId: OWNER,
      onBehalfOfOwner: false,
    });
    // an admin's manual run of the owner's automation executes on the owner's account: a third person's run
    const ADMIN = 'admin-1';
    const adminRun = deriveProvenance({
      ...base,
      actingUserId: OWNER,
      context: { automationId: 'a1', provenance: { kind: 'user', actorId: ADMIN, sourceId: 'automation:a1', onBehalfOfOwner: false } },
    });
    expect(adminRun).toEqual({ kind: 'user', actorId: ADMIN, sourceId: 'automation:a1', onBehalfOfOwner: false });
    expect(capabilitiesFor(adminRun, OWNER)).toEqual({
      ownerAuthority: false,
      agentMemory: false,
      agentPrivateMemory: false,
      personalMemory: false,
      postAnywhere: false,
      resume: false,
      autoApproveTools: false,
    });
    // chat: agent → agent chains inherit an untrusted parent
    const chatTrigger = { messageId: 'm1', authorKind: 'agent' as const, authorId: 'agent-a', parentRunId: 'r0' };
    expect(deriveProvenance({ ...base, actingUserId: OWNER, context: {}, chatTrigger, parentProvenance: { kind: 'webhook', onBehalfOfOwner: false } })).toEqual({
      kind: 'agent',
      actorId: 'agent-a',
      sourceId: 'r0',
      onBehalfOfOwner: false,
    });
    expect(deriveProvenance({ ...base, actingUserId: OWNER, context: {}, chatTrigger, parentProvenance: { kind: 'user', actorId: OWNER, onBehalfOfOwner: true } }).onBehalfOfOwner).toBe(true);
  });

  it('maps provenance to capabilities', () => {
    expect(capabilitiesFor(null, OWNER)).toMatchObject({ ownerAuthority: true, agentMemory: true, personalMemory: true });
    // the owner themselves
    expect(capabilitiesFor({ kind: 'user', actorId: OWNER, onBehalfOfOwner: true }, OWNER)).toMatchObject({ agentMemory: true, personalMemory: true, postAnywhere: true });
    // another person who calls the agent themselves: their own memory and the agent's shared one, not
    // the owner-only memories (PLQ-414)
    expect(capabilitiesFor({ kind: 'user', actorId: OTHER, onBehalfOfOwner: false }, OTHER)).toEqual({
      ownerAuthority: false,
      agentMemory: true,
      agentPrivateMemory: false,
      personalMemory: true,
      postAnywhere: true,
      resume: true,
      autoApproveTools: true,
    });
    // a webhook on the owner's account: nothing owner-only
    expect(capabilitiesFor({ kind: 'webhook', sourceId: 'x', onBehalfOfOwner: false }, OWNER)).toEqual({
      ownerAuthority: false,
      agentMemory: false,
      agentPrivateMemory: false,
      personalMemory: false,
      postAnywhere: false,
      resume: false,
      autoApproveTools: false,
    });
  });
});

describe('guard spec (pure)', () => {
  it('extracts acceptance criteria and builds the re-injected context', () => {
    const md = '# Payments\n\nDescription.\n\n## Acceptance criteria\n- refund within 24 h\n- tests green\n\n## Notes\nnothing';
    expect(extractAcceptanceCriteria(md)).toBe('- refund within 24 h\n- tests green');
    expect(extractAcceptanceCriteria('no criteria')).toBeNull();
    const text = reinjectContext({ prompt: 'Fix refunds', task: { number: 12, title: 'Refunds', description: md, status: 'in_progress' } });
    expect(text).toContain('## Task #12: Refunds');
    expect(text).toContain('## Acceptance criteria\n- refund within 24 h');
  });

  it('turns the reply guard on only for chat runs and respects the agent settings', () => {
    const settings = guardSettingsOf(null);
    expect(settings).toEqual({ todoContinuation: { enabled: true, maxPerPrompt: 3 }, replyGuard: true, reinjectAfterCompact: true });
    expect(buildGuardSpec({ settings, context: { channelId: 'c', chatMessageId: 'm' }, prompt: 'x' }).replyGuard).toBe(true);
    expect(buildGuardSpec({ settings, context: { channelId: 'c' }, prompt: 'x' }).replyGuard).toBe(false);
    const off = buildGuardSpec({ settings: { todoContinuation: { enabled: true, maxPerPrompt: 0 }, replyGuard: false, reinjectAfterCompact: false }, context: {}, prompt: 'x' });
    expect(off).toEqual({ todoContinuation: { enabled: false, maxPerPrompt: 0 }, replyGuard: false, reinject: { enabled: false, context: '' } });
  });
});

describe('readable activity (pure)', () => {
  it('maps tool calls to rows that update in place', () => {
    const t = new ActivityTracker('run1', { cwd: '/ws' });
    expect(t.push(0, { type: 'tool_use', id: 'e1', name: 'Edit', input: { file_path: '/ws/src/pay.ts', old_string: 'a\nb\n', new_string: 'a\nc\nd\n' } })).toEqual([
      expect.objectContaining({ id: 'e1', verb: 'edited', object: 'src/pay.ts', outcome: '+2 −1', status: 'running', detail: { added: 2, removed: 1 } }),
    ]);
    const [done] = t.push(1, { type: 'tool_result', id: 'e1', output: 'ok', isError: false });
    expect(done).toMatchObject({ id: 'e1', status: 'ok', rawRef: { fromSeq: 0, toSeq: 1, toolUseId: 'e1' } });
    t.push(2, { type: 'tool_use', id: 'b1', name: 'Bash', input: { command: 'npx vitest run' } });
    const [tests] = t.push(3, { type: 'tool_result', id: 'b1', output: 'Test Files  1 failed\n Tests  2 failed | 40 passed (42)', isError: true });
    expect(tests).toMatchObject({ verb: 'tested', outcome: '2 errors', status: 'error', detail: { failed: 2, passed: 40 } });
    t.push(4, { type: 'tool_use', id: 'g1', name: 'Grep', input: { pattern: 'refund' } });
    expect(t.push(5, { type: 'tool_result', id: 'g1', output: 'Found 5 files\na\nb', isError: false })[0]).toMatchObject({ verb: 'searched', outcome: '5 results', collapsedKind: 'search' });
    t.push(6, { type: 'tool_use', id: 'r1', name: 'Read', input: { file_path: '/elsewhere/x.ts' } });
    // a failed read is never folded away
    expect(t.push(7, { type: 'tool_result', id: 'r1', output: 'ENOENT', isError: true })[0]).toMatchObject({
      verb: 'read',
      object: '/elsewhere/x.ts',
      status: 'error',
      collapsedKind: null,
      outcome: 'ENOENT',
    });
    t.push(8, { type: 'approval_request', requestId: 'a1', title: 'Run command: rm -rf build' });
    expect(t.push(9, { type: 'status', status: 'running' })[0]).toMatchObject({ verb: 'asked', status: 'ok' });
    t.push(10, { type: 'message', text: 'Done, I fixed the refunds.' });
    const finished = t.push(11, { type: 'done', result: 'Done', status: 'succeeded' });
    expect(finished.at(-1)).toMatchObject({ verb: 'replied', outcome: 'Done, I fixed the refunds.' });
    expect(t.rows().map((r) => r.verb)).toEqual(['edited', 'tested', 'searched', 'read', 'asked', 'replied']);
  });

  it('puts a permission request before its tool row and shows a command outcome', () => {
    const t = new ActivityTracker('run2', { cwd: '/ws' });
    t.push(0, { type: 'tool_use', id: 'b1', name: 'Bash', input: { command: 'echo smoke' } });
    const [asked] = t.push(1, { type: 'approval_request', requestId: 'a1', title: 'Run command: echo smoke' });
    expect(asked).toMatchObject({ verb: 'asked', object: 'run command "echo smoke"', detail: { forRowId: 'b1' } });
    t.push(2, { type: 'status', status: 'running' });
    expect(t.push(3, { type: 'tool_result', id: 'b1', output: 'smoke', isError: false })[0]).toMatchObject({ verb: 'ran', outcome: 'OK', detail: { exitCode: 0 } });
    t.push(4, { type: 'tool_use', id: 'b2', name: 'Bash', input: { command: 'false' } });
    expect(t.push(5, { type: 'tool_result', id: 'b2', output: 'Exit code 1', isError: true })[0]).toMatchObject({ outcome: 'error (code 1)', status: 'error' });
    expect(t.rows().map((r) => [r.verb, r.object])).toEqual([
      ['asked', 'run command "echo smoke"'],
      ['ran', 'echo smoke'],
      ['ran', 'false'],
    ]);
    expect(approvalObject('Run command: echo smoke')).toBe('run command "echo smoke"');
    expect(approvalObject('MCP: tool')).toBe('MCP "tool"');
    expect(approvalObject('Write file')).toBe('write file');
  });

  it('replays persisted events into the same rows', () => {
    const events = [
      { seq: 0, data: { type: 'tool_use' as const, id: 't', name: 'Write', input: { file_path: '/ws/new.md', content: 'a\nb\nc\n' } } },
      { seq: 1, data: { type: 'tool_result' as const, id: 't', output: 'ok', isError: false } },
      { seq: 2, data: { type: 'guard' as const, guard: 'reply_guard' as const, message: 'No reply' } },
      { seq: 3, data: { type: 'error' as const, message: 'Limit used up' } },
    ];
    const rows = activityFromEvents('r', events, { cwd: '/ws' });
    expect(rows.map((r) => [r.verb, r.object, r.outcome, r.status])).toEqual([
      ['created', 'new.md', '+3', 'ok'],
      ['guarded', 'no reply in the chat', 'No reply', 'error'],
      ['failed', null, 'Limit used up', 'error'],
    ]);
  });

  it('sends the words the server writes as message keys next to the English text (PLQ-490)', () => {
    const t = new ActivityTracker('run3', { cwd: '/ws' });
    const [todo] = t.push(0, { type: 'tool_use', id: 'td', name: 'TodoWrite', input: { todos: [{ status: 'completed' }, { status: 'pending' }] } });
    expect(todo).toMatchObject({
      object: 'task list',
      objectI18n: { key: 'activity.object.taskList' },
      outcome: '1 of 2 done',
      outcomeI18n: { key: 'activity.outcome.todos', params: { done: 1, total: 2 } },
    });
    // tool output replaces a key the server wrote earlier
    expect(t.push(1, { type: 'tool_result', id: 'td', output: 'boom', isError: true })[0]).toMatchObject({ outcome: 'boom' });
    expect(t.rows()[0]!.outcomeI18n).toBeUndefined();
    t.push(2, { type: 'tool_use', id: 'g', name: 'Grep', input: { pattern: 'x' } });
    const [grep] = t.push(3, { type: 'tool_result', id: 'g', output: 'Found 3 files', isError: false });
    expect(grep).toMatchObject({ object: 'x', outcome: '3 results', outcomeI18n: { key: 'activity.outcome.results', params: { count: 3 } } });
    expect(grep!.objectI18n).toBeUndefined();
    expect(renderServerMessage('pl', grep!.outcomeI18n!)).toBe('3 wyniki');
    t.push(4, { type: 'tool_use', id: 'k', name: 'mcp__hive__search_knowledge', input: { query: 'refunds' } });
    expect(t.rows().at(-1)).toMatchObject({ object: 'knowledge: refunds', objectI18n: { key: 'activity.object.knowledgeQuery', params: { text: 'refunds' } } });
    expect(renderServerMessage('pl', t.rows().at(-1)!.objectI18n!)).toBe('wiedza: refunds');
    const [guard] = t.push(5, { type: 'guard', guard: 'todo_continuation', message: 'Finish the list' });
    expect(guard).toMatchObject({ object: 'unfinished TODO', objectI18n: { key: 'activity.guard.todo_continuation' }, outcome: 'Finish the list' });
    const stopped = t.push(6, { type: 'done', result: '', status: 'cancelled' });
    expect(stopped.find((r) => r.id === 'k')).toMatchObject({ outcome: 'stopped', outcomeI18n: { key: 'activity.outcome.stopped' } });
  });

  it('helpers: Polish plurals, test commands and counts, line diffs', () => {
    expect([1, 2, 5, 12, 22, 25].map((n) => countOf(n, 'plik', 'pliki', 'plików'))).toEqual(['1 plik', '2 pliki', '5 plików', '12 plików', '22 pliki', '25 plików']);
    expect(isTestCommand('cd app && npm run test -- --run')).toBe(true);
    expect(isTestCommand('cargo test --locked')).toBe(true);
    expect(isTestCommand('npm run build')).toBe(false);
    expect(testCounts('=== 3 failed, 10 passed in 1.2s ===')).toEqual({ failed: 3, passed: 10 });
    expect(testCounts('test result: ok. 7 passed; 0 failed;')).toEqual({ failed: 0, passed: 7 });
    expect(lineDiff('a\nb\n', 'a\nb\nc\n')).toEqual({ added: 1, removed: 0 });
  });
});

describe('usage (pure)', () => {
  it('takes the increase of a cumulative cost as the turn cost', () => {
    const c = new TurnCostTracker();
    expect(c.costOf(0.01)).toBe(0.01);
    expect(c.costOf(0.025)).toBe(0.015);
    expect(c.costOf(0.004)).toBe(0.004); // a new process (recovery)
    expect(c.costOf(undefined)).toBeNull();
  });

  it('lists UTC days', () => {
    expect(dayKeys(new Date('2026-11-24T00:00:00Z'), new Date('2026-11-27T00:00:00Z'))).toEqual(['2026-11-24', '2026-11-25', '2026-11-26']);
  });
});

let t: TestApp;
let ola: AuthTokenResponse; // org owner (admin); creates no agents here
let jan: AuthTokenResponse; // member, owns the agents
let ewa: AuthTokenResponse; // member
let pluginsDir: string;

const channels = new Map<string, Channel>();
const messages = new Map<string, Message>();
const posted: { channelId: string; body: string }[] = [];

function channel(kind: Channel['kind'], members: string[] = []): Channel & { members: string[] } {
  const c = {
    id: crypto.randomUUID(),
    orgId,
    kind,
    name: kind,
    topic: '',
    projectId: null,
    createdBy: jan.user.id,
    createdAt: new Date().toISOString(),
    archivedAt: null,
    members,
  } as unknown as Channel & { members: string[] };
  channels.set(c.id, c);
  return c;
}
let orgId = '';

function message(ch: Channel, authorId: string, body: string, extra: Partial<Message> = {}): Message {
  const m = {
    id: crypto.randomUUID(),
    channelId: ch.id,
    threadId: null,
    author: { kind: 'user', id: authorId },
    body,
    mentions: [],
    attachments: [],
    reactions: [],
    metadata: {},
    editedAt: null,
    deletedAt: null,
    createdAt: new Date().toISOString(),
    ...extra,
  } as Message;
  messages.set(m.id, m);
  return m;
}

const fakeChat = {
  getMessage: async (id: string) => messages.get(id) ?? null,
  getChannel: async (id: string) => channels.get(id) ?? null,
  canRead: async (userId: string, id: string) => {
    const c = channels.get(id) as (Channel & { members: string[] }) | undefined;
    return Boolean(c && (c.kind === 'public' || c.members.includes(userId)));
  },
  canWrite: async (userId: string, id: string) => fakeChat.canRead(userId, id),
  postMessage: async (input: { channelId: string; body: string }) => {
    posted.push({ channelId: input.channelId, body: input.body });
    return { id: crypto.randomUUID(), channelId: input.channelId, threadId: null };
  },
} as unknown as ChatService & { canRead(u: string, c: string): Promise<boolean> };

const recalled: string[] = [];
const fakeKnowledge = {
  search: async () => [],
  get: async () => null,
  remember: async (i: { owner: { kind: string } }) => ({ id: crypto.randomUUID(), owner: i.owner }),
  recall: async (i: { owner: { kind: 'user' | 'agent' }; sharedOnly?: boolean }) => {
    recalled.push(i.owner.kind);
    const item = (content: string) => ({ id: crypto.randomUUID(), orgId, owner: i.owner, content, tags: [], createdAt: new Date().toISOString() });
    if (i.owner.kind === 'user') return [item('Private: the Wi-Fi password')];
    // PLQ-414: an owner-only (pre-PLQ-414) memory and a memory shared with the team
    return [item('Shared agent note'), ...(i.sharedOnly ? [] : [item('Owner agent note')])];
  },
  guidelinesFor: async () => ({ docs: [], text: '' }),
} as unknown as KnowledgeService;

async function api<T = unknown>(method: string, url: string, token: string, payload?: unknown): Promise<{ status: number; body: T }> {
  const res = await t.app.inject({ method: method as 'GET', url, headers: t.bearer(token), ...(payload !== undefined ? { payload: payload as object } : {}) });
  return { status: res.statusCode, body: (res.body ? res.json() : undefined) as T };
}

async function createAgent(token: string, extra: Record<string, unknown> = {}): Promise<AgentDetails> {
  const res = await api<{ agent: AgentDetails }>('POST', '/api/agents', token, { name: 'Guardian', permissions: 'full', ...extra });
  expect(res.status).toBe(201);
  return res.body.agent;
}

type Handle = { runId: string; done: Promise<{ status: string; result: string | null; error: string | null }> };
const agents = () => t.services.agents as unknown as { runAgent(id: string, o: unknown): Promise<Handle>; getHandle(id: string): Handle | null };

async function chatRun(agentId: string, ch: Channel, authorId: string, body: string): Promise<Handle> {
  const m = message(ch, authorId, body);
  return agents().runAgent(agentId, { prompt: body, actingUserId: authorId, context: { channelId: ch.id, chatMessageId: m.id, transcript: body } });
}

const detailOf = (d: { restrictions: string[] }) => d.restrictions;

async function runDetail(runId: string) {
  await t.bus.idle();
  return (await api<{ run: AgentRunDetails; events: PersistedRunEvent[]; restrictions: string[] }>('GET', `/api/agents/runs/${runId}`, jan.token)).body;
}

beforeAll(async () => {
  pluginsDir = await writeFakePlugins();
  t = await createTestApp({ modules: ['agents'], env: { HIVE_PLUGINS_DIR: pluginsDir } });
  t.services.provide('chat', fakeChat);
  t.services.provide('knowledge', fakeKnowledge);
  ola = await t.login('ola@example.com', 'Ola');
  jan = await t.login('jan@example.com', 'Jan');
  ewa = await t.login('ewa@example.com', 'Ewa');
  orgId = (await t.identity.listOrgs(jan.user.id))[0]!.id;
});

afterAll(async () => {
  await t?.close();
  await rm(pluginsDir, { recursive: true, force: true });
});

beforeEach(() => {
  const s = fakeState();
  s.connected = true;
  s.sessions.length = 0;
  s.prompts.length = 0;
  posted.length = 0;
  recalled.length = 0;
});

describe('"who can call me" (server-side)', () => {
  it('stores the policy and refuses chat calls of people outside it with a clear message', async () => {
    const agent = await createAgent(jan.token, { invocationPolicy: { mode: 'owner', allowlist: [] } });
    expect(agent).toMatchObject({ ownerId: jan.user.id, invocationPolicy: { mode: 'owner', allowlist: [] }, disabledAt: null });
    const ch = channel('public', [jan.user.id, ewa.user.id]);

    await expect(chatRun(agent.id, ch, ewa.user.id, '@Guardian help')).rejects.toMatchObject({
      status: 403,
      code: 'agent_invocation_denied',
      message: expect.stringContaining('You cannot call this agent'),
    });
    const mine = await chatRun(agent.id, ch, jan.user.id, 'hey');
    expect((await mine.done).status).toBe('succeeded');

    // allowlist: only the owner can change it; non-members are rejected
    expect((await api('PATCH', `/api/agents/${agent.id}`, ewa.token, { invocationPolicy: { mode: 'channel_members', allowlist: [] } })).status).toBe(403);
    expect((await api('PATCH', `/api/agents/${agent.id}`, jan.token, { invocationPolicy: { mode: 'allowlist', allowlist: [crypto.randomUUID()] } })).status).toBe(400);
    const patched = await api<{ agent: AgentDetails }>('PATCH', `/api/agents/${agent.id}`, jan.token, { invocationPolicy: { mode: 'allowlist', allowlist: [ewa.user.id] } });
    expect(patched.body.agent.invocationPolicy).toEqual({ mode: 'allowlist', allowlist: [ewa.user.id] });
    expect((await (await chatRun(agent.id, ch, ewa.user.id, 'now I can')).done).status).toBe('succeeded');
  });

  it('applies to workflow / automation use: the owner always may', async () => {
    const agent = await createAgent(jan.token, { invocationPolicy: { mode: 'nobody', allowlist: [] } });
    await expect(agents().runAgent(agent.id, { prompt: 'step', actingUserId: ewa.user.id, context: { workflowRunId: crypto.randomUUID() } })).rejects.toMatchObject({ status: 403 });
    const own = await agents().runAgent(agent.id, { prompt: 'step', actingUserId: jan.user.id, context: { workflowRunId: crypto.randomUUID() } });
    expect((await own.done).status).toBe('succeeded');
    // the manual run endpoint enforces it too
    const denied = await api<{ error: { message: string } }>('POST', `/api/agents/${agent.id}/runs`, ewa.token, { prompt: 'do it' });
    expect(denied.status).toBe(403);
    expect(denied.body.error.message).toMatch(/Who can call me/);
  });
});

describe('owner commands in the chat', () => {
  it('!stop interrupts the running run, !off disables, !on enables: owner or admin only', async () => {
    const agent = await createAgent(jan.token);
    const ch = channel('public', [jan.user.id, ewa.user.id]);
    const busy = await chatRun(agent.id, ch, jan.user.id, 'wait');
    await new Promise((r) => setTimeout(r, 50));

    await expect(chatRun(agent.id, ch, ewa.user.id, '!stop')).rejects.toMatchObject({ status: 403, message: expect.stringContaining('Only the agent owner') });
    const stop = await chatRun(agent.id, ch, jan.user.id, '@Guardian !stop');
    expect(await stop.done).toMatchObject({ status: 'succeeded', result: expect.stringContaining('Stopped the current run') });
    expect((await busy.done).status).toBe('cancelled');
    const cmdRun = await runDetail(stop.runId);
    expect(cmdRun.run).toMatchObject({ prompt: '!stop', status: 'succeeded', context: expect.objectContaining({ ownerCommand: 'stop' }) });

    const off = await chatRun(agent.id, ch, jan.user.id, '!off');
    expect((await off.done).result).toMatch(/^Turned off the agent Guardian/);
    expect((await api<{ agent: AgentDetails }>('GET', `/api/agents/${agent.id}`, jan.token)).body.agent.disabledAt).toBeTruthy();
    // disabled: chat mentions and workflows are refused, also for the owner
    await expect(chatRun(agent.id, ch, ewa.user.id, 'hey')).rejects.toMatchObject({ code: 'agent_disabled', message: expect.stringContaining('is turned off') });
    await expect(agents().runAgent(agent.id, { prompt: 'x', actingUserId: jan.user.id, context: { workflowRunId: crypto.randomUUID() } })).rejects.toMatchObject({ code: 'agent_disabled' });
    // an org admin may switch it back on
    const on = await chatRun(agent.id, ch, ola.user.id, '!on');
    expect((await on.done).result).toMatch(/^Turned on the agent/);
    expect((await (await chatRun(agent.id, ch, ewa.user.id, 'hey')).done).status).toBe('succeeded');
  });

  it('owner commands are not work: left out of the run history; replies name the agent grammatically', async () => {
    const agent = await createAgent(jan.token);
    const ch = channel('public', [jan.user.id]);
    const work = await agents().runAgent(agent.id, { prompt: 'real work', actingUserId: jan.user.id });
    await work.done;
    const reset = await chatRun(agent.id, ch, jan.user.id, '!reset');
    expect((await reset.done).result).toBe('Starting over: the next conversations with the agent Guardian will not continue the previous sessions.');
    await (
      await chatRun(agent.id, ch, jan.user.id, '!off')
    ).done;
    const again = await chatRun(agent.id, ch, jan.user.id, '!off');
    expect((await again.done).result).toMatch(/^Agent Guardian is already turned off/);
    await (
      await chatRun(agent.id, ch, jan.user.id, '!on')
    ).done;
    const page = await api<{ runs: AgentRunDetails[] }>('GET', `/api/agents/${agent.id}`, jan.token);
    expect(page.body.runs.map((r) => r.prompt)).toEqual(['real work']);
    // the command run itself still opens (the chat links to it)
    expect((await runDetail(reset.runId)).run.prompt).toBe('!reset');
  });

  it('safeguards (owner, who may call, guards, on/off) are the owner’s, not the author’s once handed over', async () => {
    const agent = await createAgent(jan.token);
    // an admin hands the agent over to ewa
    expect((await api('PATCH', `/api/agents/${agent.id}`, ola.token, { ownerId: ewa.user.id })).status).toBe(200);
    // the author can still edit the prompt (the form re-sends unchanged safeguards)…
    const cur = (await api<{ agent: AgentDetails }>('GET', `/api/agents/${agent.id}`, jan.token)).body.agent;
    const edit = await api('PATCH', `/api/agents/${agent.id}`, jan.token, {
      description: 'new description',
      invocationPolicy: cur.invocationPolicy ?? undefined,
      guards: cur.guards ?? undefined,
      ownerId: ewa.user.id,
    });
    expect(edit.status).toBe(200);
    // …but cannot take ownership back, loosen who may call it or switch it off
    const grab = await api<{ error: { message: string } }>('PATCH', `/api/agents/${agent.id}`, jan.token, { ownerId: jan.user.id });
    expect(grab.status).toBe(403);
    expect((await api('PATCH', `/api/agents/${agent.id}`, jan.token, { invocationPolicy: { mode: 'nobody', allowlist: [] } })).status).toBe(403);
    expect((await api('PATCH', `/api/agents/${agent.id}`, jan.token, { disabled: true })).status).toBe(403);
    // the owner can; and hand it back
    expect((await api('PATCH', `/api/agents/${agent.id}`, ewa.token, { invocationPolicy: { mode: 'owner', allowlist: [] } })).status).toBe(200);
    expect((await api('PATCH', `/api/agents/${agent.id}`, ewa.token, { ownerId: jan.user.id })).status).toBe(200);
  });

  it('!reset starts a new session: earlier conversations are not resumed', async () => {
    const agent = await createAgent(jan.token);
    const ch = channel('public', [jan.user.id]);
    const first = await agents().runAgent(agent.id, { prompt: 'first', actingUserId: jan.user.id, context: { conversationKey: 'k1' } });
    await first.done;
    const second = await agents().runAgent(agent.id, { prompt: 'second', actingUserId: jan.user.id, context: { conversationKey: 'k1' } });
    await second.done;
    expect(fakeState().sessions.at(-1)?.resumeSessionId).toBeTruthy();
    await (
      await chatRun(agent.id, ch, jan.user.id, '!reset')
    ).done;
    const third = await agents().runAgent(agent.id, { prompt: 'third', actingUserId: jan.user.id, context: { conversationKey: 'k1' } });
    await third.done;
    expect(fakeState().sessions.at(-1)?.resumeSessionId).toBeUndefined();
  });
});

describe('provenance and owner-only capabilities', () => {
  it('stores the cause of every run and keeps the agent memory out of untrusted runs', async () => {
    const agent = await createAgent(jan.token);
    const own = await agents().runAgent(agent.id, { prompt: 'hey', actingUserId: jan.user.id });
    await own.done;
    expect((await runDetail(own.runId)).run.provenance).toEqual({ kind: 'user', actorId: jan.user.id, onBehalfOfOwner: true });
    expect(fakeState().sessions.at(-1)?.systemPrompt).toContain('Owner agent note');
    // PLQ-434: "full" reaches the executor as ask_first; the server allows everything but stop rules (stop-rules.test.ts)
    expect(fakeState().sessions.at(-1)?.permissionMode).toBe('ask_first');

    // an automation on the owner's account triggered by a webhook
    const hook = await agents().runAgent(agent.id, {
      prompt: 'hey',
      actingUserId: jan.user.id,
      context: { automationId: crypto.randomUUID(), provenance: { kind: 'webhook', sourceId: 'github:delivery-1', onBehalfOfOwner: true } },
    });
    await hook.done;
    const detail = await runDetail(hook.runId);
    expect(detail.run.provenance).toEqual({ kind: 'webhook', sourceId: 'github:delivery-1', onBehalfOfOwner: false });
    expect(detail.restrictions).toEqual(expect.arrayContaining(['without the agent memory and its private knowledge', 'messages only in this conversation and in public channels']));
    const prompt = fakeState().sessions.at(-1)!.systemPrompt;
    // a "full" agent asks before using tools in a webhook-triggered run
    expect(fakeState().sessions.at(-1)?.permissionMode).toBe('ask_first');
    expect(detail.restrictions).toContain('tools need permission (instead of the "full access" mode)');
    expect(prompt).not.toContain('Owner agent note');
    expect(prompt).not.toContain('Private: the Wi-Fi password');

    // PLQ-414 "shared agent": another person who calls the agent gets their own memory AND the
    // agent's shared memory (one agent, one memory for the team), never the owner's personal one
    const ch = channel('public', [jan.user.id, ewa.user.id]);
    await (
      await chatRun(agent.id, ch, ewa.user.id, 'hey')
    ).done;
    const third = fakeState().sessions.at(-1)!.systemPrompt;
    expect(third).toContain('Private: the Wi-Fi password');
    expect(third).toContain('Shared agent note');
    expect(third).not.toContain('Owner agent note');
    const ewaRun = await agents().runAgent(agent.id, { prompt: 'hey', actingUserId: ewa.user.id });
    await ewaRun.done;
    await t.bus.idle();
    expect(detailOf((await api<{ restrictions: string[] }>('GET', `/api/agents/runs/${ewaRun.runId}`, ewa.token)).body)).toContain(
      'only the agent memory shared with the team (without the owner private entries)',
    );
  });

  it('a webhook run cannot post to private channels of the owner', async () => {
    const agent = await createAgent(jan.token);
    const secret = channel('private', [jan.user.id]);
    const open = channel('public', [jan.user.id]);
    const ctx = { automationId: crypto.randomUUID(), provenance: { kind: 'webhook' as const, onBehalfOfOwner: false } };
    const denied = await agents().runAgent(agent.id, { prompt: `tool:post_message ${JSON.stringify({ body: 'secret', channelId: secret.id })}`, actingUserId: jan.user.id, context: ctx });
    expect(await denied.done).toMatchObject({ status: 'failed', result: expect.stringContaining('only in the conversation') });
    const ok = await agents().runAgent(agent.id, { prompt: `tool:post_message ${JSON.stringify({ body: 'public', channelId: open.id })}`, actingUserId: jan.user.id, context: ctx });
    expect((await ok.done).status).toBe('succeeded');
    expect(posted).toEqual([{ channelId: open.id, body: 'public' }]);
    // recall about the agent is refused for the webhook run
    const recall = await agents().runAgent(agent.id, { prompt: 'tool:recall {"about":"agent"}', actingUserId: jan.user.id, context: ctx });
    expect((await recall.done).result).toContain('has no access to the agent memory');
  });
});

describe('guard hooks reach the provider session', () => {
  it('sends the guard spec: reply guard for chat runs, settings from the agent', async () => {
    const agent = await createAgent(jan.token, { guards: { todoContinuation: { enabled: true, maxPerPrompt: 2 }, replyGuard: true, reinjectAfterCompact: true } });
    const ch = channel('public', [jan.user.id]);
    await (
      await chatRun(agent.id, ch, jan.user.id, 'hey')
    ).done;
    expect(fakeState().sessions.at(-1)?.guards).toMatchObject({
      todoContinuation: { enabled: true, maxPerPrompt: 2 },
      replyGuard: true,
      reinject: { enabled: true, context: expect.stringContaining('## Instruction') },
    });
    await (
      await agents().runAgent(agent.id, { prompt: 'hey', actingUserId: jan.user.id })
    ).done;
    expect(fakeState().sessions.at(-1)?.guards?.replyGuard).toBe(false);
    const off = await api<{ agent: AgentDetails }>('PATCH', `/api/agents/${agent.id}`, jan.token, {
      guards: { todoContinuation: { enabled: false, maxPerPrompt: 3 }, replyGuard: false, reinjectAfterCompact: false },
    });
    expect(off.body.agent.guards).toEqual({ todoContinuation: { enabled: false, maxPerPrompt: 3 }, replyGuard: false, reinjectAfterCompact: false });
  });
});

describe('usage per turn and readable activity', () => {
  it('records every turn and reports per run, per day and for the dashboard', async () => {
    const agent = await createAgent(jan.token);
    const h = await agents().runAgent(agent.id, { prompt: 'usage', actingUserId: jan.user.id });
    await h.done;
    await t.bus.idle();
    const run = await api<{ totals: UsageTotals; turns: AgentTurnUsage[] }>('GET', `/api/agents/runs/${h.runId}/usage`, jan.token);
    expect(run.status).toBe(200);
    expect(run.body.turns.map((u) => [u.turn, u.inputTokens, u.outputTokens, u.costUsd])).toEqual([
      [1, 100, 20, 0.01],
      [2, 50, 10, 0.015],
    ]);
    expect(run.body.turns[0]).toMatchObject({ userId: jan.user.id, provider: 'claude', trigger: 'user', cacheReadTokens: 5, cacheWriteTokens: 1 });
    expect(run.body.totals).toMatchObject({ turns: 2, inputTokens: 150, outputTokens: 30, costUsd: 0.025, costPartial: false });
    // other people do not see the cost of someone else's run
    expect((await api('GET', `/api/agents/runs/${h.runId}/usage`, ewa.token)).status).toBe(404);

    const report = await api<UsageReport & { perRun: { runId: string; totals: UsageTotals }[] }>('GET', `/api/agents/${agent.id}/usage?days=7`, jan.token);
    expect(report.body.perDay).toHaveLength(7);
    expect(report.body.perDay.at(-1)?.totals).toMatchObject({ turns: 2, costUsd: 0.025 });
    expect(report.body.perRun).toEqual([expect.objectContaining({ runId: h.runId, totals: expect.objectContaining({ turns: 2 }) })]);
    expect((await api('GET', `/api/agents/${agent.id}/usage`, ewa.token)).status).toBe(403);
    expect((await api<{ agent: AgentDetails }>('GET', `/api/agents/${agent.id}`, jan.token)).body.agent.usage30d).toMatchObject({ turns: 2 });
    expect((await api<{ agent: AgentDetails }>('GET', `/api/agents/${agent.id}`, ewa.token)).body.agent.usage30d).toBeNull();

    // ctx.services.agents.usage + the dashboard counters
    const usage = t.services.agents.usage!;
    expect((await usage.dashboard({ orgId, userId: jan.user.id, isAdmin: false })).today).toMatchObject({ turns: expect.any(Number) });
    const contribution = await agentsDashboard(t.db).collect({ orgId, userId: jan.user.id, role: 'member', projectId: null });
    expect(contribution.counters?.usage).toMatchObject({ scope: 'mine', today: expect.objectContaining({ costUsd: expect.any(Number) }) });
    const mine = await api<UsageReport & { scope: string }>('GET', '/api/agents/usage?days=1', jan.token);
    expect(mine.body).toMatchObject({ scope: 'mine' });
    expect(mine.body.totals.turns).toBeGreaterThanOrEqual(2);
    // a DM of another member with the agent: the owner sees its cost, never its prompt
    const dm = channel('dm', [ewa.user.id]);
    const theirs = await chatRun(agent.id, dm, ewa.user.id, 'usage');
    await theirs.done;
    await t.bus.idle();
    const withDm = await api<{ perRun: { runId: string; prompt: string; private?: boolean; totals: UsageTotals }[] }>('GET', `/api/agents/${agent.id}/usage?days=7`, jan.token);
    expect(withDm.body.perRun.find((r) => r.runId === theirs.runId)).toMatchObject({ prompt: '', private: true, totals: expect.objectContaining({ turns: 2 }) });
    expect(withDm.body.perRun.find((r) => r.runId === h.runId)).toMatchObject({ prompt: 'usage', private: false });
  });

  it('serves readable activity rows and broadcasts them live', async () => {
    const agent = await createAgent(jan.token);
    const live: AgentActivityRow[] = [];
    const off = t.bus.on('agent.activity.row', ({ row }) => void live.push(row));
    const h = await agents().runAgent(agent.id, { prompt: 'activity', actingUserId: jan.user.id });
    await h.done;
    await t.bus.idle();
    off();
    const res = await api<{ rows: AgentActivityRow[] }>('GET', `/api/agents/runs/${h.runId}/activity`, jan.token);
    expect(res.body.rows.map((r) => [r.verb, r.object, r.outcome, r.status, r.collapsedKind])).toEqual([
      ['read', 'src/a.ts', null, 'ok', 'read'],
      ['read', 'src/b.ts', null, 'ok', 'read'],
      ['edited', 'src/pay.ts', '+2 −1', 'ok', null],
      ['tested', 'npm test', '2 errors', 'error', null],
      ['guarded', 'unfinished TODO', 'Unfinished TODO (1)', 'error', null],
      ['replied', null, 'Fixed', 'ok', null],
    ]);
    // live rows: created running, then updated in place with the result
    expect(live.filter((r) => r.id === 'e1').map((r) => r.status)).toEqual(['running', 'ok']);
    expect(live.filter((r) => r.runId === h.runId).at(-1)).toMatchObject({ verb: 'replied' });
  });
});

describe('integration tools: workflow gate opinion and channel canvas (p.3a, p.11)', () => {
  const decisions: Record<string, unknown>[] = [];
  const canvasInputs: Record<string, unknown>[] = [];
  const runId = crypto.randomUUID();

  beforeAll(() => {
    t.services.provide('workflows', {
      getRun: async (id: string) => (id === runId ? { id, orgId } : null),
      decideGateAsAgent: async (input: Record<string, unknown>) => {
        decisions.push(input);
        return { id: runId, orgId, status: 'blocked' };
      },
    } as never);
    t.services.provide('canvas', {
      agentTools: (input: Record<string, unknown>) => {
        canvasInputs.push(input);
        return [{ name: 'canvas_get', description: 'x', readOnly: true, inputSchema: { parse: (v: unknown) => v }, handler: async () => ({ content: { revision: 0 } }) }];
      },
    } as never);
  });

  it('workflow_gate_decide records an opinion of the running agent, never a human approval', async () => {
    const agent = await createAgent(jan.token);
    const run = await agents().runAgent(agent.id, {
      prompt: `tool:workflow_gate_decide ${JSON.stringify({ nodeId: 'gate', decision: 'approve', comment: 'LGTM' })}`,
      actingUserId: jan.user.id,
      context: { workflowRunId: runId },
    });
    const done = await run.done;
    expect(done.status).toBe('succeeded');
    expect(done.result).toContain('does not count as human approval');
    expect(decisions.at(-1)).toEqual({ runId, nodeId: 'gate', agentId: agent.id, decision: 'approve', comment: 'LGTM', onBehalfOfOwner: true });
    // a run without the owner's authority (webhook) may not touch other gates…
    const hookCtx = { automationId: crypto.randomUUID(), provenance: { kind: 'webhook' as const, onBehalfOfOwner: false } };
    const foreign = await agents().runAgent(agent.id, {
      prompt: `tool:workflow_gate_decide ${JSON.stringify({ runId, nodeId: 'gate', decision: 'approve' })}`,
      actingUserId: jan.user.id,
      context: hookCtx,
    });
    expect((await foreign.done).result).toContain('only on a gate of the workflow run you work in');
    // …and its opinion on its own gate is not attributed to the owner
    const ownGate = await agents().runAgent(agent.id, {
      prompt: `tool:workflow_gate_decide ${JSON.stringify({ nodeId: 'gate', decision: 'approve' })}`,
      actingUserId: jan.user.id,
      context: { ...hookCtx, workflowRunId: runId },
    });
    await ownGate.done;
    expect(decisions.at(-1)).toMatchObject({ runId, onBehalfOfOwner: false });
    // a run of another org is refused
    const other = await agents().runAgent(agent.id, {
      prompt: `tool:workflow_gate_decide ${JSON.stringify({ runId: crypto.randomUUID(), nodeId: 'gate', decision: 'reject' })}`,
      actingUserId: jan.user.id,
    });
    expect((await other.done).result).toContain('Workflow run not found');
  });

  it('adds the canvas tools to runs, restricted for runs without the owner authority', async () => {
    const agent = await createAgent(jan.token);
    const ch = channel('public', [jan.user.id]);
    await (
      await chatRun(agent.id, ch, jan.user.id, 'hey')
    ).done;
    expect(
      fakeState()
        .sessions.at(-1)!
        .tools.map((x: { name: string }) => x.name),
    ).toContain('canvas_get');
    expect(canvasInputs.at(-1)).toMatchObject({ orgId, agentId: agent.id, actingUserId: jan.user.id, channelId: ch.id, onlyRunChannelOrPublic: false });
    const ctx = { automationId: crypto.randomUUID(), provenance: { kind: 'webhook' as const, onBehalfOfOwner: false } };
    await (
      await agents().runAgent(agent.id, { prompt: 'hey', actingUserId: jan.user.id, context: ctx })
    ).done;
    expect(canvasInputs.at(-1)).toMatchObject({ onlyRunChannelOrPublic: true, channelId: null });
  });
});

describe('optional modules that are off in the org (PLQ-640, D86)', () => {
  beforeAll(() => {
    if (!t.services.has('canvas')) {
      t.services.provide('canvas', {
        agentTools: () => [{ name: 'canvas_get', description: 'x', readOnly: true, inputSchema: { parse: (v: unknown) => v }, handler: async () => ({ content: { revision: 0 } }) }],
      } as never);
    }
    t.services.provide('a2a', {
      agentTools: () => [{ name: 'list_remote_agents', description: 'x', readOnly: true, inputSchema: { parse: (v: unknown) => v }, handler: async () => ({ content: [] }) }],
    } as never);
  });

  it('leaves out the canvas, remote agent and knowledge base tools while those modules are off, and gives them back', async () => {
    const agent = await createAgent(jan.token);
    const ch = channel('public', [jan.user.id]);
    const run = async () => {
      await (
        await chatRun(agent.id, ch, jan.user.id, 'hey')
      ).done;
      const session = fakeState().sessions.at(-1)! as { tools: { name: string }[]; systemPrompt?: string };
      return { names: session.tools.map((x) => x.name), prompt: session.systemPrompt ?? '' };
    };
    const on = await run();
    expect(on.names).toEqual(expect.arrayContaining(['canvas_get', 'list_remote_agents', 'search_knowledge', 'read_knowledge', 'write_knowledge', 'remember', 'recall']));
    expect(on.prompt).toContain('Save important agreements (`write_knowledge`)');

    // the switch itself is covered by the core tests; here the module list of a test app with
    // only `agents` loaded is faked to say the three modules are off
    const spy = vi.spyOn(t.services.modules, 'offIds').mockImplementation(async (id) => (id === orgId ? ['a2a', 'canvas', 'knowledge'] : []));
    try {
      const off = await run();
      for (const gone of ['canvas_get', 'list_remote_agents', 'search_knowledge', 'read_knowledge', 'write_knowledge', 'search_code', 'read_code']) expect(off.names).not.toContain(gone);
      // memory is the agent's, not the knowledge base (D10, D16): it stays
      expect(off.names).toEqual(expect.arrayContaining(['remember', 'recall']));
      expect(off.prompt).not.toContain('write_knowledge');
      expect(off.prompt).not.toContain('search_code tool');
    } finally {
      spy.mockRestore();
    }
    expect((await run()).names).toEqual(expect.arrayContaining(['canvas_get', 'list_remote_agents', 'search_knowledge']));
  });
});
