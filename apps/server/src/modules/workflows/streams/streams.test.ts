import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  EMPTY_USAGE_TOTALS,
  proposedWorkStreamPlanSchema,
  workStreamDetailSchema,
  workStreamListSchema,
  workStreamResponseSchema,
  type AgentsService,
  type ChatService,
  type DashboardDecision,
  type GithubPull,
  type GithubPullRequest,
  type GithubService,
  type Id,
  type TasksService,
  type WorkflowRunFacts,
  type WorkStreamDetail,
  type WorkStreamTaskView,
} from '@hive/contracts';
import { FakeRunners } from '../../../../test/fake-runners.ts';
import { createTestApp, waitUntil, type TestApp } from '../../../../test/helpers.ts';
import { workflowsDashboard } from '../dashboard.ts';
import { workflowsInternals } from '../index.ts';
import { agentFixture, FakeAgents, FakeChat, FakeTasks } from '../test-fakes.ts';
import { WorkStreams } from './core.ts';

interface Person {
  token: string;
  id: Id;
}

const REPO = 'acme/app';
let t: TestApp;
let boss: Person;
let ala: Person;
let bob: Person;
let orgId: Id;
let projectId: Id;
let repoId: Id;
let coderId: Id;
let plannerId: Id;
let tasks: FakeTasks;
let plannerAnswer = '';
const agents = new FakeAgents();
const facts = new Map<Id, WorkflowRunFacts>();
const pulls = new Map<number, { head: string; base?: string; state: GithubPullRequest['state'] }>();
const notices: { users: Id[]; title: string }[] = [];
const github = { down: false };

const internals = () => workflowsInternals.get(t.services)!;
const streams = () => internals().streams;

const QUIET_ROUNDS = 4;

async function unsettled(): Promise<boolean> {
  const rows = await t.db`
    SELECT 1 FROM workflow_stream_tasks x JOIN workflow_streams s ON s.id = x.stream_id LEFT JOIN workflow_runs r ON r.id = x.run_id
    WHERE x.state = 'started' AND s.status = 'running' AND (r.id IS NULL OR r.status IN ('succeeded', 'failed', 'cancelled'))
    UNION ALL SELECT 1 FROM workflow_runs r WHERE r.status IN ('pending', 'running')
      AND NOT EXISTS (SELECT 1 FROM workflow_steps p WHERE p.run_id = r.id AND p.node_id = 'agent' AND p.status = 'running') LIMIT 1`;
  return rows.length > 0;
}

const planned = (id: Id) => waitUntil(async () => (await t.db`SELECT 1 FROM workflow_streams WHERE id = ${id} AND status = 'planning'`).length === 0);
const ended = (runId: Id) => waitUntil(async () => (await t.db`SELECT 1 FROM workflow_runs WHERE id = ${runId} AND status IN ('succeeded', 'failed', 'cancelled')`).length > 0);

async function settle(): Promise<void> {
  let last = '';
  for (let quiet = 0; quiet < QUIET_ROUNDS;) {
    await streams().idle();
    await internals().engine.idle();
    await t.bus.idle();
    await new Promise((r) => setTimeout(r, 10));
    const now = JSON.stringify(
      await t.db`
        SELECT (SELECT jsonb_agg(s ORDER BY s.id) FROM workflow_streams s) AS streams, (SELECT jsonb_agg(x ORDER BY x.stream_id, x.key) FROM workflow_stream_tasks x) AS tasks,
               (SELECT jsonb_agg(jsonb_build_array(p.id, p.status) ORDER BY p.id) FROM workflow_steps p) AS steps`,
    );
    quiet = now === last && !(await unsettled()) ? quiet + 1 : 0;
    last = now;
  }
}

async function call(method: 'GET' | 'POST', path: string, as: Person, payload?: object) {
  return t.app.inject({ method, url: `/api/workflows/streams${path}`, headers: t.bearer(as.token), ...(payload ? { payload } : {}) });
}

async function read(id: Id, as = ala): Promise<WorkStreamDetail> {
  await settle();
  const res = await call('GET', `/${id}`, as);
  expect(res.statusCode, res.body).toBe(200);
  return workStreamDetailSchema.parse(res.json().stream);
}

