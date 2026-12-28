import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  deployCheckSettingsViewSchema,
  deployChecksResponseSchema,
  deployFixTaskResponseSchema,
  type AppsService,
  type DashboardData,
  type DeployCheck,
  type GithubService,
  type Id,
  type JsonObject,
  type TasksService,
} from '@hive/contracts';
import { createTestApp, type TestApp } from '../../../../test/helpers.ts';
import { workflowsInternals } from '../index.ts';
import { FakeTasks } from '../test-fakes.ts';
import { DeployWatcher } from './watch.ts';

const REPO = 'acme/app';
const COMMIT = 'c0ffee1'.padEnd(40, '0');
const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const ISSUE_TITLE = 'TypeError for jan@example.com';

interface Person {
  token: string;
  id: Id;
}

let t: TestApp;
let tasks: FakeTasks;
let boss: Person;
let ada: Person;
let max: Person;
let orgId: Id;
let projectId: Id;
let nextNumber = 1;

const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
const sentry = {
  connected: true,
  calls: [] as string[],
  releases: [] as object[],
  deploys: [] as object[],
  before: [1000, 10] as [number, number],
  after: [1000, 10] as [number, number],
  issues: [] as object[],
  status: 200,
  slow: null as Promise<void> | null,
};

async function answer(url: URL): Promise<Response> {
  sentry.calls.push(url.pathname);
  await sentry.slow;
  if (sentry.status !== 200) return new Response('{"detail":"no"}', { status: sentry.status, headers: { 'retry-after': '1800' } });
  if (url.pathname.endsWith('/sessions/')) {
    const [sessions, errored] = url.searchParams.has('query') ? sentry.after : sentry.before;
    const group = (status: string, n: number) => ({ by: { 'session.status': status }, totals: { 'sum(session)': n } });
    return Response.json({ groups: [group('healthy', sessions - errored), group('errored', errored)] });
  }
  if (url.pathname.endsWith('/issues/')) return Response.json(sentry.issues);
  if (url.pathname.endsWith('/deploys/')) return Response.json(sentry.deploys);
  return Response.json(sentry.releases);
}

const call = (method: 'GET' | 'POST' | 'PUT', url: string, as: Person | string, payload?: object) =>
  t.app.inject({ method, url, headers: { ...t.bearer(typeof as === 'string' ? as : as.token), 'x-hive-org': orgId }, ...(payload ? { payload } : {}) });
const newWatcher = () => new DeployWatcher(workflowsInternals.get(t.services)!.ctx);
const sweep = () => newWatcher().sweep();
const switchOn = (over: object = {}, as: Person | string = boss) => call('PUT', `/api/workflows/deploy-checks/projects/${projectId}`, as, { on: true, environment: 'production', hours: 1, ...over });

async function mergedRun(input: { startedBy: Person; mergedBy?: Person; mergedAgo?: number; taskId?: Id }): Promise<{ runId: Id; pullRequestId: Id; number: number }> {
  const number = nextNumber++;
  const [workflow] = await t.db<
    { id: Id }[]
  >`INSERT INTO workflows (org_id, slug, name, source, graph) VALUES (${orgId}, ${`wf-${number}`}, 'Delivery', 'custom', '{"nodes":[],"edges":[]}') RETURNING id`;
  const [run] = await t.db<{ id: Id }[]>`
    INSERT INTO workflow_runs (org_id, workflow_id, workflow_version, project_id, task_id, status, started_by_kind, started_by_id, acting_user_id)
    VALUES (${orgId}, ${workflow!.id}, 1, ${projectId}, ${input.taskId ?? null}, 'succeeded', 'user', ${input.startedBy.id}, ${input.startedBy.id}) RETURNING id`;
  const at = ago(input.mergedAgo ?? 0);
  const [pr] = await t.db<{ id: Id }[]>`
    INSERT INTO workflow_pull_requests (org_id, repo, number, state, ended_at, next_check_at) VALUES (${orgId}, ${REPO}, ${number}, 'merged', ${at}, NULL) RETURNING id`;
  await t.db`INSERT INTO workflow_pull_request_runs (pull_request_id, run_id, link) VALUES (${pr!.id}, ${run!.id}, 'created')`;
  if (input.mergedBy) {
    await t.db`INSERT INTO workflow_merges (org_id, run_id, pull_request_id, requested_by, requested_name, head_sha, method, state, merge_commit, finished_at)
               VALUES (${orgId}, ${run!.id}, ${pr!.id}, ${input.mergedBy.id}, 'x', ${COMMIT}, 'squash', 'merged', ${COMMIT}, now())`;
  }
  return { runId: run!.id, pullRequestId: pr!.id, number };
}

