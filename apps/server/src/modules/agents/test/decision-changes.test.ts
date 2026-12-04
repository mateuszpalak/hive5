import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  DEFAULT_FLOW_BUDGET,
  agentDecisionSchema,
  type AgentDecision,
  type AgentDecisionChangeConflict,
  type AgentDecisionInput,
  type AuthTokenResponse,
  type Channel,
  type ChangeAgentDecisionResponse,
  type ChatService,
  type HiveEventMap,
  type Id,
  type FlowBudgetState,
  type Message,
  type ResultReview,
  type StartWorkflowRevisionInput,
  type WorkflowRun,
  type WorkflowsService,
  type Task,
  type TasksService,
} from '@hive/contracts';
import { createTestApp, type TestApp } from '../../../../test/helpers.ts';
import { fakeState, writeFakePlugins } from '../../../../test/fake-provider.ts';
import { DecisionChanges, decisionChangeMessage } from '../decision-changes.ts';
import { HttpError, type ModuleContext } from '../../../sdk.ts';

/** PLQ-561 PR 4 (D57): "Change to…" on an agent decision: who, first click wins, the clicker pays, what the agent gets. */

let t: TestApp;
let pluginsDir: string;
let root: string;
let repoDir: string;
let projectId = '';
let ala: AuthTokenResponse; // org owner (admin)
let bartek: AuthTokenResponse; // member: starts the runs (the person decisions are reported to)
let cezary: AuthTokenResponse; // member
let dorota: AuthTokenResponse; // member
let orgId = '';
let agentId = '';

const channels = new Map<string, Channel & { members: string[] }>();
const messages = new Map<string, Message>();
const tasks = new Map<string, Task>();

const fakeChat = {
  getMessage: async (id: string) => messages.get(id) ?? null,
  getChannel: async (id: string) => channels.get(id) ?? null,
  canRead: async (userId: string, id: string) => {
    const c = channels.get(id);
    return Boolean(c && (c.kind === 'public' || c.members.includes(userId)));
  },
  // a read-only public channel: only its members write
  canWrite: async (userId: string, id: string) => Boolean(channels.get(id)?.members.includes(userId)),
  postMessage: async (input: { channelId: string; threadId?: string | null }) => ({ id: crypto.randomUUID(), channelId: input.channelId, threadId: input.threadId ?? null }),
  ensureDirectChannel: async () => ({ channelId: crypto.randomUUID() }),
  getChannelUserIds: async (id: string) => channels.get(id)?.members ?? [],
} as unknown as ChatService;

const fakeTasks = {
  getTask: async (id: string) => tasks.get(id) ?? null,
  createTask: async () => {
    throw new Error('n/a');
  },
  updateTask: async () => {
    throw new Error('n/a');
  },
} as unknown as TasksService;

function channel(kind: Channel['kind'], members: string[]): Channel & { members: string[] } {
  const c = {
    id: crypto.randomUUID(),
    orgId,
    kind,
    name: 'c',
    topic: '',
    projectId: null,
    createdBy: members[0],
    createdAt: new Date().toISOString(),
    archivedAt: null,
    members,
  } as unknown as Channel & {
    members: string[];
  };
  channels.set(c.id, c);
  return c;
}

const git = (args: string[], cwd: string) =>
  execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' },
  }).trim();

type Handle = { runId: string; done: Promise<{ status: string }> };
const agents = () =>
  t.services.agents as unknown as {
    runAgent(id: string, o: unknown): Promise<Handle>;
    recordDecision(input: { runId: Id; decision: AgentDecisionInput }): Promise<AgentDecision>;
    listDecisions(q: { runId: Id }): Promise<AgentDecision[]>;
    getHandle(id: Id): Handle | null;
  };

async function api<T = unknown>(method: string, url: string, token: string, payload?: unknown): Promise<{ status: number; body: T }> {
  const res = await t.app.inject({ method: method as 'GET', url, headers: t.bearer(token), ...(payload !== undefined ? { payload: payload as object } : {}) });
  return { status: res.statusCode, body: (res.body ? res.json() : undefined) as T };
}

type ChangeReply = ChangeAgentDecisionResponse & { error?: { code: string; key?: string; details?: AgentDecisionChangeConflict } };
const change = (token: string, id: Id, body: { key: string; text?: string; requestId?: string; stopRunning?: boolean }) =>
  api<ChangeReply>('POST', `/api/agents/decisions/${id}/change`, token, { requestId: crypto.randomUUID(), ...body });

const longFlow = (by: Id) => ({
  settings: { mode: 'decide_and_report', budget: { ...DEFAULT_FLOW_BUDGET }, toolApprovalPolicy: 'wait', planFirstAtStart: false, resumeAfterReset: true },
  enabledBy: by,
  via: 'app',
});