async function act(id: Id, path: string, payload?: object, as = ala, status = 200): Promise<string> {
  const res = await call('POST', `/${id}/${path}`, as, payload);
  expect(res.statusCode, res.body).toBe(status);
  if (path === 'replan') await planned(id);
  await settle();
  return res.body;
}

const task = (key: string, dependsOn: string[] = [], over: object = {}) => ({
  key,
  title: `Build ${key}`,
  description: `Do ${key}`,
  acceptanceCriteria: [`${key} works`],
  dependsOn,
  agent: 'coder',
  repository: 'app',
  ...over,
});
const answer = (...list: object[]) => `Here is the split.\n\n\`\`\`json\n${JSON.stringify({ tasks: list })}\n\`\`\``;

async function propose(...list: object[]): Promise<WorkStreamDetail> {
  plannerAnswer = answer(...list);
  const res = await call('POST', '', ala, { projectId, title: 'Billing', goal: 'Ship billing', plannerAgentId: plannerId });
  expect(res.statusCode, res.body).toBe(201);
  const { id } = res.json().stream;
  await planned(id);
  return read(id);
}

const LIMITS = { budgetUsd: 20, maxStarts: 20, maxParallel: 3 };
const approval = (s: WorkStreamDetail, over: object = {}) => ({ version: s.plan!.version, hash: s.plan!.hash, ...LIMITS, ...over });

async function running(list: object[], limits: object = {}): Promise<WorkStreamDetail> {
  const s = await propose(...list);
  expect(s.issues).toEqual([]);
  await act(s.id, 'approve', approval(s, limits));
  return read(s.id);
}

const of = (s: WorkStreamDetail, key: string): WorkStreamTaskView => s.tasks.find((x) => x.key === key)!;
const states = (s: WorkStreamDetail) => Object.fromEntries(s.tasks.map((x) => [x.key, x.state]));
const codeRuns = () => agents.calls.filter((c) => c.agentId === coderId);
const runOf = (key: string) => codeRuns().findLast((c) => c.options.prompt.includes(`Title: Build ${key}\n`))!;

async function finish(s: WorkStreamDetail, key: string, prNumber: number | null, pull: { head?: string; base?: string } = {}): Promise<void> {
  const { branch } = of(await read(s.id), key);
  if (prNumber !== null) pulls.set(prNumber, { head: pull.head ?? branch!, state: 'open', ...(pull.base ? { base: pull.base } : {}) });
  agents.finish(runOf(key).runId, prNumber === null ? 'Finished' : `Done\n\`\`\`json\n{"prUrl":"https://github.com/${REPO}/pull/${prNumber}"}\n\`\`\``);
  await ended(of(await call('GET', `/${s.id}`, ala).then((res) => workStreamDetailSchema.parse(res.json().stream)), key).runId!);
  await settle();
}

async function endPull(prNumber: number, state: 'merged' | 'closed'): Promise<void> {
  pulls.get(prNumber)!.state = state;
  await t.db`UPDATE workflow_pull_requests SET next_check_at = now() WHERE state = 'open'`;
  await internals().pullRequests.sweep();
  await settle();
}

