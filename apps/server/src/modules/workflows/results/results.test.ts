import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  EMPTY_USAGE_TOTALS,
  factoryResultListSchema,
  factoryResultsSchema,
  type AgentsService,
  type ChatService,
  type FactoryMeasure,
  type FactoryResultList,
  type FactoryResults,
  type GithubPullRequest,
  type GithubService,
  type Id,
  type JsonObject,
  type MarketplaceService,
  type TasksService,
  type WorkflowEdge,
  type WorkflowGraph,
  type WorkflowNode,
  type WorkflowNodeKind,
  type WorkflowRunFacts,
} from '@hive/contracts';
import { createTestApp, waitUntil, type TestApp } from '../../../../test/helpers.ts';
import { workflowsInternals } from '../index.ts';
import { agentFixture, FakeAgents, FakeChat, FakeMarketplace, FakeTasks } from '../test-fakes.ts';
import type { WorkflowRunView } from '../types.ts';
import { PullRequestTracker } from './tracker.ts';

const REPO = 'Acme/App';
const HOUR = 3_600_000;

let t: TestApp;
let tracker: PullRequestTracker;
let boss: { token: string; id: Id };
let ala: { token: string; id: Id };
let bob: { token: string; id: Id };
let orgId: Id;
let writerId: Id;
let nextNumber = 1;
let verdict = 'ok';

const agents = new FakeAgents();
const branchRuns = new Map<string, Id[]>();
const facts = new Map<Id, WorkflowRunFacts>();
const github = { pulls: new Map<number, GithubPullRequest>(), configured: true, fails: false };
const channels = new Map<Id, 'public' | 'private' | 'dm'>();

class PullRequestMarketplace extends FakeMarketplace {
  override async runAppAction(input: { orgId: Id; action: string; input: unknown }): Promise<JsonObject> {
    if (input.action !== 'github.create_pr') return super.runAppAction(input);
    const number = nextNumber++;
    return { repo: REPO, number, url: `https://github.com/${REPO}/pull/${number}`, head: 'feat/x', base: 'main' };
  }
}

const n = (id: string, kind: WorkflowNodeKind, config: WorkflowNode['config'] = {}): WorkflowNode => ({ id, kind, label: id, position: { x: 0, y: 0 }, config });
const e = (source: string, target: string, condition?: string): WorkflowEdge => ({ id: `${source}->${target}`, source, target, ...(condition ? { condition } : {}) });

const work = n('work', 'agent', { agentSlug: 'writer', instruction: 'Write' });
const openPr = n('pr', 'action', { action: 'github.create_pr', params: { repo: REPO, title: 'T', head: 'feat/x' } });
const plainGraph: WorkflowGraph = { nodes: [n('start', 'start'), work, openPr, n('end', 'end')], edges: [e('start', 'work'), e('work', 'pr'), e('pr', 'end')] };
const gateGraph = (): WorkflowGraph => ({
  nodes: [n('start', 'start'), work, n('gate', 'approval', { approvers: [ala.id], criteria: 'Is it good?' }), openPr, n('end', 'end')],
  edges: [e('start', 'work'), e('work', 'gate'), e('gate', 'work', 'decision == "reject"'), e('gate', 'pr', 'decision == "approve"'), e('pr', 'end')],
});
const loopGraph: WorkflowGraph = {
  nodes: [n('start', 'start'), work, n('check', 'condition', { expression: 'steps.work.result == "ok"' }), openPr, n('end', 'end')],
  edges: [e('start', 'work'), e('work', 'check'), e('check', 'pr', 'result == true'), e('check', 'work', 'result == false'), e('pr', 'end')],
};

async function api<T>(method: 'GET' | 'POST', url: string, token: string, payload?: object): Promise<{ status: number; body: T }> {
  const res = await t.app.inject({ method, url, headers: t.bearer(token), ...(payload ? { payload } : {}) });
  return { status: res.statusCode, body: res.json() as T };
}

async function createWorkflow(graph: WorkflowGraph, token = ala.token): Promise<Id> {
  const res = await api<{ workflow: { id: Id } }>('POST', '/api/workflows', token, { name: 'Build', graph });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.workflow.id;
}