/** a decide-and-report run of bartek (optionally in a conversation) */
async function longRun(prompt: string, context: Record<string, unknown> = {}, by: AuthTokenResponse = bartek): Promise<Handle> {
  return agents().runAgent(agentId, { prompt, actingUserId: by.user.id, context, longFlow: longFlow(by.user.id) });
}

/** a run started by a chat message of `author` in `ch` (acting user = the author) */
async function chatRun(ch: Channel, author: AuthTokenResponse, body: string): Promise<Handle> {
  const m = {
    id: crypto.randomUUID(),
    channelId: ch.id,
    threadId: null,
    author: { kind: 'user', id: author.user.id },
    body,
    mentions: [],
    attachments: [],
    reactions: [],
    metadata: {},
    createdAt: new Date().toISOString(),
  };
  messages.set(m.id, m as unknown as Message);
  return longRun(body, { channelId: ch.id, chatMessageId: m.id, transcript: body }, author);
}

const decide = (runId: Id, over: Partial<AgentDecisionInput> = {}) =>
  agents().recordDecision({
    runId,
    decision: {
      source: 'request_decision',
      question: 'Which library for dates?',
      options: [
        { key: 'A', label: 'date-fns', recommended: true },
        { key: 'B', label: 'luxon' },
        { key: 'C', label: 'dayjs' },
      ],
      chosenKey: 'A',
      reason: 'Already a dependency.',
      ...over,
    },
  });

async function settled(h: Handle): Promise<void> {
  await h.done;
  await t.bus.idle();
}

async function waitFor<T>(fn: () => Promise<T | null | undefined | false>, ms = 5000): Promise<T> {
  const until = Date.now() + ms;
  while (Date.now() < until) {
    const v = await fn();
    if (v) return v;
    await new Promise((r) => setTimeout(r, 25));
  }
  throw new Error('timeout');
}

const decisionNow = async (id: Id, runId: Id) => (await agents().listDecisions({ runId })).find((d) => d.id === id)!;
const runRow = async (id: Id) =>
  (await t.db<{ actingUserId: Id; executorUserId: Id | null; status: string; prompt: string }[]>`SELECT acting_user_id, executor_user_id, status, prompt FROM agent_runs WHERE id = ${id}`)[0]!;

const changedEvents: HiveEventMap['agent.decision.changed'][] = [];

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'hive-decision-change-'));
  repoDir = join(root, 'repo');
  await mkdir(join(repoDir, 'src'), { recursive: true });
  git(['init', '-q', '-b', 'main'], repoDir);
  await writeFile(join(repoDir, 'src', 'dates.ts'), 'export const lib = "date-fns";\n');
  git(['add', '.'], repoDir);
  git(['commit', '-q', '-m', 'init'], repoDir);
  pluginsDir = await writeFakePlugins();
  t = await createTestApp({ modules: ['agents'], env: { HIVE_PLUGINS_DIR: pluginsDir, HIVE_AGENT_RUNTIME: 'sdk' } });
  t.services.provide('chat', fakeChat);
  t.services.provide('tasks', fakeTasks);
  t.bus.on('agent.decision.changed', (p) => void changedEvents.push(p));
  ala = await t.login('ala@change.test', 'Ala');
  bartek = await t.login('bartek@change.test', 'Bartek');
  cezary = await t.login('cezary@change.test', 'Cezary');
  dorota = await t.login('dorota@change.test', 'Dorota');
  orgId = (await t.identity.listOrgs(ala.user.id))[0]!.id;
  expect(await t.identity.getOrgRole(bartek.user.id, orgId)).toBe('member');
  const res = await api<{ agent: { id: Id } }>('POST', '/api/agents', ala.token, { name: 'Night shift', permissions: 'full' });
  agentId = res.body.agent.id;
  const project = await api<{ project: { id: string } }>('POST', '/api/projects', ala.token, { name: 'Shop', settings: { repoPath: repoDir, defaultBranch: 'main' } });
  projectId = project.body.project.id;
});

afterAll(async () => {
  await t?.close();
  await rm(pluginsDir, { recursive: true, force: true });
  await rm(root, { recursive: true, force: true });
});

beforeEach(async () => {
  const s = fakeState();
  s.connected = true;
  s.sessions.length = 0;
  s.prompts.length = 0;
  changedEvents.length = 0;
  await t.db`DELETE FROM provider_limit_snapshots`;
});