beforeAll(async () => {
  t = await createTestApp({ modules: ['workflows'], env: { HIVE_WORKFLOW_PULL_REQUEST_CHECK_MS: '0' } });
  const service = Object.assign(agents, { usage: { workflowRunFacts: async (_org: Id, ids: Id[]) => new Map(ids.flatMap((id) => (facts.has(id) ? [[id, facts.get(id)!] as const] : []))) } });
  for (const name of ['agents', 'chatAgents'] as const) t.services.provide(name, service as unknown as AgentsService);
  t.services.provide('chat', new FakeChat() as unknown as ChatService);
  tasks = new FakeTasks(t.bus);
  t.services.provide('tasks', tasks as unknown as TasksService);
  const at = () => new Date().toISOString();
  t.services.provide('github', {
    async pullRequest(_org: Id, { number }: { number: number }): Promise<GithubPullRequest | null> {
      const p = pulls.get(number);
      return p ? { state: p.state, url: '', fromFork: false, mergedAt: p.state === 'merged' ? at() : null, closedAt: p.state === 'open' ? null : at(), mergeCommit: null } : null;
    },
    pulls: {
      async pull(_org: Id, { repo, number }: { repo: string; number: number }): Promise<GithubPull> {
        const p = pulls.get(number);
        if (github.down || !p) throw new Error('GitHub responded 502');
        return {
          number,
          url: `https://github.com/${repo}/pull/${number}`,
          open: p.state === 'open',
          headSha: 'a',
          headRef: p.head,
          headRepo: repo,
          baseRef: p.base ?? 'main',
          defaultBranch: 'main',
          conflicts: null,
        };
      },
    },
  } as unknown as GithubService);
  t.bus.on('notification', ({ notification }, meta) => {
    const audience = meta.audience;
    notices.push({ users: audience && !Array.isArray(audience) && 'users' in audience ? (audience.users ?? []) : [], title: notification.title });
  });
  const person = async (name: string) => {
    const s = await t.login(`${name}@example.com`, name);
    return { token: s.token, id: s.user.id };
  };
  boss = await person('boss');
  ala = await person('ala');
  bob = await person('bob');
  orgId = (await t.app.inject({ method: 'GET', url: '/api/orgs', headers: t.bearer(ala.token) })).json().orgs[0].id;
  const runners = new FakeRunners();
  for (const p of [boss, ala, bob]) runners.add(p.id, orgId);
  t.services.provide('runners', runners.service());
  projectId = (await t.app.inject({ method: 'POST', url: '/api/projects', headers: t.bearer(boss.token), payload: { name: 'App' } })).json().project.id;
  await t.db`DELETE FROM project_repos WHERE project_id = ${projectId}`;
  [{ id: repoId }] = await t.db<[{ id: Id }]>`
    INSERT INTO project_repos (org_id, project_id, slug, name, source_kind, source, github_repo, default_branch, is_primary)
    VALUES (${orgId}, ${projectId}, 'app', 'App', 'github', ${REPO}, ${REPO}, 'main', true) RETURNING id`;
  plannerId = agents.add(agentFixture(orgId, 'planner', 'Planner'), () => ({ result: plannerAnswer })).id;
  coderId = agents.add(agentFixture(orgId, 'coder', 'Coder'), () => ({ hang: true })).id;
  agents.add({ ...agentFixture(orgId, 'private', 'Private'), ownerId: bob.id, invocationPolicy: { mode: 'owner', allowlist: [] } }, () => ({ result: 'x' }));
  agents.add({ ...agentFixture(orgId, 'off', 'Off'), disabledAt: new Date().toISOString() }, () => ({ result: 'x' }));
  agents.add(agentFixture(crypto.randomUUID(), 'foreign', 'Foreign'), () => ({ result: 'x' }));
});

afterAll(() => t.close());

beforeEach(async () => {
  await t.db`UPDATE workflow_streams SET status = 'cancelled' WHERE status NOT IN ('done', 'cancelled')`;
  await streams().sweep();
  await settle();
  await t.db`DELETE FROM workflow_streams`;
  await t.db`DELETE FROM workflow_pull_requests`;
  agents.calls.length = 0;
  agents.behaviour[coderId] = () => ({ hang: true });
  facts.clear();
  pulls.clear();
  notices.length = 0;
  github.down = false;
});

