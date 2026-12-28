import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  mergePullRequestResponseSchema,
  runPullRequestsResponseSchema,
  type AgentsService,
  type ChatService,
  type GithubMergeCandidate,
  type GithubMergeResult,
  type GithubService,
  type Id,
  type JsonObject,
  type MarketplaceService,
  type RunPullRequest,
  type TasksService,
  type WorkflowGraph,
  type WorkflowNode,
  type WorkflowNodeKind,
} from '@hive/contracts';
import { SERVER_SRC } from '../../../core/config.ts';
import { createTestApp, waitUntil, type TestApp } from '../../../../test/helpers.ts';
import { workflowsInternals } from '../index.ts';
import { agentFixture, FakeAgents, FakeChat, FakeMarketplace, FakeTasks } from '../test-fakes.ts';
import type { WorkflowRunView } from '../types.ts';

const REPO = 'Acme/App';
const SHA = 'a'.repeat(40);
const NEW_SHA = 'b'.repeat(40);

interface Person {
  token: string;
  id: Id;
}

let t: TestApp;
let boss: Person;
let admin: Person;
let member: Person;
let orgId: Id;
let projectId: Id;
let nextNumber = 1;
let callers = 0;

const ownRateLimit = () => `10.0.${Math.floor(++callers / 250)}.${(callers % 250) + 1}`;

const branches = new Map<Id, { githubRepo: string; branch: string }[]>();
const world = {
  pull: {} as Partial<GithubMergeCandidate>,
  onBranch: [] as { number: number; url: string }[],
  asked: [] as { number: number; headSha: string; method: string }[],
  answer: null as (() => Promise<GithubMergeResult>) | null,
  readable: true,
  committedAt: '2020-01-01T00:00:00Z',
};

const candidate = (number: number): GithubMergeCandidate => ({
  number,
  url: `https://github.com/${REPO}/pull/${number}`,
  title: 'Add export',
  state: 'open',
  headSha: SHA,
  headRef: 'feat/x',
  headRepo: REPO,
  baseRef: 'main',
  mergeState: 'ready',
  methods: ['squash', 'merge'],
  tokenCanWrite: true,
  tokenAccount: 'hive-bot',
  reviews: { approvedBy: ['cara'], changesRequestedBy: [], waitingFor: [] },
  mergedAt: null,
  mergedBy: null,
  mergeCommit: null,
  ...world.pull,
});

const mergedOnGithub = (by = 'hive-bot') => {
  world.pull = { ...world.pull, state: 'merged', mergedAt: '2026-12-28T12:00:00.000Z', mergedBy: by, mergeCommit: 'c0ffee' };
};

const github = {
  access: async () => ({ repo: null, token: 'secret-token' }),
  ciChecks: async (_org: Id, q: { repo?: string; ref?: string }) => ({ configured: true, repo: q.repo ?? null, ref: q.ref ?? null, checks: [{ name: 'build', state: 'success' }] }),
  pullRequest: async () => null,
  pulls: { committedAt: async () => world.committedAt },
  merges: {
    async candidate(_org: Id, { number }: { number: number }) {
      if (!world.readable) throw new Error('GitHub responded 502');
      return candidate(number);
    },
    openOnBranch: async () => world.onBranch,
    async merge(_org: Id, input: { number: number; headSha: string; method: string }) {
      world.asked.push({ number: input.number, headSha: input.headSha, method: input.method });
      if (world.answer) return world.answer();
      mergedOnGithub();
      return { status: 'merged', commit: 'c0ffee' };
    },
  },
} as unknown as GithubService;

class PullRequestMarketplace extends FakeMarketplace {
  override async runAppAction(input: { orgId: Id; action: string; input: unknown }): Promise<JsonObject> {
    if (input.action !== 'github.create_pr') return super.runAppAction(input);
    const number = nextNumber++;
    return { repo: REPO, number, url: `https://github.com/${REPO}/pull/${number}` };
  }
}