function deployed(finishedAgo: number): void {
  const deploy = { environment: 'production', dateFinished: ago(finishedAgo) };
  sentry.releases = [{ version: `app@${COMMIT}`, dateCreated: ago(finishedAgo), commitCount: 2, deployCount: 1, lastDeploy: deploy }];
  sentry.deploys = [deploy];
}

const checksOf = async (runId: Id, as: Person = ada): Promise<DeployCheck[]> => {
  const res = await call('GET', `/api/workflows/runs/${runId}/deploy-checks`, as);
  expect(res.statusCode, res.body).toBe(200);
  return deployChecksResponseSchema.parse(res.json()).checks;
};
const only = async (runId: Id) => (await checksOf(runId))[0]!;
const due = () => t.db`UPDATE workflow_deploy_checks SET next_check_at = now() WHERE next_check_at IS NOT NULL`;
const needsYou = async (as: Person) => ((await call('GET', '/api/dashboard', as)).json() as DashboardData).decisions.filter((d) => d.kind === 'deploy_regression');

async function oldMerge(startedBy: Person, mergedBy?: Person, taskId?: Id) {
  await switchOn();
  await t.db`UPDATE workflow_deploy_settings SET enabled_at = now() - interval '10 days'`;
  return mergedRun({ startedBy, mergedAgo: 6 * HOUR, ...(mergedBy ? { mergedBy } : {}), ...(taskId ? { taskId } : {}) });
}

async function regression(startedBy: Person = ada, mergedBy?: Person) {
  const merged = await oldMerge(startedBy, mergedBy);
  deployed(5 * HOUR);
  sentry.after = [1000, 90];
  sentry.issues = [{ id: '7', shortId: 'APP-7', title: ISSUE_TITLE, count: '90' }];
  await sweep();
  return { ...merged, check: await only(merged.runId) };
}

beforeAll(async () => {
  vi.stubGlobal('fetch', (async (input: string | URL) => answer(new URL(String(input)))) as typeof fetch);
  t = await createTestApp({ modules: ['workflows', 'dashboard', 'integrations-sentry'], env: { HIVE_WORKFLOW_PULL_REQUEST_CHECK_MS: '0', HIVE_WORKFLOW_DEPLOY_CHECK_MS: '0' } });
  const settings: JsonObject = { authToken: 'sntrys_secret', org: 'acme' };
  const apps: Pick<AppsService, 'appSettings' | 'registerAppMapping'> = { appSettings: async () => (sentry.connected ? { enabled: true, settings } : null), registerAppMapping: () => () => {} };
  t.services.provide('apps', apps as AppsService);
  const github: Pick<GithubService, 'pullRequest'> = { pullRequest: async () => ({ state: 'merged', url: '', fromFork: false, mergedAt: null, closedAt: null, mergeCommit: COMMIT }) };
  t.services.provide('github', github as GithubService);
  tasks = new FakeTasks(t.bus);
  t.services.provide('tasks', tasks as Partial<TasksService> as TasksService);
  const person = async (name: string): Promise<Person> => {
    const s = await t.login(`${name}@deploy.test`, name);
    return { token: s.token, id: s.user.id };
  };
  boss = await person('boss');
  ada = await person('ada');
  max = await person('max');
  orgId = (await t.identity.listOrgs(boss.id))[0]!.id;
  projectId = (await call('POST', '/api/projects', boss, { name: 'App' })).json().project.id;
  await t.db`INSERT INTO project_repos (org_id, project_id, slug, name, role, source_kind, source, github_repo, sentry_project)
             VALUES (${orgId}, ${projectId}, 'app', 'App', 'other', 'github', ${REPO}, ${REPO}, 'web')`;
});