describe('the plan an agent proposes', () => {
  it('waits for a person: nothing starts, the payer is named and told', async () => {
    const s = await propose(task('api'), task('ui', ['api']));
    expect(s).toMatchObject({ status: 'proposed', plan: { version: 1, approved: false, author: 'agent' }, payer: { id: ala.id, name: 'ala' }, limits: null, canManage: true });
    expect(s.tasks).toMatchObject([
      { key: 'api', acceptanceCriteria: ['api works'], agentName: 'Coder', repoName: 'App', repoId, group: 'not_started', hold: 'plan' },
      { key: 'ui', dependsOn: ['api'] },
    ]);
    expect(codeRuns()).toHaveLength(0);
    expect([...tasks.tasks.values()].filter((x) => x.title === 'Build api')).toHaveLength(0);
    expect(notices).toEqual([{ users: [ala.id], title: 'Plan to approve: Billing' }]);
    const planner = agents.calls[0]!;
    expect(planner.options.actingUserId).toBe(ala.id);
    expect(planner.options.prompt).toContain('- coder: Coder');
    expect(planner.options.prompt).not.toMatch(/- (private|off|foreign):/);
  });

  it.each([
    ['a cycle', [task('a', ['b']), task('b', ['a'])], 'cycle'],
    ['a dependency on itself', [task('a', ['a'])], 'cycle'],
    ['an unknown dependency', [task('a', ['ghost'])], 'unknown_dependency'],
    ['the same key twice', [task('a'), task('a')], 'duplicate_key'],
    ['an agent that belongs to someone else', [task('a', [], { agent: 'private' })], 'unknown_agent'],
    ['an agent that is turned off', [task('a', [], { agent: 'off' })], 'unknown_agent'],
    ['an agent of another organization', [task('a', [], { agent: 'foreign' })], 'unknown_agent'],
    ['a repository outside the project', [task('a', [], { repository: 'secret' })], 'unknown_repository'],
    ['no acceptance criteria', [task('a', [], { acceptanceCriteria: [] })], 'invalid_plan'],
    ['too many tasks', Array.from({ length: 21 }, (_, i) => task(`t${i}`)), 'invalid_plan'],
    ['a description that is too long', [task('a', [], { description: 'x'.repeat(4001) })], 'invalid_plan'],
    ['no tasks', [], 'invalid_plan'],
  ])('is refused with %s', async (_name, list, code) => {
    const s = await propose(...list);
    expect(s.status).toBe('plan_failed');
    expect(s.issues.map((i) => i.code)).toContain(code);
    expect(s.plan).toBeNull();
  });

  it('drops characters the database cannot keep', () => {
    const nul = String.fromCharCode(0);
    expect(proposedWorkStreamPlanSchema.parse({ tasks: [task('a', [], { title: `A${nul}B` })] }).tasks[0]!.title).toBe('AB');
  });

  it('can be asked for again after a failure', async () => {
    const s = await propose();
    plannerAnswer = answer(task('api'));
    await act(s.id, 'replan', { instruction: 'One task is enough' });
    expect(await read(s.id)).toMatchObject({ status: 'proposed', plan: { version: 1, note: 'One task is enough' } });
    expect(agents.calls.at(-1)!.options.prompt).toContain('One task is enough');
  });
});

describe('approval', () => {
  it('holds only for the exact version the person saw', async () => {
    const seen = await propose(task('api'));
    const edited = seen.tasks.map(({ key, title, description, dependsOn, agentId, repoId: repo }) => ({
      key,
      title,
      description,
      dependsOn,
      agentId,
      repoId: repo,
      acceptanceCriteria: ['Something else'],
    }));
    await act(seen.id, 'plan', { baseHash: seen.plan!.hash, tasks: edited });
    await act(seen.id, 'approve', approval(seen), ala, 409);
    await act(seen.id, 'approve', { ...approval(seen), version: 2 }, ala, 409);
    expect(codeRuns()).toHaveLength(0);
    const now = await read(seen.id);
    expect(now.plan).toMatchObject({ version: 2, author: 'user' });
    await act(seen.id, 'approve', approval(now));
    expect(codeRuns()).toHaveLength(1);
    expect(codeRuns()[0]!.options.prompt).toContain('Something else');
  });

  it('belongs to the person who pays, in the app: not to a colleague, an admin or an API token', async () => {
    const s = await propose(task('api'));
    await act(s.id, 'approve', approval(s), bob, 403);
    await act(s.id, 'approve', approval(s), boss, 403);
    const api = { id: ala.id, token: (await t.auth.createApiToken(ala.id, 'script')).token };
    await act(s.id, 'approve', approval(s), api, 403);
    expect((await read(s.id)).status).toBe('proposed');
    expect(codeRuns()).toHaveLength(0);
  });

  it('checks the plan again: an agent turned off in the meantime blocks it', async () => {
    const s = await propose(task('api'));
    const coder = agents.agents.find((a) => a.id === coderId)!;
    coder.disabledAt = new Date().toISOString();
    try {
      expect(await act(s.id, 'approve', approval(s), ala, 400)).toContain('unknown_agent');
    } finally {
      coder.disabledAt = null;
    }
  });
});