describe('who may change a decision', () => {
  it('refuses personal API tokens, people who cannot see the run, and admins in a DM (D11)', async () => {
    const dm = channel('dm', [bartek.user.id, cezary.user.id]);
    const h = await chatRun(dm, bartek, 'hi');
    await settled(h);
    const d = await decide(h.runId);

    const token = await t.auth.createApiToken(bartek.user.id, 'script');
    const byToken = await change(token.token, d.id, { key: 'B' });
    expect(byToken.status).toBe(403);
    expect(byToken.body.error?.key).toBe('agentDecisionAppOnly');
    // the org owner is not a member of the DM: the decision does not exist for them
    expect((await change(ala.token, d.id, { key: 'B' })).status).toBe(404);
    expect((await change(dorota.token, d.id, { key: 'B' })).status).toBe(404);
    expect((await decisionNow(d.id, h.runId)).status).toBe('decided');

    // the other DM member could have answered: they may change it
    const ok = await change(cezary.token, d.id, { key: 'B' });
    expect(ok.status).toBe(200);
    expect(ok.body.payer).toEqual({ id: cezary.user.id, name: 'Cezary' });
    await settled(agents().getHandle(ok.body.revisionRunId!)!);
  });

  it("in a channel: only the run's participants (PLQ-607); readers, writers and admins do not see the decision", async () => {
    const ch = channel('public', [bartek.user.id, cezary.user.id]);
    const h = await chatRun(ch, bartek, 'hi');
    await settled(h);
    const d1 = await decide(h.runId);
    // the agent's reply is a channel message, the work behind it (its decisions) is not
    expect((await change(dorota.token, d1.id, { key: 'B' })).status).toBe(404);
    expect((await change(cezary.token, d1.id, { key: 'B' })).status).toBe(404);
    expect((await change(ala.token, d1.id, { key: 'B' })).status).toBe(404);
    expect((await decisionNow(d1.id, h.runId)).status).toBe('decided');
    const own = await change(bartek.token, d1.id, { key: 'C' });
    expect(own.status).toBe(200);
    await settled(agents().getHandle(own.body.revisionRunId!)!);
  });

  it('in a group DM: its other members may change it (they could have answered)', async () => {
    const ch = channel('group_dm', [bartek.user.id, cezary.user.id, dorota.user.id]);
    const h = await chatRun(ch, bartek, 'hi');
    await settled(h);
    const d = await decide(h.runId);
    expect((await change(ala.token, d.id, { key: 'B' })).status).toBe(404);
    const member = await change(cezary.token, d.id, { key: 'C' });
    expect(member.status).toBe(200);
    await settled(agents().getHandle(member.body.revisionRunId!)!);
  });

  it("without a conversation: only the run's participants; other members and admins do not see it (PLQ-607)", async () => {
    const task = { id: crypto.randomUUID(), number: 1, title: 'T', description: '', status: 'todo', orgId, projectId: null } as unknown as Task;
    tasks.set(task.id, task);
    const h = await longRun('hi', { taskId: task.id });
    await settled(h);
    const d = await decide(h.runId);
    // the org sees that a task run ran, not its decisions
    expect((await change(cezary.token, d.id, { key: 'B' })).status).toBe(404);
    expect((await change(ala.token, d.id, { key: 'B' })).status).toBe(404);
    const own = await change(bartek.token, d.id, { key: 'B' });
    expect(own.status).toBe(200);
    await settled(agents().getHandle(own.body.revisionRunId!)!);
  });

  it('a workflow node decision is refused while no workflows service can start a revision run', async () => {
    const h = await longRun('hi');
    await settled(h);
    const d = await decide(h.runId, { source: 'workflow_node', workflowNodeId: 'pick-lib' });
    const res = await change(bartek.token, d.id, { key: 'B' });
    expect(res.status).toBe(409);
    expect(res.body.error?.code).toBe('decision_change_unsupported');
    expect((await decisionNow(d.id, h.runId)).status).toBe('decided');
  });

  it('validates the option', async () => {
    const h = await longRun('hi');
    await settled(h);
    const d = await decide(h.runId);
    expect((await change(bartek.token, d.id, { key: 'A' })).body.error?.key).toBe('decisionChangeSameOption');
    expect((await change(bartek.token, d.id, { key: 'F' })).body.error?.key).toBe('decisionChangeUnknownOption');
    expect((await change(bartek.token, d.id, { key: 'B', requestId: 'not-a-uuid' })).status).toBe(400);
    expect((await change(bartek.token, d.id, { key: 'B', text: 'x'.repeat(2001) })).status).toBe(400);
  });
});