const n = (id: string, kind: WorkflowNodeKind, config: WorkflowNode['config'] = {}): WorkflowNode => ({ id, kind, label: id, position: { x: 0, y: 0 }, config });
const chain = (...nodes: WorkflowNode[]): WorkflowGraph => ({
  nodes,
  edges: nodes.slice(1).map((node, i) => ({ id: `e${i}`, source: nodes[i]!.id, target: node.id, ...(nodes[i]!.kind === 'approval' ? { condition: 'approve' } : {}) })),
});
const openPr = n('pr', 'action', { action: 'github.create_pr', params: { repo: REPO, title: 'T', head: 'feat/x' } });
const gate = () => n('release', 'approval', { approvers: [admin.id], criteria: 'ok' });
const deploy = n('deploy', 'human_task', { title: 'Deploy' });
const delivery = () => chain(n('start', 'start'), openPr, gate(), deploy, n('end', 'end'));
const withoutGate = () => chain(n('start', 'start'), openPr, deploy, n('end', 'end'));

const call = (method: 'GET' | 'POST', url: string, as: Person | string, payload?: object) =>
  t.app.inject({ method, url, remoteAddress: ownRateLimit(), headers: { ...t.bearer(typeof as === 'string' ? as : as.token), 'x-hive-org': orgId }, ...(payload ? { payload } : {}) });
const engine = () => workflowsInternals.get(t.services)!.engine;
const keyOf = (body: string) => (JSON.parse(body) as { error?: { key?: string } }).error?.key;
const viewOf = async (runId: Id) => (await t.services.workflows.getRun(runId)) as WorkflowRunView;
const statusOf = async (runId: Id, nodeId: string) => (await viewOf(runId)).steps.findLast((s) => s.nodeId === nodeId)?.status;

async function start(graph: WorkflowGraph, as: Person = admin, opts: { projectId?: Id | null; taskId?: Id } = {}): Promise<Id> {
  const created = await call('POST', '/api/workflows', as, { name: 'Delivery', graph });
  expect(created.statusCode, created.body).toBe(201);
  const started = await call('POST', `/api/workflows/${created.json().workflow.id}/runs`, as, {
    projectId: opts.projectId === undefined ? projectId : opts.projectId,
    ...(opts.taskId ? { taskId: opts.taskId } : {}),
  });
  expect(started.statusCode, started.body).toBe(201);
  const runId = started.json().run.id as Id;
  await waitUntil(async () => {
    await engine().idle();
    return ['succeeded', 'failed', 'blocked'].includes((await viewOf(runId)).status);
  });
  return runId;
}

const approve = async (runId: Id) => {
  const res = await call('POST', `/api/workflows/runs/${runId}/approvals/release`, admin, { decision: 'approve' });
  expect(res.statusCode, res.body).toBe(200);
  await waitUntil(async () => (await statusOf(runId, 'deploy')) === 'blocked');
};

async function list(runId: Id, as: Person = admin): Promise<RunPullRequest[]> {
  const res = await call('GET', `/api/workflows/runs/${runId}/pull-requests`, as);
  expect(res.statusCode, res.body).toBe(200);
  return runPullRequestsResponseSchema.parse(res.json()).pullRequests;
}

const only = async (runId: Id, as: Person = admin) => {
  const all = await list(runId, as);
  expect(all).toHaveLength(1);
  return all[0]!;
};

const mergeUrl = (pr: Pick<RunPullRequest, 'id' | 'runId'>) => `/api/workflows/runs/${pr.runId}/pull-requests/${pr.id}/merge`;
const merge = (pr: Pick<RunPullRequest, 'id' | 'runId'>, as: Person | string = admin, over: object = {}) => call('POST', mergeUrl(pr), as, { headSha: SHA, method: 'squash', ...over });

async function released(): Promise<RunPullRequest> {
  const runId = await start(delivery());
  await approve(runId);
  return only(runId);
}