describe('running', () => {
  it('starts ready tasks in parallel on their own branches, paid by the approver, and a dependent only after the merge', async () => {
    const s = await running([task('api'), task('docs'), task('ui', ['api'])]);
    expect(states(s)).toEqual({ api: 'started', docs: 'started', ui: 'waiting' });
    expect(of(s, 'ui')).toMatchObject({ hold: 'dependencies', waitsFor: ['api'] });
    expect(new Set([of(s, 'api').branch, of(s, 'docs').branch]).size).toBe(2);
    expect(codeRuns().map((c) => c.options.actingUserId)).toEqual([ala.id, ala.id]);
    expect(runOf('api').options.prompt).toContain(`create the branch ${of(s, 'api').branch} from origin/main`);
    expect(tasks.tasks.get(of(s, 'api').taskId!)).toMatchObject({ projectId, repoId, title: 'Build api', status: 'in_progress' });

    await finish(s, 'api', 7);
    expect(of(await read(s.id), 'api')).toMatchObject({ state: 'in_review', group: 'in_review', reason: null, pullRequest: { repo: REPO, number: 7, state: 'open' } });
    expect(codeRuns()).toHaveLength(2);

    await endPull(7, 'merged');
    const after = await read(s.id);
    expect(states(after)).toEqual({ api: 'done', docs: 'started', ui: 'started' });
    expect(runOf('ui').options.prompt).toContain(`Build api (https://github.com/${REPO}/pull/7)`);

    await finish(s, 'docs', 8);
    await finish(s, 'ui', 9);
    await endPull(8, 'merged');
    await endPull(9, 'merged');
    expect((await read(s.id)).status).toBe('done');
    expect(notices.at(-1)!.title).toBe('Work stream finished: Billing');
  });

  it('never runs more tasks at once than the person allowed', async () => {
    const s = await running([task('a'), task('b'), task('c')], { maxParallel: 1 });
    expect(states(s)).toEqual({ a: 'started', b: 'waiting', c: 'waiting' });
    expect(of(s, 'b').hold).toBe('slots');
    await finish(s, 'a', 1);
    expect(states(await read(s.id))).toEqual({ a: 'in_review', b: 'started', c: 'waiting' });
  });

  it('stops only the dependents of a failed task, and a retry is a new attempt on a new branch', async () => {
    const s = await running([task('api'), task('ui', ['api']), task('docs'), task('site', ['docs'])]);
    await internals().engine.cancelRun({ runId: of(s, 'api').runId!, actingUserId: ala.id });
    await finish(s, 'docs', 3);
    await endPull(3, 'merged');
    const failed = await read(s.id);
    expect(states(failed)).toEqual({ api: 'failed', ui: 'waiting', docs: 'done', site: 'started' });
    expect(of(failed, 'api')).toMatchObject({ group: 'needs_you', reason: 'run_cancelled' });
    expect(failed.status).toBe('running');
    await act(s.id, 'tasks/api/retry');
    expect(of(await read(s.id), 'api')).toMatchObject({ state: 'started', attempt: 2, branch: `${of(s, 'api').branch}-2` });
  });

  it('accepts only the pull request of the assigned branch into the default branch', async () => {
    const s = await running([task('a'), task('b'), task('c')]);
    await finish(s, 'a', 1, { head: 'feat/something-else' });
    await finish(s, 'b', 2, { base: 'develop' });
    await finish(s, 'c', null);
    const after = await read(s.id);
    expect(after.tasks.map((x) => x.reason)).toEqual(['pull_request_mismatch', 'pull_request_mismatch', 'no_pull_request']);
    expect(await t.db`SELECT 1 FROM workflow_pull_requests`).toHaveLength(0);
  });

  it('does not take a pull request for checked while GitHub does not answer', async () => {
    github.down = true;
    const s = await running([task('a')]);
    await finish(s, 'a', 1);
    expect(of(await read(s.id), 'a')).toMatchObject({ state: 'in_review', reason: 'pull_request_unchecked', pullRequest: { state: 'unchecked' } });
    github.down = false;
    await streams().sweep();
    expect(of(await read(s.id), 'a')).toMatchObject({ reason: null, pullRequest: { state: 'open' } });
  });

  it('lets the payer count a task as done by hand', async () => {
    const s = await running([task('a'), task('b', ['a'])]);
    await finish(s, 'a', 1);
    await endPull(1, 'closed');
    expect(of(await read(s.id), 'a')).toMatchObject({ state: 'failed', reason: 'pull_request_closed' });
    await act(s.id, 'tasks/a/done', undefined, bob, 403);
    await act(s.id, 'tasks/a/done');
    expect(await read(s.id)).toMatchObject({ tasks: [{ state: 'done', doneByHand: true }, { state: 'started' }] });
  });

  it('shows a task whose agent waits for a permission as waiting for the person', async () => {
    const s = await running([task('a')]);
    facts.set(of(s, 'a').runId!, { usage: EMPTY_USAGE_TOTALS, revisedAt: [], approvalWaits: [{ from: new Date().toISOString(), to: null }] });
    expect(of(await read(s.id), 'a')).toMatchObject({ group: 'needs_you', reason: 'approval_waits' });
  });
});