const getRun = async (id: Id) => (await t.services.workflows.getRun(id)) as WorkflowRunView;
const engine = () => workflowsInternals.get(t.services)!.engine;
const settledRun = (id: Id) =>
  waitUntil(async () => {
    await engine().idle();
    const run = await getRun(id);
    return ['succeeded', 'failed', 'blocked'].includes(run.status) ? run : null;
  });

async function startAndSettle(workflowId: Id, token = ala.token, context: JsonObject = {}): Promise<WorkflowRunView> {
  const res = await api<{ run: WorkflowRunView }>('POST', `/api/workflows/${workflowId}/runs`, token, { context });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return settledRun(res.body.run.id);
}

const lastNumber = () => nextNumber - 1;
const merged = (at = new Date().toISOString(), over: Partial<GithubPullRequest> = {}): GithubPullRequest => ({
  state: 'merged',
  url: 'https://github.com/x',
  fromFork: false,
  mergeCommit: null,
  mergedAt: at,
  closedAt: at,
  ...over,
});

const event = (name: string, number: number, over: { branch?: string; merged?: boolean; updatedAt?: string } = {}) =>
  tracker.onIntegrationEvent({
    orgId,
    app: 'github',
    event: `pull_request.${name}`,
    payload: {
      repo: REPO,
      pull_request: { number, html_url: `https://github.com/${REPO}/pull/${number}`, merged: over.merged ?? false, head: { ref: over.branch ?? 'feat/other', sha: 'a' } },
      pr: { updatedAt: over.updatedAt ?? null },
    },
  });

async function merge(number: number, at?: string): Promise<void> {
  github.pulls.set(number, merged(at));
  await event('closed', number, { merged: true });
}

const windowQuery = () => `from=${encodeURIComponent(new Date(Date.now() - 24 * HOUR).toISOString())}&to=${encodeURIComponent(new Date(Date.now() + HOUR).toISOString())}`;

async function results(token: string, filter = ''): Promise<FactoryResults> {
  const res = await api<unknown>('GET', `/api/workflows/results?${windowQuery()}${filter}`, token);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return factoryResultsSchema.parse(res.body);
}

async function behind(token: string, measure: FactoryMeasure, filter = ''): Promise<FactoryResultList> {
  const res = await api<unknown>('GET', `/api/workflows/results/runs?measure=${measure}&${windowQuery()}${filter}`, token);
  expect(res.status, JSON.stringify(res.body)).toBe(200);
  return factoryResultListSchema.parse(res.body);
}

beforeAll(async () => {
  t = await createTestApp({ modules: ['workflows'], env: { HIVE_WORKFLOW_PULL_REQUEST_CHECK_MS: '0' } });
  const agentsService = Object.assign(agents, {
    usage: {
      workflowRunFacts: async (_orgId: Id, ids: Id[]) => new Map(ids.flatMap((id) => (facts.has(id) ? [[id, facts.get(id)!] as const] : []))),
      workflowRunsOnBranch: async (input: { branch: string }) => branchRuns.get(input.branch) ?? [],
    },
  });
  for (const name of ['agents', 'chatAgents'] as const) t.services.provide(name, agentsService as unknown as AgentsService);
  const chat = Object.assign(new FakeChat(), { getChannel: async (id: Id) => (channels.has(id) ? { id, kind: channels.get(id)! } : null) });
  t.services.provide('chat', chat as unknown as ChatService);
  t.services.provide('tasks', new FakeTasks(t.bus) as unknown as TasksService);
  t.services.provide('marketplace', new PullRequestMarketplace() as unknown as MarketplaceService);
  const service: Pick<GithubService, 'pullRequest'> = {
    async pullRequest(_orgId, { number }) {
      if (github.fails) throw new Error('GitHub responded 502');
      return github.configured ? (github.pulls.get(number) ?? { state: 'open', url: '', fromFork: false, mergedAt: null, closedAt: null, mergeCommit: null }) : null;
    },
  };
  t.services.provide('github', service as GithubService);
  tracker = new PullRequestTracker(workflowsInternals.get(t.services)!.ctx);
  const person = async (name: string) => {
    const s = await t.login(`${name}@example.com`, name);
    return { token: s.token, id: s.user.id };
  };
  boss = await person('boss');
  ala = await person('ala');
  bob = await person('bob');
  orgId = (await api<{ orgs: { id: Id }[] }>('GET', '/api/orgs', ala.token)).body.orgs[0]!.id;
  writerId = agents.add(agentFixture(orgId, 'writer', 'Writer'), () => ({ result: verdict })).id;
});