beforeAll(async () => {
  t = await createTestApp({ modules: ['workflows'], env: { HIVE_WORKFLOW_PULL_REQUEST_CHECK_MS: '0' } });
  const agents = Object.assign(new FakeAgents(), {
    usage: { workflowRunsOnBranch: async () => [], workflowRunBranches: async ({ workflowRunId }: { workflowRunId: Id }) => branches.get(workflowRunId) ?? [] },
  });
  for (const name of ['agents', 'chatAgents'] as const) t.services.provide(name, agents as unknown as AgentsService);
  t.services.provide('chat', new FakeChat() as unknown as ChatService);
  t.services.provide('tasks', new FakeTasks(t.bus) as unknown as TasksService);
  t.services.provide('marketplace', new PullRequestMarketplace() as unknown as MarketplaceService);
  t.services.provide('github', github);
  const person = async (name: string): Promise<Person> => {
    const s = await t.login(`${name}@merge.test`, name);
    return { token: s.token, id: s.user.id };
  };
  boss = await person('boss');
  admin = await person('ada');
  member = await person('max');
  orgId = (await t.identity.listOrgs(boss.id))[0]!.id;
  await t.db`UPDATE org_members SET role = 'admin' WHERE org_id = ${orgId} AND user_id = ${admin.id}`;
  projectId = (await call('POST', '/api/projects', boss, { name: 'App' })).json().project.id;
  await t.db`INSERT INTO project_repos (org_id, project_id, slug, name, role, source_kind, source, github_repo)
             VALUES (${orgId}, ${projectId}, 'app', 'App', 'other', 'github', ${REPO}, ${REPO})`;
  agents.add(agentFixture(orgId, 'writer', 'Writer'), () => ({ result: `https://github.com/${REPO}/pull/666` }));
});

afterAll(() => t.close());

beforeEach(async () => {
  await t.db`DELETE FROM workflow_pull_requests`;
  branches.clear();
  Object.assign(world, { pull: {}, onBranch: [], asked: [], answer: null, readable: true, committedAt: '2020-01-01T00:00:00Z' });
});