describe('the budget', () => {
  it('counts every run of the stream, planning included, and stops only new starts', async () => {
    const s = await running([task('a'), task('b', ['a'])], { budgetUsd: 5 });
    facts.set(s.planner.runId!, { usage: { ...EMPTY_USAGE_TOTALS, costUsd: 2 }, revisedAt: [], approvalWaits: [] });
    facts.set(of(s, 'a').runId!, { usage: { ...EMPTY_USAGE_TOTALS, costUsd: 3, costPartial: true }, revisedAt: [], approvalWaits: [] });
    await finish(s, 'a', 1);
    await endPull(1, 'merged');
    const stopped = await read(s.id);
    expect(stopped).toMatchObject({ status: 'running', budgetUsedUp: true, spend: { costUsd: 5, partial: true, starts: 1 } });
    expect(of(stopped, 'b')).toMatchObject({ state: 'waiting', hold: 'budget' });
    await streams().sweep();
    await settle();
    expect(notices.filter((n) => n.title.startsWith('Budget'))).toHaveLength(1);
    await act(s.id, 'limits', { ...LIMITS, budgetUsd: 50 }, boss, 403);
    await act(s.id, 'limits', { ...LIMITS, budgetUsd: 50 });
    expect(of(await read(s.id), 'b').state).toBe('started');
  });

  it('also limits the number of starts, for runs without a known price', async () => {
    const s = await running([task('a'), task('b')], { maxStarts: 1 });
    expect(states(s)).toEqual({ a: 'started', b: 'waiting' });
    expect(s).toMatchObject({ budgetUsedUp: true, spend: { starts: 1 } });
    expect(of(s, 'b').hold).toBe('budget');
  });
});