afterAll(() => t.close());

beforeEach(async () => {
  await t.db`DELETE FROM workflow_pull_requests`;
  github.pulls.clear();
  github.configured = true;
  github.fails = false;
  verdict = 'ok';
  facts.clear();
  branchRuns.clear();
});

describe('what a workflow records about its pull request', () => {
  it('counts a pull request the run opened once GitHub says it was merged, at the time GitHub gives', async () => {
    const run = await startAndSettle(await createWorkflow(plainGraph));
    expect(run.status).toBe('succeeded');
    expect(await results(ala.token)).toMatchObject({ scope: 'mine', merged: 0, open: 1 });
    facts.set(run.id, { usage: { ...EMPTY_USAGE_TOTALS, turns: 2, costUsd: 1.5 }, revisedAt: [], approvalWaits: [] });
    const at = new Date(Date.parse(run.startedAt) + (2 * HOUR) / 4).toISOString();
    await merge(lastNumber(), at);
    expect(await results(ala.token)).toMatchObject({
      merged: 1,
      open: 0,
      leadTimeMs: { median: HOUR / 2, count: 1 },
      costUsd: { median: 1.5, count: 1, partial: 0 },
      firstTime: { accepted: 1, ended: 1 },
      rework: { median: 0, total: 0 },
    });
    expect((await behind(ala.token, 'cost')).pullRequests).toMatchObject([{ repo: 'acme/app', endedAt: at, costUsd: 1.5, runs: [{ id: run.id, link: 'created' }], hiddenRuns: 0 }]);
  });

  it('records a rejection at a gate as rework and the time the gate waited', async () => {
    const run = await startAndSettle(await createWorkflow(gateGraph()));
    expect(run.status).toBe('blocked');
    const decide = (decision: string) => api('POST', `/api/workflows/runs/${run.id}/approvals/gate`, ala.token, { decision, comment: 'x' });
    expect((await decide('reject')).status).toBe(200);
    await settledRun(run.id);
    expect((await decide('approve')).status).toBe(200);
    expect((await settledRun(run.id)).status).toBe('succeeded');
    await merge(lastNumber(), new Date(Date.now() + HOUR / 2).toISOString());
    const r = await results(ala.token);
    expect(r).toMatchObject({ firstTime: { accepted: 0, ended: 1 }, rework: { median: 1, total: 1, causes: { gate_rejected: 1, review_loop: 0 } } });
    expect(r.waitingMs.count).toBe(1);
  });

  it('records a review loop that sends the agent back', async () => {
    verdict = 'redo';
    const workflowId = await createWorkflow(loopGraph);
    const calls = agents.calls.length;
    const behaviour = agents.behaviour[writerId]!;
    agents.behaviour[writerId] = () => ({ result: agents.calls.length - calls > 1 ? 'ok' : 'redo' });
    const run = await startAndSettle(workflowId);
    agents.behaviour[writerId] = behaviour;
    expect(run.status).toBe('succeeded');
    await merge(lastNumber(), new Date(Date.now() + HOUR / 2).toISOString());
    expect((await results(ala.token)).rework).toMatchObject({ total: 1, causes: { review_loop: 1, gate_rejected: 0 } });
  });
});