afterAll(async () => {
  await t.close();
  vi.unstubAllGlobals();
});

beforeEach(async () => {
  await t.db`DELETE FROM workflow_pull_requests`;
  await t.db`DELETE FROM workflow_deploy_settings`;
  await t.db`UPDATE project_repos SET sentry_project = 'web'`;
  tasks.tasks.clear();
  tasks.dedupe.clear();
  Object.assign(sentry, { connected: true, calls: [], releases: [], deploys: [], before: [1000, 10], after: [1000, 10], issues: [], status: 200, slow: null });
});

describe('the switch of a project', () => {
  it('is off until an admin turns it on, and says where the numbers would come from', async () => {
    const url = `/api/workflows/deploy-checks/projects/${projectId}`;
    expect(deployCheckSettingsViewSchema.parse((await call('GET', url, max)).json())).toEqual({
      settings: { on: false, environment: 'production', hours: 4 },
      sentryConnected: true,
      sentryProjects: ['web'],
      canChange: false,
    });
    expect((await switchOn({}, max)).statusCode).toBe(403);
    expect((await switchOn({ environment: 'a/b' })).statusCode).toBe(400);
    expect((await switchOn({ hours: 2 })).statusCode).toBe(400);
    expect(deployCheckSettingsViewSchema.parse((await switchOn({ environment: 'live' })).json()).settings).toEqual({ on: true, environment: 'live', hours: 1 });
  });

  it('asks Sentry nothing while it is off, and nothing about earlier merges', async () => {
    const before = await mergedRun({ startedBy: ada, mergedAgo: MINUTE });
    await sweep();
    await switchOn();
    await sweep();
    expect(sentry.calls).toEqual([]);
    expect(await only(before.runId)).toMatchObject({ id: null, state: 'unchecked', reason: 'off' });
  });

  it('stops a watch when it is turned off', async () => {
    await switchOn();
    const { runId } = await mergedRun({ startedBy: ada });
    await sweep();
    expect((await only(runId)).state).toBe('waiting');
    await switchOn({ on: false });
    await due();
    const calls = sentry.calls.length;
    await sweep();
    expect(await only(runId)).toMatchObject({ state: 'unchecked', reason: 'off' });
    expect(sentry.calls).toHaveLength(calls);
  });
});

describe('without a real signal the answer is "not checked"', () => {
  it.each([
    ['sentry_not_connected', () => void (sentry.connected = false)],
    ['no_sentry_project', () => t.db`UPDATE project_repos SET sentry_project = NULL`],
  ])('%s: no call to Sentry', async (reason, arrange) => {
    const { runId } = await oldMerge(ada);
    await arrange();
    await sweep();
    expect(await only(runId)).toMatchObject({ state: 'unchecked', reason });
    expect(sentry.calls).toEqual([]);
  });

  it('a token without the scopes', async () => {
    const { runId } = await oldMerge(ada);
    sentry.status = 403;
    await sweep();
    expect(await only(runId)).toMatchObject({ state: 'unchecked', reason: 'no_permission' });
  });

  it('a merge without a release waits, then gives up after three days', async () => {
    const { runId, pullRequestId } = await oldMerge(ada);
    await sweep();
    expect(await only(runId)).toMatchObject({ state: 'waiting', reason: null, release: null });
    await t.db`UPDATE workflow_deploy_checks SET merged_at = now() - interval '73 hours', next_check_at = now() WHERE pull_request_id = ${pullRequestId}`;
    await sweep();
    expect(await only(runId)).toMatchObject({ state: 'unchecked', reason: 'no_release' });
  });
});