describe('a person steers it', () => {
  it('pause stops new starts and leaves running work alone; only the payer resumes', async () => {
    const s = await running([task('a'), task('b', ['a'])]);
    await act(s.id, 'pause', undefined, bob, 403);
    await act(s.id, 'pause', undefined, boss);
    await finish(s, 'a', 1);
    await endPull(1, 'merged');
    expect(await read(s.id)).toMatchObject({ paused: true, tasks: [{ state: 'done' }, { state: 'waiting', hold: 'paused' }] });
    await act(s.id, 'resume', undefined, boss, 403);
    await act(s.id, 'resume');
    expect(of(await read(s.id), 'b').state).toBe('started');
  });

  it('cancel stops the running agents and starts nothing more', async () => {
    const s = await running([task('a'), task('b', ['a']), task('c')]);
    await act(s.id, 'cancel');
    const after = await read(s.id);
    expect(after.status).toBe('cancelled');
    expect(states(after)).toEqual({ a: 'failed', b: 'waiting', c: 'failed' });
    expect(agents.cancelled).toEqual(expect.arrayContaining(codeRuns().map((c) => c.runId)));
    await act(s.id, 'resume', undefined, ala, 409);
    await act(s.id, 'cancel', undefined, ala, 409);
  });

  it('cancel during planning stops the planner, also when the server stopped in between', async () => {
    agents.behaviour[plannerId] = () => ({ hang: true });
    try {
      const res = await call('POST', '', ala, { projectId, title: 'Billing', goal: 'Ship billing', plannerAgentId: plannerId });
      const { id } = res.json().stream;
      await read(id);
      await t.db`UPDATE workflow_streams SET status = 'cancelled', plan_run_id = NULL WHERE id = ${id}`;
      await streams().sweep();
      await read(id);
      expect(agents.cancelled).toContain(agents.calls.at(-1)!.runId);
    } finally {
      agents.behaviour[plannerId] = () => ({ result: plannerAnswer });
    }
  });

  it('a changed plan needs a new approval, keeps started tasks as they are, and can be dropped', async () => {
    const s = await running([task('a'), task('b', ['a'])]);
    const plain = (x: WorkStreamTaskView) => ({
      key: x.key,
      title: x.title,
      description: x.description,
      acceptanceCriteria: x.acceptanceCriteria,
      dependsOn: x.dependsOn,
      agentId: x.agentId,
      repoId: x.repoId,
    });
    const [a, b] = s.tasks.map(plain);
    expect(await act(s.id, 'plan', { baseHash: s.plan!.hash, tasks: [{ ...a, title: 'Other work' }, b] }, ala, 400)).toContain('locked_task');
    expect(await act(s.id, 'plan', { baseHash: s.plan!.hash, tasks: [{ ...b, dependsOn: [] }] }, ala, 400)).toContain('locked_task');
    await act(s.id, 'plan', { baseHash: s.plan!.hash, tasks: [a, { ...b, title: 'Build b2', dependsOn: [] }] });
    expect(await read(s.id)).toMatchObject({ status: 'proposed', approvedVersion: 1, plan: { version: 2, approved: false } });
    expect(codeRuns()).toHaveLength(1);
    await act(s.id, 'keep-plan');
    expect(await read(s.id)).toMatchObject({ status: 'running', plan: { version: 1, approved: true } });
    await act(s.id, 'plan', { baseHash: s.plan!.hash, tasks: [a, { ...b, title: 'Build b2', dependsOn: [] }] });
    const changed = await read(s.id);
    expect(changed.plan!.version).toBe(3);
    await act(s.id, 'approve', approval(changed));
    expect(states(await read(s.id))).toEqual({ a: 'started', b: 'started' });
    expect(runOf('b2')).toBeDefined();
  });

  it('a new proposal cannot touch started tasks: they are carried over', async () => {
    const s = await running([task('a'), task('b', ['a'])]);
    plannerAnswer = answer(task('a', [], { title: 'Hijacked' }), task('c', ['a']));
    await act(s.id, 'replan', { instruction: 'Replace b' });
    const next = await read(s.id);
    expect(next.tasks.map((x) => [x.key, x.title])).toEqual([
      ['a', 'Build a'],
      ['c', 'Build c'],
    ]);
  });
});