describe('first click wins, the same request id returns the same result', () => {
  it('a second click gets 409 with who changed it; a replay is idempotent; a reused request id is refused', async () => {
    // a group DM: cezary reads the run too (PLQ-607: a public channel's readers do not)
    const ch = channel('group_dm', [bartek.user.id, cezary.user.id]);
    // the run still works (and takes no steering): the change waits, so it is in flight for a while
    const h = await chatRun(ch, bartek, 'wait');
    await waitFor(async () => (await runRow(h.runId)).status === 'running');
    const d = await decide(h.runId);
    const requestId = crypto.randomUUID();
    const [first, replay] = await Promise.all([change(bartek.token, d.id, { key: 'B', requestId }), change(bartek.token, d.id, { key: 'B', requestId })]);
    expect([first.status, replay.status]).toEqual([200, 200]);
    expect([first.body.replayed, replay.body.replayed].sort()).toEqual([false, true]);
    expect(first.body.delivery).toBe('queued');
    expect(replay.body.decision.id).toBe(d.id);

    const second = await change(cezary.token, d.id, { key: 'C' });
    expect(second.status).toBe(409);
    expect(second.body.error?.code).toBe('decision_already_changed');
    expect(second.body.error?.details?.change?.by?.id).toBe(bartek.user.id);
    expect(second.body.error?.details?.change?.key).toBe('B');
    // somebody else's request id never returns their result
    expect((await change(cezary.token, d.id, { key: 'B', requestId })).status).toBe(409);

    await api('POST', `/api/agents/runs/${h.runId}/cancel`, bartek.token);
    await settled(h);
    const applying = await waitFor(async () => {
      const x = await decisionNow(d.id, h.runId);
      return x.revisionRunId ? x : null;
    });
    await settled(agents().getHandle(applying.revisionRunId!)!);
    // exactly one revision run for the two identical clicks
    const runs = await t.db<{ n: number }[]>`SELECT count(*)::int AS n FROM agent_runs WHERE context ->> 'resumeRunId' = ${h.runId}`;
    expect(runs[0]!.n).toBe(1);
    const again = await change(bartek.token, d.id, { key: 'B', requestId });
    expect(again.body).toMatchObject({ replayed: true, revisionRunId: applying.revisionRunId });
    expect(again.body.decision.status).toBe('applied');
  });
});

describe('the person who clicks pays (D9)', () => {
  it('the revision runs on the clicker; a used-up limit or no account blocks the click, nothing changes', async () => {
    const ch = channel('group_dm', [bartek.user.id, cezary.user.id]);
    const h = await chatRun(ch, bartek, 'hi');
    await settled(h);
    const d = await decide(h.runId);

    await t.services.get('providers').recordLimits(cezary.user.id, 'claude', {
      provider: 'claude',
      windows: [{ id: 'five_hour', label: '5 hours', usedPercent: 100, resetsAt: new Date(Date.now() + 3_600_000).toISOString() }],
      fetchedAt: new Date().toISOString(),
      stale: false,
    });
    const limited = await change(cezary.token, d.id, { key: 'B' });
    expect(limited.status).toBe(409);
    expect(limited.body.error?.code).toBe('limit_exhausted');
    expect((await decisionNow(d.id, h.runId)).status).toBe('decided');
    // bartek's limit is free, but bartek did not click: no fallback to his account
    const before = await t.db<{ n: number }[]>`SELECT count(*)::int AS n FROM agent_runs`;
    expect(before[0]!.n).toBeGreaterThan(0);

    fakeState().connected = false;
    await t.db`DELETE FROM provider_limit_snapshots`;
    const noAccount = await change(cezary.token, d.id, { key: 'B' });
    expect(noAccount.status).toBe(409);
    expect(noAccount.body.error?.code).toBe('payer_no_account');
    expect((await decisionNow(d.id, h.runId)).status).toBe('decided');
    expect((await t.db<{ n: number }[]>`SELECT count(*)::int AS n FROM agent_runs`)[0]!.n).toBe(before[0]!.n);

    fakeState().connected = true;
    const ok = await change(cezary.token, d.id, { key: 'B', text: 'luxon handles time zones' });
    expect(ok.status).toBe(200);
    const row = await runRow(ok.body.revisionRunId!);
    expect(row).toMatchObject({ actingUserId: cezary.user.id, executorUserId: null });
    await settled(agents().getHandle(ok.body.revisionRunId!)!);
  });
});