describe('a decision changed later', () => {
  it('measures the wait for the choice and links the whole flow, the change being one round of rework', async () => {
    const second = n('second', 'agent', { agentSlug: 'writer', instruction: 'Second' });
    const graph: WorkflowGraph = {
      nodes: [n('start', 'start'), n('pick', 'decision', { question: 'Which way?' }), work, second, openPr, n('end', 'end')],
      edges: [e('start', 'pick'), { ...e('pick', 'work'), label: 'One' }, { ...e('pick', 'second'), label: 'Two' }, e('second', 'pr'), e('work', 'end'), e('pr', 'end')],
    };
    const original = await startAndSettle(await createWorkflow(graph));
    expect(original.status).toBe('blocked');
    await engine().chooseOption({ runId: original.id, nodeId: 'pick', key: 'A', actingUserId: ala.id });
    expect((await settledRun(original.id)).status).toBe('succeeded');
    await t.db`UPDATE workflow_steps SET finished_at = finished_at + interval '10 minutes' WHERE run_id = ${original.id} AND node_id = 'pick'`;
    const { run } = await t.services.workflows.startRevision({ runId: original.id, nodeId: 'pick', key: 'B', actingUserId: ala.id, via: 'app', requestId: crypto.randomUUID(), decisionId: null });
    expect((await settledRun(run.id)).status).toBe('succeeded');
    await merge(lastNumber(), new Date(Date.now() + HOUR / 2).toISOString());
    const r = await results(ala.token);
    expect(r).toMatchObject({ merged: 1, rework: { total: 1, causes: { decision_changed: 1 } } });
    expect(Math.round(r.waitingMs.median! / 60_000)).toBe(10);
    expect((await behind(ala.token, 'rework')).pullRequests[0]!.runs).toMatchObject([
      { id: original.id, link: 'flow' },
      { id: run.id, link: 'created' },
    ]);
  });
});

describe('finding out about a merge', () => {
  it('links a pull request an agent opened by its branch, but not one from a fork or without a run', async () => {
    const run = await startAndSettle(await createWorkflow({ nodes: [n('start', 'start'), work, n('end', 'end')], edges: [e('start', 'work'), e('work', 'end')] }));
    branchRuns.set('hive/a', [run.id]);
    github.pulls.set(901, merged(undefined, { fromFork: true }));
    await event('closed', 901, { branch: 'hive/a', merged: true });
    await event('closed', 902, { branch: 'person/b', merged: true });
    expect(await results(ala.token)).toMatchObject({ merged: 0, open: 0 });
    await event('opened', 903, { branch: 'hive/a' });
    expect(await results(ala.token)).toMatchObject({ open: 1 });
    await merge(903);
    expect((await behind(ala.token, 'merged')).pullRequests).toMatchObject([{ number: 903, runs: [{ id: run.id, link: 'branch' }] }]);
  });

  it('a run that only reviewed a pull request does not make it count', async () => {
    const run = await startAndSettle(await createWorkflow({ nodes: [n('start', 'start'), n('end', 'end')], edges: [e('start', 'end')] }));
    await t.db`UPDATE workflow_runs SET context = context || ${t.db.json({ ciTarget: { repo: REPO, pullNumber: 910 } })} WHERE id = ${run.id}`;
    branchRuns.set('person/c', [run.id]);
    await merge(910);
    github.pulls.set(910, merged());
    await event('closed', 910, { branch: 'person/c', merged: true });
    expect(await results(ala.token)).toMatchObject({ merged: 0 });
  });

  it('the check finds a merge without a webhook, and says when GitHub could not be read', async () => {
    await startAndSettle(await createWorkflow(plainGraph));
    github.fails = true;
    await tracker.sweep();
    expect(await results(ala.token)).toMatchObject({ open: 1, unchecked: 1, merged: 0 });
    github.fails = false;
    github.pulls.set(lastNumber(), merged());
    await tracker.sweep();
    expect(await results(ala.token)).toMatchObject({ open: 1 });
    await t.db`UPDATE workflow_pull_requests SET next_check_at = now()`;
    await tracker.sweep();
    expect(await results(ala.token)).toMatchObject({ open: 0, unchecked: 0, merged: 1 });
  });

  it('without a readable GitHub it uses the time in the signed event; a closed one can be reopened and merged', async () => {
    await startAndSettle(await createWorkflow(plainGraph));
    github.configured = false;
    const updatedAt = new Date(Date.now() + 60_000).toISOString();
    await event('closed', lastNumber(), { updatedAt });
    expect(await results(ala.token)).toMatchObject({ closedUnmerged: 1, merged: 0, firstTime: { accepted: 0, ended: 1 } });
    expect((await behind(ala.token, 'first_time')).pullRequests).toMatchObject([{ state: 'closed', endedAt: updatedAt }]);
    await event('reopened', lastNumber());
    expect(await results(ala.token)).toMatchObject({ closedUnmerged: 0, open: 1 });
    await event('closed', lastNumber(), { merged: true, updatedAt });
    await event('reopened', lastNumber());
    expect(await results(ala.token)).toMatchObject({ merged: 1, open: 0 });
  });
});