describe('who sees what', () => {
  it('shows the plan only to the person who pays; others in the organization see the status and the counts', async () => {
    const s = await running([task('api', [], { title: 'Secret plan' }), task('ui', ['api'])]);
    for (const person of [bob, boss]) {
      const res = await call('GET', `/${s.id}`, person);
      expect(workStreamResponseSchema.parse(res.json()).stream).toMatchObject({ restricted: true, title: 'Billing', counts: { working: 1, not_started: 1 }, canStop: person === boss });
      expect(res.body).not.toMatch(/Secret plan|Ship billing/);
    }
    const listed = await call('GET', `?projectId=${projectId}`, bob);
    expect(workStreamListSchema.parse(listed.json()).streams).toMatchObject([{ id: s.id, payer: { name: 'ala' } }]);
    expect(listed.body).not.toMatch(/Secret plan|Ship billing/);
    expect((await call('GET', `?projectId=${crypto.randomUUID()}`, bob)).json().streams).toEqual([]);
  });

  it('is unknown outside the organization', async () => {
    const s = await propose(task('api'));
    const [other] = await t.db<[{ id: Id }]>`INSERT INTO orgs (name, slug) VALUES ('Other', 'other') RETURNING id`;
    await t.db`UPDATE workflow_streams SET org_id = ${other.id} WHERE id = ${s.id}`;
    const res = await call('GET', `/${s.id}`, ala);
    expect(res.statusCode, res.body).toBe(404);
  });

  it('asks only the payer on the dashboard, with a link to the page where it is decided', async () => {
    const s = await propose(task('api'));
    const decisions = (person: Person, role: 'member' | 'owner'): Promise<DashboardDecision[]> =>
      workflowsDashboard(internals().ctx).decisions!({ orgId, userId: person.id, role, locale: 'en', projectId: null });
    expect(await decisions(ala, 'member')).toMatchObject([{ kind: 'work_stream', title: 'Plan to approve: Billing', link: `/workflows/streams/${s.id}` }]);
    expect(await decisions(boss, 'owner')).toEqual([]);
  });

  it('keeps the two workflows behind streams out of the lists, and nobody starts or edits them by hand', async () => {
    const s = await running([task('api')]);
    const [{ workflowId }] = await t.db<[{ workflowId: Id }]>`SELECT workflow_id FROM workflow_runs WHERE id = ${of(s, 'api').runId}`;
    const get = (method: 'GET' | 'POST', url: string) => t.app.inject({ method, url, headers: t.bearer(boss.token), ...(method === 'POST' ? { payload: {} } : {}) });
    expect((await get('GET', '/api/workflows')).json().workflows).toEqual([]);
    expect((await get('GET', `/api/workflows/${workflowId}`)).statusCode).toBe(404);
    expect((await get('POST', `/api/workflows/${workflowId}/runs`)).statusCode).toBe(404);
    await expect(t.services.workflows.startRun({ workflowId, orgId, startedBy: { kind: 'user', id: boss.id } })).rejects.toMatchObject({ status: 404 });
  });
});

describe('a restart', () => {
  it('starts a claimed task once, whether the server stopped before or after the run was created', async () => {
    const s = await running([task('a'), task('b')]);
    const { engine, ctx, pullRequests } = internals();
    const runs = Object.fromEntries(s.tasks.map((x) => [x.key, x.runId]));
    await t.db`UPDATE workflow_stream_tasks SET run_id = NULL WHERE stream_id = ${s.id}`;
    await t.db`DELETE FROM workflow_runs WHERE id = ${runs['b']!}`;
    const restarted = new WorkStreams(ctx, engine, pullRequests);
    await restarted.sweep();
    await restarted.idle();
    await waitUntil(async () => (await read(s.id)).tasks.every((x) => x.runId));
    const after = await read(s.id);
    expect(of(after, 'a').runId).toBe(runs['a']);
    expect(after.tasks.map((x) => x.attempt)).toEqual([1, 1]);
    expect(after.spend.starts).toBe(2);
    const [{ count }] = await t.db<[{ count: number }]>`SELECT count(*)::int AS count FROM workflow_runs WHERE idempotency_key LIKE ${`stream:${s.id}:task:%`}`;
    expect(count).toBe(2);
    expect([...tasks.tasks.values()].filter((x) => after.tasks.some((y) => y.taskId === x.id))).toHaveLength(2);
  });

  it('two servers do not start the same task twice', async () => {
    const s = await propose(task('a'), task('b'));
    const { engine, ctx, pullRequests } = internals();
    await streams().close();
    const res = await call('POST', `/${s.id}/approve`, ala, approval(s));
    expect(res.statusCode, res.body).toBe(200);
    const [one, two] = [new WorkStreams(ctx, engine, pullRequests), new WorkStreams(ctx, engine, pullRequests)];
    await Promise.all([one.sweep(), two.sweep()]);
    await Promise.all([one.idle(), two.idle()]);
    await engine.idle();
    const rows = await t.db<{ attempt: number }[]>`SELECT attempt FROM workflow_stream_tasks WHERE stream_id = ${s.id}`;
    expect(rows.map((r) => r.attempt)).toEqual([1, 1]);
    expect(codeRuns()).toHaveLength(2);
    workflowsInternals.set(t.services, { ...internals(), streams: one });
  });
});