describe('what the agent does', () => {
  it('after the run: the next turn of the same session; applied when it finishes; the revision joins the flow', async () => {
    const h = await longRun('hi');
    await settled(h);
    const [orig] = await t.db<{ providerSessionId: string }[]>`SELECT provider_session_id FROM agent_runs WHERE id = ${h.runId}`;
    const d = await decide(h.runId);
    fakeState().sessions.length = 0;
    const res = await change(bartek.token, d.id, { key: 'B', text: 'we already use luxon elsewhere' });
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ delivery: 'turn', replayed: false, payer: { id: bartek.user.id } });
    expect(agentDecisionSchema.parse(res.body.decision).status).toBe('applying');
    expect(res.body.decision.change).toMatchObject({ key: 'B', text: 'we already use luxon elsewhere', delivery: 'turn', by: { id: bartek.user.id } });
    await settled(agents().getHandle(res.body.revisionRunId!)!);
    expect(fakeState().sessions.at(-1)?.resumeSessionId).toBe(orig!.providerSessionId);
    const prompt = fakeState().prompts.at(-1)!;
    expect(prompt).toContain('Bartek changed your decision "Which library for dates?" from A (date-fns) to B (luxon)');
    expect(prompt).toContain('Their note: we already use luxon elsewhere');
    expect(prompt).not.toContain('earlier session');
    const now = await decisionNow(d.id, h.runId);
    expect(now).toMatchObject({ status: 'applied', revisionRunId: res.body.revisionRunId });
    expect(changedEvents.filter((e) => e.decision.id === d.id).map((e) => [e.previousStatus, e.decision.status])).toEqual([
      ['decided', 'change_requested'],
      ['change_requested', 'applying'],
      ['applying', 'applied'],
    ]);
    // PLQ-561 PR 7 hook: the revision is a run of the same flow, switched on by the clicker, no second plan stop
    const [flow] = await t.db<
      { flowId: Id; enabledBy: Id; planFirstAtStart: boolean }[]
    >`SELECT flow_id, enabled_by, plan_first_at_start FROM agent_run_long_flow WHERE run_id = ${res.body.revisionRunId}`;
    expect(flow).toEqual({ flowId: h.runId, enabledBy: bartek.user.id, planFirstAtStart: false });
  });

  it('the revision counts toward the flow budget (runs); a flow parked on its budget refuses the click', async () => {
    const svc = t.services.agents as unknown as {
      checkFlowBudget(input: { orgId: Id; flowId: Id; payerId: Id; budget: typeof DEFAULT_FLOW_BUDGET; startingRuns?: number }): Promise<{ allowed: boolean; flow: FlowBudgetState }>;
      getFlowBudget(flowId: Id): Promise<FlowBudgetState | null>;
    };
    const h = await longRun('hi');
    await settled(h);
    const flowId = h.runId;
    const before = await svc.checkFlowBudget({ orgId, flowId, payerId: bartek.user.id, budget: { ...DEFAULT_FLOW_BUDGET } });
    expect(before).toMatchObject({ allowed: true, flow: { usage: { runs: 1 } } });
    const d = await decide(h.runId);
    const res = await change(bartek.token, d.id, { key: 'B' });
    expect(res.status).toBe(200);
    await settled(agents().getHandle(res.body.revisionRunId!)!);
    // one more run of the same flow, with the flow's "Resume after reset" choice carried over
    expect((await svc.getFlowBudget(flowId))!.usage.runs).toBe(2);
    const [row] = await t.db<{ resumeAfterReset: boolean }[]>`SELECT resume_after_reset FROM agent_run_long_flow WHERE run_id = ${res.body.revisionRunId}`;
    expect(row!.resumeAfterReset).toBe(true);
    // with a budget of 2 runs, the flow cannot start a third: the revision used one
    await t.db`UPDATE agent_flow_budgets SET budget = jsonb_set(budget, '{maxRuns}', '2') WHERE flow_id = ${flowId}`;
    const after = await svc.checkFlowBudget({ orgId, flowId, payerId: bartek.user.id, budget: { ...DEFAULT_FLOW_BUDGET } });
    expect(after.allowed).toBe(false);
    expect(after.flow.status).toBe('parked');
    // parked on its budget: a change waits for "Continue" / "End", it never starts silently
    const d2 = await decide(h.runId);
    const runsBefore = (await t.db<{ n: number }[]>`SELECT count(*)::int AS n FROM agent_runs`)[0]!.n;
    const parked = await change(bartek.token, d2.id, { key: 'B' });
    expect(parked.status).toBe(409);
    expect(parked.body.error).toMatchObject({ code: 'flow_budget_parked', key: 'decisionChangeFlowParked' });
    expect((await decisionNow(d2.id, h.runId)).status).toBe('decided');
    expect((await t.db<{ n: number }[]>`SELECT count(*)::int AS n FROM agent_runs`)[0]!.n).toBe(runsBefore);
  });

  it('without the session (another account): a new run with the context', async () => {
    const ch = channel('group_dm', [bartek.user.id, cezary.user.id]);
    const h = await chatRun(ch, bartek, 'Refactor the date helpers');
    await settled(h);
    const d = await decide(h.runId);
    const res = await change(cezary.token, d.id, { key: 'C' });
    expect(res.body.delivery).toBe('new_run');
    await settled(agents().getHandle(res.body.revisionRunId!)!);
    expect(fakeState().sessions.at(-1)?.resumeSessionId ?? null).toBeNull();
    const prompt = fakeState().prompts.at(-1)!;
    expect(prompt).toContain('Cezary changed your decision');
    expect(prompt).toContain('The earlier session of this work is not available');
    expect(prompt).toContain('Original instruction (run');
    expect(prompt).toContain('Refactor the date helpers');
    expect(prompt).toContain('You chose A because: Already a dependency.');
    expect((await decisionNow(d.id, h.runId)).status).toBe('applied');
  });

  it('while the run works and takes no steering: queued for the end of the run, then the revision', async () => {
    const h = await longRun('wait');
    await waitFor(async () => (await runRow(h.runId)).status === 'running');
    const d = await decide(h.runId);
    const res = await change(bartek.token, d.id, { key: 'B' });
    expect(res.body).toMatchObject({ delivery: 'queued', revisionRunId: null });
    expect(res.body.decision.status).toBe('change_requested');
    await api('POST', `/api/agents/runs/${h.runId}/cancel`, bartek.token);
    await settled(h);
    const applying = await waitFor(async () => {
      const x = await decisionNow(d.id, h.runId);
      return x.revisionRunId ? x : null;
    });
    expect(applying.change?.delivery).toMatch(/turn|new_run/);
    await settled(agents().getHandle(applying.revisionRunId!)!);
    expect((await decisionNow(d.id, h.runId)).status).toBe('applied');
    expect((await runRow(applying.revisionRunId!)).actingUserId).toBe(bartek.user.id);
    // the replay reports the delivery the change got in the end
    const replay = await change(bartek.token, d.id, { key: 'B', requestId: applying.change!.requestId });
    expect(replay.body).toMatchObject({ replayed: true, revisionRunId: applying.revisionRunId });
  });

  it('while the run works and takes steering, and the clicker pays for it: a steer', async () => {
    const h = await longRun('wait');
    await waitFor(async () => (await runRow(h.runId)).status === 'running');
    const d = await decide(h.runId);
    const steered: { runId: Id; text: string; author: Id }[] = [];
    const ctx = { db: t.db, bus: t.bus, auth: t.auth, identity: t.identity, services: t.services, config: t.config, log: { warn: () => {} }, audit: async () => {} } as unknown as ModuleContext;
    const changes = new DecisionChanges(ctx, {
      start: async () => {
        throw new Error('no new run while steering');
      },
      steer: async (runId, text, author) => void steered.push({ runId, text, author: author.id }),
      providers: t.services.get('providers'),
      reviews: { openFor: async () => null, revise: async () => ({}) as never },
    });
    const out = await changes.change(d.id, { id: bartek.user.id, name: 'Bartek', client: 'web' }, orgId, { key: 'B', requestId: crypto.randomUUID() });
    expect(out).toMatchObject({ delivery: 'steer', revisionRunId: h.runId });
    expect(steered).toEqual([{ runId: h.runId, text: expect.stringContaining('from A (date-fns) to B (luxon)'), author: bartek.user.id }]);
    expect((await decisionNow(d.id, h.runId)).status).toBe('applying');
    await api('POST', `/api/agents/runs/${h.runId}/cancel`, bartek.token);
    await settled(h);
    // a cancelled run did not apply it
    const after = await decisionNow(d.id, h.runId);
    expect(after.status).toBe('failed');
    expect(after.change?.error).toBeTruthy();
  });

  it('a revision that cannot start undoes the claim: the decision can be changed again', async () => {
    const h = await longRun('hi');
    await settled(h);
    const d = await decide(h.runId);
    const ctx = { db: t.db, bus: t.bus, auth: t.auth, identity: t.identity, services: t.services, config: t.config, log: { warn: () => {} }, audit: async () => {} } as unknown as ModuleContext;
    const changes = new DecisionChanges(ctx, {
      start: async () => {
        throw new Error('runner refused');
      },
      steer: async () => {},
      providers: t.services.get('providers'),
      reviews: { openFor: async () => null, revise: async () => ({}) as never },
    });
    await expect(changes.change(d.id, { id: bartek.user.id, name: 'Bartek', client: 'web' }, orgId, { key: 'B', requestId: crypto.randomUUID() })).rejects.toThrow('runner refused');
    expect(await decisionNow(d.id, h.runId)).toMatchObject({ status: 'decided', change: null, revisionRunId: null });
    const ok = await change(bartek.token, d.id, { key: 'B' });
    expect(ok.status).toBe(200);
    await settled(agents().getHandle(ok.body.revisionRunId!)!);
  });

  it('changing an applied decision again creates a new record with supersedes', async () => {
    const h = await longRun('hi');
    await settled(h);
    const d = await decide(h.runId);
    const first = await change(bartek.token, d.id, { key: 'B' });
    await settled(agents().getHandle(first.body.revisionRunId!)!);
    expect((await decisionNow(d.id, h.runId)).status).toBe('applied');
    // the choice in force is B now
    expect((await change(bartek.token, d.id, { key: 'B' })).body.error?.key).toBe('decisionChangeSameOption');
    const second = await change(bartek.token, d.id, { key: 'C', text: 'smaller' });
    expect(second.status).toBe(200);
    expect(second.body.decision).toMatchObject({ supersedes: d.id, chosenKey: 'B', change: { key: 'C', text: 'smaller' } });
    expect(second.body.decision.id).not.toBe(d.id);
    await settled(agents().getHandle(second.body.revisionRunId!)!);
    const list = await agents().listDecisions({ runId: h.runId });
    expect(list.filter((x) => x.id === d.id || x.supersedes === d.id).map((x) => [x.id === d.id ? 'old' : 'new', x.status])).toEqual([
      ['old', 'superseded'],
      ['new', 'applied'],
    ]);
    expect(fakeState().prompts.at(-1)).toContain('from B (luxon) to C (dayjs)');
    // the old record cannot be changed any more: 409 names the newer one
    const old = await change(bartek.token, d.id, { key: 'A' });
    expect(old.status).toBe(409);
    expect(old.body.error?.details).toMatchObject({ decisionId: d.id, status: 'superseded', supersededBy: second.body.decision.id });
  });

  it('a worktree with a result review: the revision is "Revise" (new version, acceptance withdrawn)', async () => {
    const task = { id: crypto.randomUUID(), number: 9, title: 'Dates', description: '', status: 'todo', orgId, projectId } as unknown as Task;
    tasks.set(task.id, task);
    const h = await longRun('write:src/dates.ts "export const lib = \\"date-fns\\"; // v1\\n"', { taskId: task.id, projectId });
    await settled(h);
    const review = (await api<{ review: ResultReview | null }>('GET', `/api/agents/runs/${h.runId}/review`, bartek.token)).body.review!;
    expect(review.versions.length).toBe(1);
    expect((await api('POST', `/api/agents/reviews/${review.id}/accept`, bartek.token, { version: 1 })).status).toBe(200);
    const d = await decide(h.runId);
    const res = await change(bartek.token, d.id, { key: 'B', text: 'switch\nwrite:src/dates.ts "export const lib = \\"luxon\\";\\n"' });
    expect(res.status).toBe(200);
    await settled(agents().getHandle(res.body.revisionRunId!)!);
    expect(fakeState().prompts.at(-1)).toContain('A revision of version v1');
    const after = (await api<{ review: ResultReview }>('GET', `/api/agents/runs/${h.runId}/review`, bartek.token)).body.review;
    expect(after.versions.length).toBe(2);
    expect(after.acceptedVersion).toBeNull();
    expect((await decisionNow(d.id, h.runId)).status).toBe('applied');
  });
});