describe('merging from a run', () => {
  it('shows the state of the exact commit, merges it and records who did it', async () => {
    const pr = await released();
    expect(pr).toMatchObject({
      repo: 'acme/app',
      state: 'open',
      block: null,
      details: { headSha: SHA, checks: [{ name: 'build', state: 'success' }], reviews: { approvedBy: ['cara'] }, githubAccount: 'hive-bot', changedAfterGate: false },
      completes: { nodeId: 'deploy', label: 'deploy' },
    });
    const res = await merge(pr);
    expect(res.statusCode, res.body).toBe(200);
    expect(mergePullRequestResponseSchema.parse(res.json())).toMatchObject({
      stepCompleted: false,
      pullRequest: { state: 'merged', merged: { byName: 'ada', headSha: SHA, commit: 'c0ffee', githubAccount: 'hive-bot', at: '2026-12-28T12:00:00.000Z' } },
    });
    expect(world.asked).toEqual([{ number: pr.number, headSha: SHA, method: 'squash' }]);
    expect(await statusOf(pr.runId, 'deploy')).toBe('blocked');
    expect((await only(pr.runId)).merged?.byName).toBe('ada');
    const audit = await t.db<{ actorId: Id; data: JsonObject }[]>`SELECT actor_id, data FROM audit_log WHERE action = 'workflow.pull_request.merged' AND target = ${pr.runId}`;
    expect(audit).toMatchObject([{ actorId: admin.id, data: { headSha: SHA, githubAccount: 'hive-bot' } }]);
    expect(await t.db`SELECT state FROM workflow_pull_requests WHERE id = ${pr.id}`).toMatchObject([{ state: 'merged' }]);
  });

  it('completes the Deploy step only when the person asks for it', async () => {
    const pr = await released();
    const res = await merge(pr, admin, { completeNodeId: 'deploy' });
    expect(res.json()).toMatchObject({ stepCompleted: true });
    await waitUntil(async () => (await viewOf(pr.runId)).status === 'succeeded');
    const step = (await viewOf(pr.runId)).steps.find((s) => s.nodeId === 'deploy')!;
    expect(step.output).toMatchObject({ completedBy: admin.id, comment: `Merged acme/app#${pr.number} at ${SHA}` });
  });

  it('a double click asks GitHub once and both answers say merged', async () => {
    const pr = await released();
    const answers = await Promise.all([merge(pr, admin, { completeNodeId: 'deploy' }), merge(pr, admin, { completeNodeId: 'deploy' })]);
    for (const res of answers) expect(res.json()).toMatchObject({ stepCompleted: true, pullRequest: { state: 'merged', merged: { byName: 'ada' } } });
    expect(world.asked).toHaveLength(1);
  });

  it('a lost answer is not reported as merged, and the next look finds out and keeps the person', async () => {
    const pr = await released();
    world.answer = async () => ({ status: 'unknown' });
    const lost = await merge(pr);
    expect([lost.statusCode, keyOf(lost.body)]).toEqual([409, 'mergeNotConfirmed']);
    mergedOnGithub();
    expect((await only(pr.runId)).merged).toMatchObject({ byName: 'ada', commit: 'c0ffee' });
    expect((await merge(pr)).statusCode).toBe(200);
    expect(world.asked).toHaveLength(1);
  });

  it('credits the latest person when more than one answer was lost', async () => {
    const pr = await released();
    world.answer = async () => ({ status: 'unknown' });
    await merge(pr);
    await t.db`UPDATE workflow_merges SET requested_name = 'earlier' WHERE pull_request_id = ${pr.id}`;
    await merge(pr);
    mergedOnGithub();
    expect((await only(pr.runId)).merged?.byName).toBe('ada');
    expect(await t.db`SELECT state FROM workflow_merges WHERE pull_request_id = ${pr.id} ORDER BY requested_at`).toMatchObject([{ state: 'refused' }, { state: 'merged' }]);
  });

  it('does not credit a person when somebody else merged on GitHub', async () => {
    const pr = await released();
    world.answer = async () => ({ status: 'unknown' });
    await merge(pr);
    mergedOnGithub('cara');
    expect((await only(pr.runId)).merged).toMatchObject({ byName: null, githubAccount: null });
  });

  it('finds the pull request an agent opened by its branch, not by what the agent wrote', async () => {
    const agentRun = chain(n('start', 'start'), n('work', 'agent', { agentSlug: 'writer', instruction: 'x' }), n('end', 'end'));
    const runId = await start(agentRun);
    expect(await list(runId)).toEqual([]);
    branches.set(runId, [{ githubRepo: REPO, branch: 'hive/a' }]);
    world.onBranch = [{ number: 41, url: `https://github.com/${REPO}/pull/41` }];
    expect(await only(runId)).toMatchObject({ number: 41, block: null });
  });

  it('shows the pull request on the task, only for runs the viewer may read', async () => {
    const { task } = (await t.services.tasks.createTaskDeduped({ orgId, projectId, title: 'Export', dedupeKey: 'k' }, { kind: 'system' })) as { task: { id: Id } };
    const runId = await start(withoutGate(), admin, { taskId: task.id });
    const onTask = async (as: Person) => runPullRequestsResponseSchema.parse((await call('GET', `/api/workflows/tasks/${task.id}/pull-requests`, as)).json()).pullRequests;
    expect(await onTask(admin)).toMatchObject([{ runId, block: null }]);
    expect(await onTask(boss)).toEqual([]);
  });

  it('warns when the newest commit is younger than the approval of the gate', async () => {
    world.committedAt = '2099-01-01T00:00:00Z';
    expect((await released()).details?.changedAfterGate).toBe(true);
  });
});