describe('after a deploy', () => {
  it('watches until the period ends, then says healthy with the numbers and links', async () => {
    const { runId, pullRequestId } = await oldMerge(ada);
    deployed(0);
    await sweep();
    expect(await only(runId)).toMatchObject({ state: 'watching', figures: { after: { sessions: 1000 } }, release: { version: `app@${COMMIT}`, commits: 2 } });
    await t.db`UPDATE workflow_deploy_checks SET deployed_at = now() - interval '4 hours', next_check_at = now() WHERE pull_request_id = ${pullRequestId}`;
    await sweep();
    expect(await only(runId)).toMatchObject({
      state: 'healthy',
      reason: null,
      sentryProject: 'web',
      release: { url: expect.stringContaining('https://sentry.io/organizations/acme/releases/') },
      figures: { before: { sessions: 1000, errored: 10 }, after: { sessions: 1000, errored: 10 }, newIssues: { count: 0 } },
    });
    expect(await needsYou(ada)).toEqual([]);
  });

  it('says not certain when there is too little traffic', async () => {
    const { runId } = await oldMerge(ada);
    deployed(5 * HOUR);
    sentry.after = [40, 0];
    await sweep();
    expect(await only(runId)).toMatchObject({ state: 'uncertain', reason: 'little_traffic' });
  });

  it('retries errors with a pause and ends as not certain, never healthy', async () => {
    const { runId } = await oldMerge(ada);
    deployed(0);
    await sweep();
    sentry.status = 500;
    for (let i = 0; i < 6; i++) {
      const calls = sentry.calls.length;
      await due();
      await sweep();
      expect(sentry.calls.length - calls).toBe(1);
    }
    expect(await only(runId)).toMatchObject({ state: 'uncertain', reason: 'sentry_failed' });
  });

  it('waits as long as Sentry asks, for the whole organization', async () => {
    await oldMerge(ada);
    await mergedRun({ startedBy: ada, mergedAgo: 5 * HOUR });
    sentry.status = 429;
    await sweep();
    expect(sentry.calls).toHaveLength(1);
    const rows = await t.db<{ minutes: number }[]>`SELECT extract(epoch FROM next_check_at - now())::float / 60 AS minutes FROM workflow_deploy_checks`;
    expect(rows).toHaveLength(2);
    for (const { minutes } of rows) expect(minutes).toBeGreaterThan(28);
  });

  it('two servers check once, and a check lost in a restart is taken again', async () => {
    const { runId } = await oldMerge(ada);
    deployed(5 * HOUR);
    let release = () => {};
    sentry.slow = new Promise<void>((resolve) => (release = resolve));
    const first = sweep();
    await vi.waitFor(() => expect(sentry.calls).toHaveLength(1));
    await sweep();
    expect(sentry.calls).toHaveLength(1);
    release();
    await first;
    expect((await only(runId)).state).toBe('healthy');

    const second = await mergedRun({ startedBy: ada, mergedAgo: 6 * HOUR });
    await t.db`INSERT INTO workflow_deploy_checks (org_id, project_id, pull_request_id, environment, watch_hours, merged_at, next_check_at)
               VALUES (${orgId}, ${projectId}, ${second.pullRequestId}, 'production', 1, now() - interval '6 hours', now() - interval '1 second')`;
    await sweep();
    expect((await only(second.runId)).state).toBe('healthy');
  });
});