describe('the change message', () => {
  it('names the person, the options and the note; adds the context only without the session', () => {
    const d = {
      id: crypto.randomUUID(),
      question: 'Which queue?',
      options: [
        { key: 'A', label: 'Redis' },
        { key: 'B', label: 'Postgres', description: 'no new service' },
      ],
      chosenKey: 'A',
      reason: 'fast',
      checkpoint: { turn: 4 },
    } as unknown as AgentDecision;
    const short = decisionChangeMessage({ decision: d, from: 'A', to: 'B', text: null, by: 'Ola' });
    expect(short).toContain('Ola changed your decision "Which queue?" from A (Redis) to B (Postgres).');
    expect(short).not.toContain('Their note');
    const long = decisionChangeMessage({
      decision: d,
      from: 'A',
      to: 'B',
      text: 'one less service',
      by: 'Ola',
      context: { run: { id: 'r1', prompt: 'x'.repeat(5000), result: null }, review: { id: 'rv', version: 3 } },
    });
    expect(long).toContain('Their note: one less service');
    expect(long).toContain('latest version v3');
    expect(long).toContain('B: Postgres (no new service)');
    expect(long).toContain('(none recorded)');
    expect(long.length).toBeLessThan(3000);
  });
});

describe('a workflow decision point: a revision run of the workflow (PLQ-561 part 6)', () => {
  const calls: StartWorkflowRevisionInput[] = [];
  const revisions = new Map<string, WorkflowRun>();
  let running = true;
  const workflowRunId = crypto.randomUUID();
  const fakeWorkflows: Pick<WorkflowsService, 'startRevision' | 'getRun'> = {
    async startRevision(input) {
      calls.push(input);
      if (running && !input.stopRunning) {
        throw new HttpError(409, 'workflow_run_running', 'The workflow run still runs', { runIds: [input.runId], nodeId: input.nodeId, nodeLabel: 'Pick a library' });
      }
      const existing = revisions.get(input.requestId);
      if (existing) return { run: existing, stoppedRunIds: [], replayed: true };
      const run = {
        id: crypto.randomUUID(),
        status: 'running',
        revisionOf: {
          runId: input.runId,
          nodeId: input.nodeId,
          key: input.key,
          previousKey: 'A',
          decisionId: input.decisionId ?? null,
          requestedBy: input.actingUserId,
          comment: input.comment ?? null,
        },
      } as unknown as WorkflowRun;
      revisions.set(input.requestId, run);
      return { run, stoppedRunIds: running ? [input.runId] : [], replayed: false };
    },
    async getRun(id) {
      return [...revisions.values()].find((r) => r.id === id) ?? null;
    },
  };

  beforeAll(() => {
    t.services.provide('workflows', fakeWorkflows as unknown as WorkflowsService);
  });

  it('starts the revision on the clicker, asks to stop a running flow first, settles when the revision ends', async () => {
    const h = await longRun('pick a library', { workflowRunId, workflowNodeId: 'pick-lib' });
    await settled(h);
    const d = await decide(h.runId, { source: 'workflow_node', workflowNodeId: 'pick-lib' });
    expect(d.workflowRunId).toBe(workflowRunId);

    // the flow still runs: 409 with the workflow's answer, the claim is undone (the next click may try)
    const refused = await change(bartek.token, d.id, { key: 'B' });
    expect(refused.status).toBe(409);
    expect(refused.body.error?.code).toBe('workflow_run_running');
    expect((await decisionNow(d.id, h.runId)).status).toBe('decided');

    // "Stop the current run and start the revision from step X?" yes
    const requestId = crypto.randomUUID();
    const res = await change(bartek.token, d.id, { key: 'B', text: 'luxon has time zones', requestId, stopRunning: true });
    expect(res.status).toBe(200);
    expect(res.body.delivery).toBe('workflow_revision');
    expect(res.body.revisionRunId).toBeNull();
    expect(res.body.payer).toEqual({ id: bartek.user.id, name: 'Bartek' });
    const started = calls.at(-1)!;
    expect(started).toMatchObject({
      runId: workflowRunId,
      nodeId: 'pick-lib',
      key: 'B',
      actingUserId: bartek.user.id,
      via: 'app',
      requestId,
      decisionId: d.id,
      comment: 'luxon has time zones',
      stopRunning: true,
    });
    const revisionId = res.body.revisionWorkflowRunId!;
    expect(revisionId).toBeTruthy();
    const applying = await decisionNow(d.id, h.runId);
    expect(applying).toMatchObject({ status: 'applying', revisionWorkflowRunId: revisionId, change: { key: 'B', delivery: 'workflow_revision' } });

    // the same click again: the same answer, no second revision
    const replay = await change(bartek.token, d.id, { key: 'B', requestId, stopRunning: true });
    expect(replay.status).toBe(200);
    expect(replay.body).toMatchObject({ replayed: true, delivery: 'workflow_revision', revisionWorkflowRunId: revisionId });
    expect(calls.filter((c) => c.requestId === requestId)).toHaveLength(1);

    // the revision run ends: the decision is applied
    const finished = { ...revisions.get(requestId)!, status: 'succeeded' } as WorkflowRun;
    await t.bus.emit('workflow.run.updated', { run: finished });
    await t.bus.idle();
    expect((await decisionNow(d.id, h.runId)).status).toBe('applied');
  });

  it('a failed revision run marks the decision failed', async () => {
    running = false;
    const h = await longRun('pick again', { workflowRunId, workflowNodeId: 'pick-lib' });
    await settled(h);
    const d = await decide(h.runId, { source: 'workflow_node', workflowNodeId: 'pick-lib' });
    const res = await change(bartek.token, d.id, { key: 'C' });
    expect(res.status).toBe(200);
    const run = (await fakeWorkflows.getRun(res.body.revisionWorkflowRunId!))!;
    await t.bus.emit('workflow.run.updated', { run: { ...run, status: 'cancelled' } as WorkflowRun });
    await t.bus.idle();
    const failed = await decisionNow(d.id, h.runId);
    expect(failed.status).toBe('failed');
    expect(failed.change?.error).toContain('cancelled');
  });
});