describe('what a merge refuses', () => {
  const refused = async (pr: Pick<RunPullRequest, 'id' | 'runId'>, key: string, status = 409, over: object = {}) => {
    const res = await merge(pr, admin, over);
    expect([res.statusCode, keyOf(res.body)], res.body).toEqual([status, key]);
  };

  it('a head that moved, before GitHub is asked and when GitHub notices it', async () => {
    const pr = await released();
    world.pull = { headSha: NEW_SHA };
    await refused(pr, 'mergeHeadMoved');
    expect(world.asked).toEqual([]);
    world.pull = {};
    world.answer = async () => ({ status: 'refused', reason: 'head_moved', message: 'Head branch was modified' });
    await refused(pr, 'mergeHeadMoved');
  });

  it('a gate that still waits', async () => {
    const pr = await only(await start(delivery()));
    expect(pr.block).toEqual({ key: 'mergeGateWaiting', params: { gate: 'release' } });
    await refused(pr, 'mergeGateWaiting');
    expect(world.asked).toEqual([]);
  });

  it('a gate the run has not reached', async () => {
    const pr = await only(await start(chain(n('start', 'start'), openPr, deploy, gate(), n('end', 'end'))));
    await refused(pr, 'mergeGateAhead');
  });

  it('a gate of another run on the same pull request', async () => {
    const pr = await released();
    const other = await start(chain(n('start', 'start'), gate(), n('end', 'end')), boss);
    await t.db`INSERT INTO workflow_pull_request_runs (pull_request_id, run_id, link) VALUES (${pr.id}, ${other}, 'trigger')`;
    await refused(pr, 'mergeOtherRunGate');
  });

  it('an older run of the flow', async () => {
    const pr = await released();
    await t.db`
      INSERT INTO workflow_runs (workflow_id, workflow_version, org_id, status, started_by_kind, flow_id, started_at)
      SELECT workflow_id, workflow_version, org_id, 'cancelled', 'system', id, now() + interval '1 minute' FROM workflow_runs WHERE id = ${pr.runId}`;
    await refused(pr, 'mergeNewerRun');
  });

  it('a repository outside the project and a run without a project', async () => {
    await t.db`UPDATE project_repos SET github_repo = 'acme/other', source = 'acme/other' WHERE project_id = ${projectId}`;
    try {
      await refused(await released(), 'mergeRepoNotInProject');
    } finally {
      await t.db`UPDATE project_repos SET github_repo = ${REPO}, source = ${REPO} WHERE project_id = ${projectId}`;
    }
    await refused(await only(await start(withoutGate(), admin, { projectId: null })), 'mergeRepoNotInProject');
  });

  it('a pull request of another run, and one a person typed into a step', async () => {
    const pr = await released();
    const other = await start(chain(n('start', 'start'), n('end', 'end')));
    await refused({ id: pr.id, runId: other }, 'mergePullRequestNotOfRun', 404);
    await t.db`UPDATE workflow_steps SET output = output || '{"manual": true}' WHERE run_id = ${pr.runId} AND node_id = 'pr'`;
    await refused(pr, 'mergePullRequestNotOfRun', 404);
  });

  it.each([
    [{ mergeState: 'blocked' }, 'mergeProtected'],
    [{ mergeState: 'behind' }, 'mergeBehind'],
    [{ mergeState: 'conflicts' }, 'mergeConflicts'],
    [{ mergeState: 'checking' }, 'mergeStillChecking'],
    [{ mergeState: 'draft' }, 'mergeDraft'],
    [{ tokenCanWrite: false }, 'mergeTokenCannotWrite'],
    [{ headRepo: 'eve/app' }, 'mergeFromFork'],
    [{ state: 'closed' }, 'mergeAlreadyClosed'],
  ] as [Partial<GithubMergeCandidate>, string][])('GitHub state %j', async (pull, key) => {
    const pr = await released();
    world.pull = pull;
    expect((await only(pr.runId)).block?.key).toBe(key);
    await refused(pr, key);
    expect(world.asked).toEqual([]);
  });

  it('a way of merging the repository does not allow, and a GitHub that does not answer', async () => {
    const pr = await released();
    await refused(pr, 'mergeMethodNotAllowed', 400, { method: 'rebase' });
    world.readable = false;
    await refused(pr, 'mergeGithubNotReadable');
    expect(await only(pr.runId)).toMatchObject({ details: null, block: { key: 'mergeGithubNotReadable' } });
  });

  it('shows the refusal of GitHub, records it and leaves the step open', async () => {
    const pr = await released();
    world.answer = async () => ({ status: 'refused', reason: 'not_allowed', message: 'Changes must be made through the merge queue' });
    const res = await merge(pr, admin, { completeNodeId: 'deploy' });
    expect(res.statusCode).toBe(409);
    expect(res.json().error.message).toContain('merge queue');
    expect(await statusOf(pr.runId, 'deploy')).toBe('blocked');
    expect(await t.db`SELECT state, requested_name FROM workflow_merges WHERE pull_request_id = ${pr.id}`).toMatchObject([{ state: 'refused', requestedName: 'ada' }]);
  });
});