describe('who sees what', () => {
  it('a member sees only pull requests whose runs they may read; an admin sees the organization with hidden runs counted', async () => {
    await startAndSettle(await createWorkflow(plainGraph));
    await merge(lastNumber());
    expect(await results(ala.token)).toMatchObject({ scope: 'mine', merged: 1 });
    expect(await results(bob.token)).toMatchObject({ scope: 'mine', merged: 0, notCounted: 0 });
    expect(await results(boss.token)).toMatchObject({ scope: 'org', merged: 1 });
    expect(await behind(boss.token, 'merged')).toMatchObject({ pullRequests: [], hiddenPullRequests: 1 });
  });

  it('tells a member that a pull request with someone else’s run is left out', async () => {
    const mine = await startAndSettle(await createWorkflow(plainGraph));
    const number = lastNumber();
    const other = await startAndSettle(await createWorkflow({ nodes: [n('start', 'start'), n('end', 'end')], edges: [e('start', 'end')] }, bob.token), bob.token);
    branchRuns.set('feat/x', [other.id]);
    github.pulls.set(number, merged());
    await event('closed', number, { branch: 'feat/x', merged: true });
    expect(await results(ala.token)).toMatchObject({ merged: 0, notCounted: 1 });
    expect(mine.status).toBe('succeeded');
  });

  it('a pull request from a private conversation is left out for an admin under every filter (D11)', async () => {
    const dm = crypto.randomUUID();
    const open = crypto.randomUUID();
    channels.set(dm, 'dm').set(open, 'public');
    const workflowId = await createWorkflow(plainGraph);
    for (const channelId of [dm, crypto.randomUUID(), open]) {
      await startAndSettle(workflowId, ala.token, { trigger: { message: { channelId } } });
      await merge(lastNumber());
    }
    expect(await results(ala.token)).toMatchObject({ merged: 3 });
    for (const filter of ['', `&workflowId=${workflowId}`, `&agentId=${writerId}`]) {
      expect(await results(boss.token, filter)).toMatchObject({ merged: 1, notCounted: 0 });
      expect(await behind(boss.token, 'merged', filter)).toMatchObject({ hiddenPullRequests: 1 });
    }
  });

  it('an admin gets no count for a pull request with a run from a private conversation, even when they read another run of it', async () => {
    const dm = crypto.randomUUID();
    channels.set(dm, 'dm');
    await startAndSettle(await createWorkflow(plainGraph), ala.token, { trigger: { message: { channelId: dm } } });
    const number = lastNumber();
    const own = await startAndSettle(await createWorkflow({ nodes: [n('start', 'start'), n('end', 'end')], edges: [e('start', 'end')] }, boss.token), boss.token);
    branchRuns.set('feat/x', [own.id]);
    github.pulls.set(number, merged());
    await event('closed', number, { branch: 'feat/x', merged: true });
    expect(await results(boss.token)).toMatchObject({ merged: 0, notCounted: 0 });
  });

  it('filters by workflow, agent and project', async () => {
    const workflowId = await createWorkflow(plainGraph);
    await startAndSettle(workflowId);
    await merge(lastNumber());
    expect(await results(ala.token, `&workflowId=${workflowId}&agentId=${writerId}`)).toMatchObject({ merged: 1 });
    expect(await results(ala.token, '&projectId=none')).toMatchObject({ merged: 1 });
    for (const filter of ['workflowId', 'agentId', 'projectId']) expect(await results(ala.token, `&${filter}=${crypto.randomUUID()}`)).toMatchObject({ merged: 0 });
  });

  it('refuses a period over a year, a reversed one and a caller without a session', async () => {
    const url = (from: string, to: string) => `/api/workflows/results?from=${from}&to=${to}`;
    expect((await api('GET', url('2025-01-01T00:00:00Z', '2026-06-01T00:00:00Z'), ala.token)).status).toBe(400);
    expect((await api('GET', url('2026-06-02T00:00:00Z', '2026-06-01T00:00:00Z'), ala.token)).status).toBe(400);
    expect((await t.app.inject({ method: 'GET', url: url('2026-06-01T00:00:00Z', '2026-06-02T00:00:00Z') })).statusCode).toBe(401);
  });
});