describe('a regression', () => {
  it('waits for the person who merged, without the text of the error', async () => {
    const { runId, number, check } = await regression(ada, boss);
    expect(check).toMatchObject({ state: 'regression', reason: 'errors_rose', figures: { newIssues: { top: [{ title: ISSUE_TITLE }] } } });
    const [decision, ...rest] = await needsYou(boss);
    expect(rest).toEqual([]);
    expect(decision).toMatchObject({
      title: `Errors went up after the deploy of ${REPO}#${number}`,
      detail: 'Sessions with an error: 1% before, 9% after. New errors in the release: 1.',
      link: `/workflows/runs/${runId}`,
    });
    expect(JSON.stringify(decision)).not.toContain('jan@example.com');
    expect(await needsYou(ada)).toEqual([]);
    expect(await needsYou(max)).toEqual([]);
  });

  it('waits for the person of the run when it was merged on GitHub or the one who merged left', async () => {
    const { pullRequestId, runId } = await regression(ada);
    expect(await needsYou(ada)).toHaveLength(1);
    expect(await needsYou(boss)).toEqual([]);
    const gone = await t.login('gone@deploy.test', 'gone');
    await t.db`INSERT INTO workflow_merges (org_id, run_id, pull_request_id, requested_by, requested_name, head_sha, method, state, finished_at)
               VALUES (${orgId}, ${runId}, ${pullRequestId}, ${gone.user.id}, 'gone', ${COMMIT}, 'squash', 'merged', now())`;
    expect(await needsYou(ada)).toEqual([]);
    await t.db`DELETE FROM org_members WHERE user_id = ${gone.user.id}`;
    expect(await needsYou(ada)).toHaveLength(1);
  });

  it('is shown only to people who may read the run', async () => {
    const { runId, check } = await regression(ada);
    const res = await call('GET', `/api/workflows/runs/${runId}/deploy-checks`, max);
    expect(res.statusCode).toBe(403);
    expect((await call('POST', `/api/workflows/deploy-checks/${check.id}/fix-task`, max)).statusCode).toBe(404);
    expect((await call('POST', `/api/workflows/deploy-checks/${check.id}/dismiss`, max)).statusCode).toBe(404);
    expect(tasks.tasks.size).toBe(0);
  });

  it('is on the task for its people only', async () => {
    const taskId = crypto.randomUUID();
    await oldMerge(ada, undefined, taskId);
    const on = async (as: Person) => deployChecksResponseSchema.parse((await call('GET', `/api/workflows/tasks/${taskId}/deploy-checks`, as)).json()).checks;
    expect(await on(ada)).toHaveLength(1);
    expect(await on(max)).toEqual([]);
  });

  it('becomes one unassigned task with the pull request, whoever clicks how often', async () => {
    const { runId, number, check } = await regression(ada);
    const url = `/api/workflows/deploy-checks/${check.id}/fix-task`;
    const answers = await Promise.all([call('POST', url, ada), call('POST', url, ada)]);
    const ids = answers.map((res) => deployFixTaskResponseSchema.parse(res.json()).taskId);
    expect(new Set(ids).size).toBe(1);
    expect(tasks.tasks.size).toBe(1);
    const task = tasks.tasks.get(ids[0]!)!;
    expect(task).toMatchObject({ projectId, assignee: null, createdBy: { kind: 'user', id: ada.id } });
    expect(task.links[0]).toEqual({ kind: 'url', url: `https://github.com/${REPO}/pull/${number}`, title: `${REPO}#${number}` });
    expect(JSON.stringify(task)).not.toContain('jan@example.com');
    expect((await only(runId)).handled).toMatchObject({ byName: 'ada', taskId: task.id });
    expect(await needsYou(ada)).toEqual([]);
    expect(await t.db`SELECT count(*)::int AS n FROM workflow_runs WHERE task_id = ${task.id}`).toEqual([{ n: 0 }]);
  });

  it('can be closed without a task, once', async () => {
    const { runId, check } = await regression(ada);
    const url = `/api/workflows/deploy-checks/${check.id}/dismiss`;
    expect((await call('POST', url, ada)).statusCode).toBe(204);
    expect((await call('POST', url, ada)).statusCode).toBe(409);
    expect((await only(runId)).handled).toMatchObject({ byName: 'ada', taskId: null });
    expect(await needsYou(ada)).toEqual([]);
  });
});