describe('only a person in the app may merge (D5, D58, D151)', () => {
  it('refuses an API token of an admin, an unknown bearer and no session', async () => {
    const pr = await released();
    const apiToken = (await t.auth.createApiToken(admin.id, 'script')).token;
    const byToken = await merge(pr, apiToken);
    expect([byToken.statusCode, keyOf(byToken.body)]).toEqual([403, 'mergePersonInAppOnly']);
    expect((await merge(pr, 'device-or-remote-agent-token')).statusCode).toBe(401);
    expect((await t.app.inject({ method: 'POST', url: mergeUrl(pr), payload: { headSha: SHA, method: 'squash' } })).statusCode).toBe(401);
    expect(world.asked).toEqual([]);
  });

  it('a member who started the run sees why they cannot merge; an admin outside the run sees nothing', async () => {
    const runId = await start(withoutGate(), member);
    const pr = await only(runId, member);
    expect(pr.block?.key).toBe('mergeAdminsOnly');
    const asMember = await merge(pr, member);
    expect([asMember.statusCode, keyOf(asMember.body)]).toEqual([403, 'mergeAdminsOnly']);
    expect((await call('GET', `/api/workflows/runs/${runId}/pull-requests`, boss)).statusCode).toBe(403);
    expect((await merge(pr, boss)).statusCode).toBe(403);
    expect(world.asked).toEqual([]);
  });

  it('no workflow step can merge', async () => {
    const runId = await start(chain(n('start', 'start'), openPr, n('m', 'action', { action: 'github.merge_pr', params: { repo: REPO, number: 1 } }), n('end', 'end')));
    expect(world.asked).toEqual([]);
    expect(await viewOf(runId)).toBeDefined();
  });

  it('the services other modules, agents and automations get have no merge', () => {
    for (const name of ['workflows', 'chatWorkflows', 'agentWorkflows', 'taskWorkflows'] as const) {
      expect(Object.keys(t.services.get(name)).filter((method) => /merge|pullRequest/i.test(method))).toEqual([]);
    }
  });

  it('one place in the server asks GitHub to merge, and one route calls it', () => {
    const files = readdirSync(SERVER_SRC, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'));
    const using = (pattern: RegExp) => files.filter((f) => pattern.test(readFileSync(join(SERVER_SRC, f), 'utf8'))).sort();
    expect(using(/merges\s*\.merge\b|\{[^}]*\bmerge\b[^}]*\}\s*=\s*[^;]*\bmerges\b/)).toEqual(['modules/workflows/merge/merge.ts']);
    expect(using(/engine\s*\.mergePullRequest\b/)).toEqual(['modules/workflows/routes/pull-requests.ts']);
    expect(using(/\.merges\b/)).toEqual(['modules/workflows/merge/merge.ts', 'modules/workflows/merge/view.ts']);
  });

  it('the GitHub app offers agents and workflows no merge', () => {
    const plugins = join(SERVER_SRC, '../../../plugins/github');
    for (const version of readdirSync(plugins).filter((v) => /^\d/.test(v))) {
      const { app } = JSON.parse(readFileSync(join(plugins, version, 'manifest.json'), 'utf8')) as { app: { tools: string[]; actions: string[] } };
      expect([...app.tools, ...app.actions].filter((name) => /merge/.test(name))).toEqual([]);
    }
  });
});
