import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  makeProvenance,
  resolveRunPayer,
  reviewDiffResponseSchema,
  reviewBriefResponseSchema,
  reviewQueueResponseSchema,
  reviewResponseSchema,
  reviewsByRunsResponseSchema,
  type AgentRunWorkSummary,
  type AuthTokenResponse,
  type ResultDiff,
  type DashboardData,
  type ResultReview,
  type ReviewBrief,
  type ReviewQueueItem,
  type Task,
  type TasksService,
  runMessage,
} from '@hive/contracts';
import { createTestApp, type TestApp } from '../../../../test/helpers.ts';
import { installFakeDevices } from '../../../../test/fake-device.ts';
import { fakeState, writeFakePlugins } from '../../../../test/fake-provider.ts';
import { deviceCwd, deviceMirror, devicesWithRepository } from './device-git.ts';
import { parseHunks, ReviewGit } from '../review-git.ts';
import { isReviewStarter, pullRequestUrl, revisionContext, revisionPrompt } from '../reviews.ts';
import type { AgentDetails, AgentRunDetails } from '../types.ts';

let t: TestApp;
let owner: AuthTokenResponse;
let member: AuthTokenResponse;
let pluginsDir: string;
let root: string;
let repo: string;
let projectId: string;
let orgId: string;
const tasks = new Map<string, Task>();

const git = (args: string[], cwd: string) =>
  execFileSync('git', args, {
    cwd,
    encoding: 'utf8',
    env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' },
  }).trim();

const fakeTasks = {
  getTask: async (id: string) => tasks.get(id) ?? null,
  createTask: async () => {
    throw new Error('n/a');
  },
  updateTask: async () => {
    throw new Error('n/a');
  },
} as unknown as TasksService;

async function api<T = unknown>(method: string, url: string, token: string, payload?: unknown): Promise<{ status: number; body: T }> {
  const res = await t.app.inject({ method: method as 'GET', url, headers: t.bearer(token), ...(payload !== undefined ? { payload: payload as object } : {}) });
  return { status: res.statusCode, body: (res.body ? res.json() : undefined) as T };
}

const write = (path: string, content: string) => `write:${path} ${JSON.stringify(content)}`;

async function finish(runId: string): Promise<void> {
  await (t.services.agents as unknown as { getHandle(id: string): { done: Promise<unknown> } | null }).getHandle(runId)?.done;
  await t.bus.idle();
}

function newTask(n: number): Task {
  const task = { id: crypto.randomUUID(), number: n, title: `Task ${n}`, description: '', status: 'todo', orgId, projectId } as unknown as Task;
  tasks.set(task.id, task);
  return task;
}

const chatChannels = new Map<string, { kind: string; members: string[] }>();
let chatProvided = false;
function fakeChannel(kind: string, members: string[]): string {
  if (!chatProvided) {
    t.services.provide('chat', {
      getChannel: async (c: string) => (chatChannels.has(c) ? { id: c, kind: chatChannels.get(c)!.kind } : null),
      getChannelUserIds: async (c: string) => chatChannels.get(c)?.members ?? [],
      canRead: async (userId: string, c: string) => chatChannels.get(c)?.members.includes(userId) ?? false,
    } as never);
    chatProvided = true;
  }
  const id = crypto.randomUUID();
  chatChannels.set(id, { kind, members });
  return id;
}
const groupDmOfOwnerAndReviewer = () => fakeChannel('group_dm', [owner.user.id, member.user.id]);

async function runOnTask(agent: AgentDetails, task: Task, prompt: string, by: AuthTokenResponse = owner, channelId?: string, workflowRunId?: string): Promise<string> {
  const handle = await t.services.agents.runAgent(agent.id, {
    prompt,
    actingUserId: by.user.id,
    context: { taskId: task.id, projectId, ...(channelId ? { channelId } : {}), ...(workflowRunId ? { workflowRunId } : {}) },
  });
  await finish(handle.runId);
  return handle.runId;
}

const checkoutOf = async (runId: string): Promise<string> => deviceCwd((await t.db<{ cwd: string }[]>`SELECT cwd FROM agent_runs WHERE id = ${runId}`)[0]!.cwd);

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'hive-review-'));
  repo = join(root, 'repo');
  await mkdir(join(repo, 'src'), { recursive: true });
  git(['init', '-q', '-b', 'main'], repo);
  await writeFile(join(repo, 'src', 'pay.ts'), 'export const a = 1;\nexport const b = 2;\n');
  await writeFile(join(repo, 'README.md'), 'hello\n');
  git(['add', '.'], repo);
  git(['commit', '-q', '-m', 'init'], repo);
  pluginsDir = await writeFakePlugins();
  t = await createTestApp({ modules: ['agents', 'dashboard'], env: { HIVE_PLUGINS_DIR: pluginsDir } });
  installFakeDevices(t, devicesWithRepository({ root, repo, branchOf: (taskId) => `hive/task-${tasks.get(taskId)!.number}` }));
  t.services.provide('tasks', fakeTasks);
  t.services.provide('chatTasks', fakeTasks);
  t.services.provide('agentTasks', fakeTasks);
  owner = await t.login('owner@example.com', 'Ola Owner');
  member = await t.login('jan@example.com', 'Jan Reviewer');
  const project = await api<{ project: { id: string; orgId: string } }>('POST', '/api/projects', owner.token, { name: 'Shop', settings: { repoPath: repo, defaultBranch: 'main' } });
  projectId = project.body.project.id;
  orgId = project.body.project.orgId;
});

afterAll(async () => {
  await t?.close();
  await rm(pluginsDir, { recursive: true, force: true });
  await rm(root, { recursive: true, force: true });
});

beforeEach(() => {
  const s = fakeState();
  s.connected = true;
  s.sessions.length = 0;
  s.prompts.length = 0;
});

async function createAgent(): Promise<AgentDetails> {
  const res = await api<{ agent: AgentDetails }>('POST', '/api/agents', owner.token, { name: `Implementer ${crypto.randomUUID().slice(0, 4)}`, permissions: 'full' });
  expect(res.status).toBe(201);
  return res.body.agent;
}

describe('the latest result version of a workflow run', () => {
  it('follows the workspace, so a later run outside the workflow makes a newer version', async () => {
    const agent = await createAgent();
    const task = newTask(31);
    const workflowRunId = crypto.randomUUID();
    const latest = (ids: string[], org = orgId) => t.services.agents.latestResultVersion({ orgId: org, workflowRunIds: ids });
    expect(await latest([workflowRunId])).toBeNull();

    const first = await runOnTask(agent, task, write('src/pay.ts', 'export const a = 2;\n'), owner, undefined, workflowRunId);
    expect(await latest([workflowRunId])).toMatchObject({ version: 1, runId: first, treeSha: expect.stringMatching(/^[0-9a-f]{40}$/) });

    const second = await runOnTask(agent, task, write('src/pay.ts', 'export const a = 3;\n'));
    expect(await latest([workflowRunId])).toMatchObject({ version: 2, runId: second });

    expect(await latest([crypto.randomUUID()])).toBeNull();
    expect(await latest([workflowRunId], crypto.randomUUID())).toBeNull();
    expect(await latest([])).toBeNull();
  });
});

describe('the Review section (PLQ-977)', () => {
  const queueOf = async (who: AuthTokenResponse) => {
    const res = await api<{ items: ReviewQueueItem[] }>('GET', '/api/agents/reviews/queue', who.token);
    expect(reviewQueueResponseSchema.safeParse(res.body).success).toBe(true);
    return res.body.items;
  };
  const briefOf = async (id: string, version: number, who = owner) => {
    const res = await api<{ brief: ReviewBrief }>('GET', `/api/agents/reviews/${id}/brief?version=${version}`, who.token);
    if (res.status === 200) expect(reviewBriefResponseSchema.safeParse(res.body).success).toBe(true);
    return res;
  };
  const reviewOf = async (runId: string) => (await api<{ review: ResultReview }>('GET', `/api/agents/runs/${runId}/review`, owner.token)).body.review;
  const mark = (id: string, keyChangeId: string, checked: boolean, token = owner.token) => api('PUT', `/api/agents/reviews/${id}/marks`, token, { keyChangeId, checked });

  it('names the key changes, remembers what I checked and shows only what is new after a revision', async () => {
    const agent = await createAgent();
    const refund = write('src/refund.ts', 'export const refund = (order: string) => order;\n');
    const run = await runOnTask(
      agent,
      newTask(91),
      [refund, write('src/login.ts', 'export const login = (password: string) => password;\n'), write('src/plain.ts', 'export const x = 1;\n')].join('\n'),
    );
    const review = await reviewOf(run);

    const first = (await briefOf(review.id, 1)).body.brief;
    expect(first.keyChanges.map((k) => [k.file.path, k.reasons, k.isNew, k.checked])).toEqual([
      ['src/refund.ts', ['money'], true, false],
      ['src/login.ts', ['sign_in'], true, false],
    ]);
    expect(first).toMatchObject({ since: null, changedSince: [], routine: [{ group: 'code', paths: ['src/plain.ts'] }] });

    for (const k of first.keyChanges) expect((await mark(review.id, k.id, true)).status).toBe(200);
    expect((await briefOf(review.id, 1)).body.brief.keyChanges.every((k) => k.checked)).toBe(true);

    const revise = await api<{ runId: string }>('POST', `/api/agents/reviews/${review.id}/revise`, owner.token, {
      version: 1,
      feedback: write('src/login.ts', 'export const login = (password: string) => password.trim();\n'),
    });
    expect((await queueOf(owner)).find((i) => i.id === review.id)?.status).toBe('revising');
    await finish(revise.body.runId);

    const second = (await briefOf(review.id, 2)).body.brief;
    expect(second).toMatchObject({ since: 1, changedSince: ['src/login.ts'] });
    expect(second.keyChanges.map((k) => [k.file.path, k.isNew, k.checked])).toEqual([
      ['src/refund.ts', false, true],
      ['src/login.ts', true, false],
    ]);
    expect((await mark(review.id, second.keyChanges[0]!.id, false)).status).toBe(200);
    expect((await briefOf(review.id, 2)).body.brief.keyChanges[0]!.checked).toBe(false);
  });

  it('has only results I may accept, outside workflows, from the last two weeks', async () => {
    const agent = await createAgent();
    const mine = await reviewOf(await runOnTask(agent, newTask(92), write('src/m.ts', 'export {};\n')));
    const inWorkflow = await reviewOf(await runOnTask(agent, newTask(93), write('src/w.ts', 'export {};\n'), owner, undefined, crypto.randomUUID()));
    const old = await reviewOf(await runOnTask(agent, newTask(94), write('src/o.ts', 'export {};\n')));
    await t.db`UPDATE agent_result_reviews SET updated_at = now() - interval '20 days' WHERE id = ${old.id}`;

    const ids = (await queueOf(owner)).map((i) => i.id);
    expect(ids).toContain(mine.id);
    expect(ids).not.toContain(inWorkflow.id);
    expect(ids).not.toContain(old.id);
    expect(await queueOf(member)).toEqual([]);
    const waitingOnHome = async () => {
      const { decisions } = (await api<DashboardData>('GET', '/api/dashboard', owner.token)).body;
      return decisions.filter((d) => d.kind === 'result_review').map((d) => d.link);
    };
    const pending = (await queueOf(owner)).filter((i) => i.status === 'pending').map((i) => `/review/${i.id}`);
    expect((await waitingOnHome()).sort()).toEqual(pending.sort());
    expect(pending).toContain(`/review/${mine.id}`);

    expect((await api('POST', `/api/agents/reviews/${mine.id}/accept`, owner.token, { version: 1 })).status).toBe(200);
    expect((await queueOf(owner)).find((i) => i.id === mine.id)?.status).toBe('accepted');
    expect(await waitingOnHome()).not.toContain(`/review/${mine.id}`);
  });

  it('hides the brief of a private conversation, and only a person in the app can check a change (D11, D28)', async () => {
    const agent = await createAgent();
    const review = await reviewOf(await runOnTask(agent, newTask(95), write('src/refund2.ts', 'export const refund = 1;\n'), owner, fakeChannel('dm', [owner.user.id])));
    const [key] = (await briefOf(review.id, 1)).body.brief.keyChanges;
    expect((await briefOf(review.id, 1, member)).status).toBe(404);
    expect((await mark(review.id, key!.id, true, member.token)).status).toBe(404);
    const script = await t.auth.createApiToken(owner.user.id, 'script');
    expect((await mark(review.id, key!.id, true, script.token)).status).toBe(403);
  });
});

describe('result review: versions, accept gate, revise, commit', () => {
  it('records v1, gates the commit on acceptance, revises into v2 and commits the accepted version', async () => {
    const agent = await createAgent();
    const task = newTask(7);
    const dm = groupDmOfOwnerAndReviewer();

    const idle = await runOnTask(agent, task, 'hi', owner, dm);
    expect((await api<{ review: ResultReview | null }>('GET', `/api/agents/runs/${idle}/review`, owner.token)).body.review).toBeNull();

    const run1 = await runOnTask(agent, task, [write('src/pay.ts', 'export const a = 1;\nexport const b = 3;\n'), write('src/new.ts', 'export {};\n')].join('\n'), owner, dm);
    const first = await api<{ review: ResultReview }>('GET', `/api/agents/runs/${run1}/review`, owner.token);
    expect(first.status).toBe(200);
    const review = first.body.review;
    expect(review).toMatchObject({ status: 'pending', latestVersion: 1, acceptedVersion: null, branch: 'hive/task-7', taskId: task.id, canDecide: true });
    expect(review.versions[0]).toMatchObject({ version: 1, runId: run1, status: 'pending', feedback: null, additions: 2, deletions: 1 });
    expect(review.versions[0]!.files.map((f) => [f.path, f.change])).toEqual([
      ['src/new.ts', 'added'],
      ['src/pay.ts', 'modified'],
    ]);

    const cwd = await checkoutOf(run1);
    expect(git(['status', '--porcelain'], cwd)).toContain('src/new.ts');
    expect(git(['rev-parse', 'hive/task-7'], cwd)).toBe(git(['rev-parse', 'main'], repo));
    const mirror = deviceMirror(cwd);
    expect(git(['for-each-ref', '--format=%(refname)', `refs/hive/results/${review.id}`], mirror).split('\n')).toEqual([`refs/hive/results/${review.id}/base`, `refs/hive/results/${review.id}/v1`]);
    expect(git(['for-each-ref', '--format=%(refname)', 'refs/hive'], repo)).toBe('');

    const diff = await api<{ diff: ResultDiff }>('GET', `/api/agents/reviews/${review.id}/diff?version=1`, owner.token);
    expect(diff.status).toBe(200);
    const pay = diff.body.diff.files.find((f) => f.path === 'src/pay.ts')!;
    expect(pay.hunks[0]!.lines).toEqual([
      { kind: 'context', oldNo: 1, newNo: 1, text: 'export const a = 1;' },
      { kind: 'del', oldNo: 2, newNo: null, text: 'export const b = 2;' },
      { kind: 'add', oldNo: null, newNo: 2, text: 'export const b = 3;' },
    ]);

    const early = await api<{ code: string }>('POST', `/api/agents/reviews/${review.id}/merge`, owner.token, { version: 1 });
    expect(early.status).toBe(409);

    const revise = await api<{ review: ResultReview; runId: string }>('POST', `/api/agents/reviews/${review.id}/revise`, owner.token, {
      version: 1,
      feedback: `Restore b = 2 and add c.\n${write('src/pay.ts', 'export const a = 1;\nexport const b = 2;\nexport const c = 4;\n')}`,
    });
    expect(revise.status).toBe(201);
    expect(revise.body.review.status).toBe('revising');
    const revisionRun = await t.services.agents.getRun(revise.body.runId);
    expect(revisionRun).toMatchObject({ actingUserId: owner.user.id, context: { taskId: task.id, review: { reviewId: review.id, version: 1 }, resumeRunId: run1 } });
    expect((await api('POST', `/api/agents/reviews/${review.id}/accept`, owner.token, { version: 1 })).status).toBe(409);
    await finish(revise.body.runId);
    expect(fakeState().prompts.at(-1)).toContain('A revision of version v1');
    expect(fakeState().sessions.at(-1)!.resumeSessionId).toMatch(/^fake-session-/);

    const second = (await api<{ review: ResultReview }>('GET', `/api/agents/reviews/${review.id}`, owner.token)).body.review;
    expect(second).toMatchObject({ status: 'pending', latestVersion: 2, revisionRunId: null });
    expect(second.versions.map((v) => [v.version, v.status])).toEqual([
      [1, 'superseded'],
      [2, 'pending'],
    ]);
    expect(second.versions[1]).toMatchObject({ runId: revise.body.runId, feedbackBy: { id: owner.user.id, name: 'Ola Owner' } });
    expect(second.versions[1]!.feedback).toContain('Restore b = 2');

    const delta = await api<{ diff: ResultDiff }>('GET', `/api/agents/reviews/${review.id}/diff?version=2&against=1`, owner.token);
    expect(delta.body.diff).toMatchObject({ from: 1, to: 2 });
    expect(delta.body.diff.files.map((f) => f.path)).toEqual(['src/pay.ts']);

    const batch = await api<{ runs: { runId: string; reviewId: string }[]; reviews: ResultReview[] }>('GET', `/api/agents/reviews/by-runs?ids=${run1},${revise.body.runId},${idle}`, owner.token);
    expect(batch.body.runs.map((r) => r.runId).sort()).toEqual([run1, revise.body.runId].sort());
    expect(batch.body.reviews.map((r) => r.id)).toEqual([review.id]);

    expect((await api('POST', `/api/agents/reviews/${review.id}/accept`, owner.token, { version: 1 })).status).toBe(409);
    const apiToken = await t.auth.createApiToken(owner.user.id, 'script');
    expect((await api('POST', `/api/agents/reviews/${review.id}/accept`, apiToken.token, { version: 2 })).status).toBe(403);
    expect((await api<{ review: ResultReview }>('GET', `/api/agents/reviews/${review.id}`, apiToken.token)).body.review.canDecide).toBe(false);

    const accepted = await api<{ review: ResultReview }>('POST', `/api/agents/reviews/${review.id}/accept`, owner.token, { version: 2 });
    expect(accepted.status).toBe(200);
    expect(accepted.body.review).toMatchObject({ status: 'accepted', acceptedVersion: 2, acceptedBy: { id: owner.user.id, name: 'Ola Owner' } });
    expect(accepted.body.review.acceptedAt).toBeTruthy();
    expect(accepted.body.review.versions[1]).toMatchObject({ status: 'accepted', decidedBy: { id: owner.user.id } });
    expect(reviewResponseSchema.safeParse(accepted.body).success).toBe(true);
    expect(reviewDiffResponseSchema.safeParse(delta.body).success).toBe(true);
    expect(reviewsByRunsResponseSchema.safeParse(batch.body).success).toBe(true);

    await writeFile(join(cwd, 'README.md'), 'changed by hand\n');
    expect((await api('POST', `/api/agents/reviews/${review.id}/merge`, owner.token, { version: 2 })).status).toBe(409);
    await writeFile(join(cwd, 'README.md'), 'hello\n');

    git(['checkout', '-q', '-b', 'elsewhere'], cwd);
    const otherBranch = await api<{ error: { message: string } }>('POST', `/api/agents/reviews/${review.id}/merge`, owner.token, { version: 2 });
    expect(otherBranch.status).toBe(409);
    expect(otherBranch.body.error.message).toContain('left the branch hive/task-7');
    git(['checkout', '-q', 'hive/task-7'], cwd);
    git(['branch', '-q', '-D', 'elsewhere'], cwd);

    const merged = await api<{ review: ResultReview }>('POST', `/api/agents/reviews/${review.id}/merge`, owner.token, { version: 2 });
    expect(merged.status).toBe(200);
    expect(merged.body.review).toMatchObject({ status: 'merged', canDecide: false, merge: { branch: 'hive/task-7', pushed: false, pullRequestUrl: null, by: { id: owner.user.id } } });
    expect(git(['rev-parse', 'hive/task-7'], cwd)).toBe(merged.body.review.merge!.commitSha);
    expect(git(['log', '-1', '--format=%s', 'hive/task-7'], cwd)).toContain('result v2 (accepted by Ola Owner)');
    expect(git(['status', '--porcelain'], cwd)).toBe('');
    expect(await readFile(join(cwd, 'src', 'pay.ts'), 'utf8')).toContain('export const c = 4;');

    const run3 = await runOnTask(agent, task, write('src/new.ts', 'export const x = 1;\n'));
    const next = (await api<{ review: ResultReview }>('GET', `/api/agents/runs/${run3}/review`, owner.token)).body.review;
    expect(next.id).not.toBe(review.id);
    expect(next.versions.map((v) => v.files.map((f) => f.path))).toEqual([['src/new.ts']]);
  });

  it('runs only one of two concurrent merges of the same review', async () => {
    const agent = await createAgent();
    const run = await runOnTask(agent, newTask(83), write('src/twice.ts', 'export const twice = 1;\n'));
    const review = (await api<{ review: ResultReview }>('GET', `/api/agents/runs/${run}/review`, owner.token)).body.review;
    expect((await api('POST', `/api/agents/reviews/${review.id}/accept`, owner.token, { version: 1 })).status).toBe(200);
    const results = await Promise.all([1, 2].map(() => api<{ review: ResultReview }>('POST', `/api/agents/reviews/${review.id}/merge`, owner.token, { version: 1 })));
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    const merged = results.find((r) => r.status === 200)!.body.review.merge!.commitSha!;
    expect(git(['rev-parse', 'hive/task-83'], await checkoutOf(run))).toBe(merged);
    expect(git(['rev-parse', 'hive/task-83^'], await checkoutOf(run))).toBe(git(['rev-parse', 'main'], repo));
    const [audit] = await t.db<{ n: number }[]>`SELECT count(*)::int AS n FROM audit_log WHERE action = 'agent.result.merged' AND target = ${review.id}`;
    expect(audit?.n).toBe(1);
  });

  it('refuses a revise while a merge holds the review and never reports a merge it did not record', async () => {
    const agent = await createAgent();
    const run = await runOnTask(agent, newTask(84), write('src/race.ts', 'export const race = 1;\n'));
    const review = (await api<{ review: ResultReview }>('GET', `/api/agents/runs/${run}/review`, owner.token)).body.review;
    expect((await api('POST', `/api/agents/reviews/${review.id}/accept`, owner.token, { version: 1 })).status).toBe(200);
    await t.db`UPDATE agent_result_reviews SET status = 'merging' WHERE id = ${review.id}`;
    expect((await api<{ review: ResultReview }>('GET', `/api/agents/reviews/${review.id}`, owner.token)).body.review.status).toBe('accepted');
    expect((await api('POST', `/api/agents/reviews/${review.id}/revise`, owner.token, { version: 1, feedback: 'Rename it' })).status).toBe(409);
    const busy = await api<{ error: { message: string } }>('POST', `/api/agents/reviews/${review.id}/merge`, owner.token, { version: 1 });
    expect(busy.status).toBe(409);
    expect(busy.body.error.message).toBe('A merge of this result is in progress');
    await t.db`UPDATE agent_result_reviews SET status = 'accepted' WHERE id = ${review.id}`;

    const [merge, revise] = await Promise.all([
      api<{ review: ResultReview }>('POST', `/api/agents/reviews/${review.id}/merge`, owner.token, { version: 1 }),
      api<{ runId?: string }>('POST', `/api/agents/reviews/${review.id}/revise`, owner.token, { version: 1, feedback: 'Rename it' }),
    ]);
    const [row] = await t.db<{ status: string; mergeSha: string | null }[]>`SELECT status, merge_sha FROM agent_result_reviews WHERE id = ${review.id}`;
    const [audit] = await t.db<{ n: number }[]>`SELECT count(*)::int AS n FROM audit_log WHERE action = 'agent.result.merged' AND target = ${review.id}`;
    if (merge.status === 200) {
      expect(revise.status).toBe(409);
      expect(row).toMatchObject({ status: 'merged', mergeSha: merge.body.review.merge!.commitSha });
      expect(audit?.n).toBe(1);
    } else {
      expect(merge.status).toBe(409);
      expect(revise.status).toBe(201);
      expect(row?.mergeSha).toBeNull();
      expect(audit?.n).toBe(0);
      await finish(revise.body.runId!);
    }
  });

  it('takes over a stale merge claim and reuses the commit an interrupted merge already made', async () => {
    const agent = await createAgent();
    const run = await runOnTask(agent, newTask(85), write('src/again.ts', 'export const again = 1;\n'));
    const review = (await api<{ review: ResultReview }>('GET', `/api/agents/runs/${run}/review`, owner.token)).body.review;
    expect((await api('POST', `/api/agents/reviews/${review.id}/accept`, owner.token, { version: 1 })).status).toBe(200);
    const first = await api<{ review: ResultReview }>('POST', `/api/agents/reviews/${review.id}/merge`, owner.token, { version: 1 });
    expect(first.status).toBe(200);
    const sha = first.body.review.merge!.commitSha!;
    await t.db`UPDATE agent_result_reviews SET status = 'merging', merged_at = NULL, merged_by = NULL, updated_at = now() - interval '11 minutes' WHERE id = ${review.id}`;
    await new Promise((r) => setTimeout(r, 1100));
    const again = await api<{ review: ResultReview }>('POST', `/api/agents/reviews/${review.id}/merge`, owner.token, { version: 1 });
    expect(again.status).toBe(200);
    expect(again.body.review.merge!.commitSha).toBe(sha);
    expect(git(['rev-parse', 'hive/task-85'], await checkoutOf(run))).toBe(sha);
  });

  it('hands the review back when the revision changes nothing and resumes the session of the same account', async () => {
    const agent = await createAgent();
    const task = newTask(8);
    const run1 = await runOnTask(agent, task, write('src/pay.ts', 'change\n'));
    const review = (await api<{ review: ResultReview }>('GET', `/api/agents/runs/${run1}/review`, owner.token)).body.review;
    await api('POST', `/api/agents/reviews/${review.id}/accept`, owner.token, { version: 1 });
    const requestId = crypto.randomUUID();
    const revise = await api<{ runId: string }>('POST', `/api/agents/reviews/${review.id}/revise`, owner.token, { version: 1, feedback: 'Only describe what you did', requestId });
    expect(revise.status).toBe(201);
    await finish(revise.body.runId);
    expect(fakeState().sessions.at(-1)!.resumeSessionId).toMatch(/^fake-session-/);
    const after = (await api<{ review: ResultReview }>('GET', `/api/agents/reviews/${review.id}`, owner.token)).body.review;
    expect(after).toMatchObject({ status: 'pending', latestVersion: 1, acceptedVersion: null, revisionRunId: null });
    expect(after.versions[0]).toMatchObject({ status: 'pending', decidedBy: null });
  });

  it('keeps the review of a DM run to its members (D11) and tells only them about it', async () => {
    const agent = await createAgent();
    const task = newTask(9);
    const dm = fakeChannel('dm', [owner.user.id]);
    const changed: unknown[] = [];
    const off = t.bus.on('agent.review.changed', (_p, meta) => void changed.push(meta.audience));
    const handle = await t.services.agents.runAgent(agent.id, { prompt: write('a.txt', 'x\n'), actingUserId: owner.user.id, context: { taskId: task.id, projectId, channelId: dm } });
    await finish(handle.runId);
    off();
    expect(changed.length).toBeGreaterThan(0);
    expect(changed.every((a) => JSON.stringify(a) === JSON.stringify({ users: [owner.user.id] }))).toBe(true);
    const review = (await api<{ review: ResultReview }>('GET', `/api/agents/runs/${handle.runId}/review`, owner.token)).body.review;
    expect(review.latestVersion).toBe(1);
    expect((await api('GET', `/api/agents/reviews/${review.id}`, member.token)).status).toBe(404);
    expect((await api('GET', `/api/agents/runs/${handle.runId}/review`, member.token)).status).toBe(404);
    expect((await api('POST', `/api/agents/reviews/${review.id}/accept`, member.token, { version: 1 })).status).toBe(404);
    expect((await api('GET', `/api/agents/reviews/${review.id}/diff?version=1`, member.token)).status).toBe(404);
  });
});

describe('which commit a run ended on (PLQ-908)', () => {
  it('knows the commit an agent made, but not the commit a run only started from', async () => {
    const agent = await createAgent();
    const reader = await runOnTask(agent, newTask(908), write('notes.md', 'no commit'));
    const untouched = await t.services.agents.runCommits(reader);
    expect(untouched.start).toMatch(/^[0-9a-f]{40}$/);
    expect(untouched.end).toBe(untouched.start);
    expect(await t.services.agents.workAtCommit(orgId, untouched.end!)).toBeNull();

    const author = await runOnTask(agent, newTask(909), `${write('src/pay.ts', 'export const a = 3;')}\ngit-commit`);
    const commits = await t.services.agents.runCommits(author);
    expect(commits.end).toBe(git(['rev-parse', 'HEAD'], await checkoutOf(author)));
    expect(commits.end).not.toBe(commits.start);
    expect(await t.services.agents.workAtCommit(orgId, commits.end!)).toEqual({ runId: author, committedBy: 'agent' });
    expect(await t.services.agents.workAtCommit(crypto.randomUUID(), commits.end!)).toBeNull();
  });
});

describe('a run that fixes a pull request (PLQ-908)', () => {
  it('is paid by the given person, without owner authority, on a device and with the working copy of the task', async () => {
    const agent = await createAgent();
    const task = newTask(910);
    const first = await runOnTask(agent, task, write('src/pay.ts', 'export const a = 4;'));
    const fixId = crypto.randomUUID();
    const handle = await t.services.agents.runAgent(agent.id, {
      prompt: write('src/pay.ts', 'export const a = 5;'),
      actingUserId: owner.user.id,
      idempotencyKey: `pr-fix:${fixId}`,
      context: { prFixId: fixId, projectId, taskId: task.id, provenance: makeProvenance('webhook', { sourceId: `pr-fix:${fixId}` }) },
    });
    await finish(handle.runId);
    const run = (await t.services.agents.getRun(handle.runId))!;
    expect(run).toMatchObject({ status: 'succeeded', actingUserId: owner.user.id, provenance: { kind: 'webhook', onBehalfOfOwner: false } });
    expect(resolveRunPayer(run).userId).toBe(owner.user.id);
    expect(await checkoutOf(handle.runId)).toBe(await checkoutOf(first));
  });
});

describe("PLQ-618: accepting and committing stay with the run's starter and executor", () => {
  const review = async (runId: string, token: string) => (await api<{ review: ResultReview }>('GET', `/api/agents/runs/${runId}/review`, token)).body.review;
  const decide = (action: 'accept' | 'merge', reviewId: string, token: string, version: number) =>
    api<{ error?: { message: string } }>('POST', `/api/agents/reviews/${reviewId}/${action}`, token, { version });
  const refusal = 'Only the person who started this run, or took it over, can accept its result or create the commit';

  it('makes no version and gives no right to accept for a question, even when files change meanwhile (PLQ-978)', async () => {
    const run = await runOnTask(await createAgent(), newTask(96), write('src/ask.ts', 'export const a = 1;\n'), owner, groupDmOfOwnerAndReviewer());
    const { id } = await review(run, owner.token);
    for (const who of [owner, member]) {
      const asked = await api<{ runId: string }>('POST', `/api/agents/reviews/${id}/questions`, who.token, {
        version: 1,
        path: 'src/ask.ts',
        side: 'new',
        start: 1,
        end: 1,
        body: `Why?\n${write('src/meanwhile.ts', 'export const b = 2;\n')}`,
        requestId: crypto.randomUUID(),
      });
      expect(asked.status).toBe(201);
      await finish(asked.body.runId);
      expect(await readFile(join(await checkoutOf(asked.body.runId), 'src/meanwhile.ts'), 'utf8')).toContain('b = 2');
      expect((await review(asked.body.runId, who.token))?.versions.map((v) => v.runId) ?? []).not.toContain(asked.body.runId);
    }
    expect(await review(run, member.token)).toMatchObject({ latestVersion: 1, canAccept: false });
    expect((await decide('accept', id, member.token, 1)).status).toBe(403);
  });

  it('counts the starter and the executor, never a "Revise" turn (pure)', () => {
    const runs = [
      { actingUserId: 'a', executorUserId: 'e', context: {} },
      { actingUserId: 'r', executorUserId: null, context: { review: { reviewId: 'x', version: 1, feedback: '' } } },
    ];
    expect(['a', 'e', 'r', 'z'].map((u) => isReviewStarter(runs, u))).toEqual([true, true, false, false]);
  });

  it('a DM member reads, comments and revises (on their own device), but accept and commit answer 403 until the starter decides', async () => {
    const agent = await createAgent();
    const task = newTask(31);
    const dm = groupDmOfOwnerAndReviewer();
    const run1 = await runOnTask(agent, task, write('src/pay.ts', 'export const a = 1;\nexport const b = 5;\n'), owner, dm);
    const asMember = await review(run1, member.token);
    expect(asMember).toMatchObject({ canDecide: true, canAccept: false });
    expect((await review(run1, owner.token)).canAccept).toBe(true);
    const refused = await decide('accept', asMember.id, member.token, 1);
    expect(refused.status).toBe(403);
    expect(refused.body.error?.message).toBe(refusal);

    const comment = await api('POST', `/api/agents/reviews/${asMember.id}/comments`, member.token, { version: 1, path: 'src/pay.ts', side: 'new', start: 2, end: 2, body: 'Why 5?' });
    expect(comment.status).toBe(201);
    const revise = await api<{ runId: string }>('POST', `/api/agents/reviews/${asMember.id}/revise`, member.token, {
      version: 1,
      feedback: write('src/pay.ts', 'export const a = 1;\nexport const b = 6;\n'),
    });
    expect(revise.status).toBe(201);
    await finish(revise.body.runId);
    expect(await t.services.agents.getRun(revise.body.runId)).toMatchObject({ actingUserId: member.user.id, status: 'succeeded' });
    const handedBack = await review(run1, member.token);
    expect(handedBack).toMatchObject({ status: 'pending', latestVersion: 1, canAccept: false });
    expect((await decide('accept', handedBack.id, member.token, 1)).status).toBe(403);

    expect((await decide('accept', handedBack.id, owner.token, 1)).status).toBe(200);
    const merge = await decide('merge', handedBack.id, member.token, 1);
    expect(merge.status).toBe(403);
    expect(merge.body.error?.message).toBe(refusal);
    expect((await review(run1, owner.token)).status).toBe('accepted');
    expect((await decide('merge', handedBack.id, owner.token, 1)).status).toBe(200);
  });

  it('a person the run is shared with reads but does not decide; the handoff executor accepts and commits', async () => {
    const agent = await createAgent();
    const task = newTask(32);
    const executor = await t.login('ewa@example.com', 'Ewa Executor');
    const shared = await t.login('sam@example.com', 'Sam Shared');
    const handle = await t.services.agents.runAgent(agent.id, {
      prompt: write('src/pay.ts', 'export const a = 7;\n'),
      actingUserId: owner.user.id,
      executorUserId: executor.user.id,
      context: { taskId: task.id, projectId },
    });
    await finish(handle.runId);
    expect((await api('POST', `/api/agents/runs/${handle.runId}/shares`, owner.token, { userId: shared.user.id })).status).toBe(200);

    const asShared = await review(handle.runId, shared.token);
    expect(asShared).toMatchObject({ latestVersion: 1, canDecide: true, canAccept: false });
    expect((await decide('accept', asShared.id, shared.token, 1)).status).toBe(403);
    expect((await review(handle.runId, executor.token)).canAccept).toBe(true);
    expect((await decide('accept', asShared.id, executor.token, 1)).status).toBe(200);
    expect((await decide('merge', asShared.id, shared.token, 1)).status).toBe(403);
    expect((await decide('merge', asShared.id, executor.token, 1)).status).toBe(200);
  });
});

describe('review git plumbing', () => {
  it('snapshots without touching the index and keeps skip-worktree files at HEAD', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'hive-review-git-'));
    try {
      git(['init', '-q', '-b', 'main'], dir);
      await mkdir(join(dir, '.claude'));
      await writeFile(join(dir, '.claude', 'settings.json'), '{"hooks":{}}\n');
      await writeFile(join(dir, 'a.txt'), 'a\n');
      git(['add', '.'], dir);
      git(['commit', '-q', '-m', 'init'], dir);
      const head = git(['rev-parse', 'HEAD'], dir);
      await writeFile(join(dir, '.claude', 'settings.json'), '{}\n');
      git(['update-index', '--skip-worktree', '--', '.claude/settings.json'], dir);
      await writeFile(join(dir, 'a.txt'), 'b\n');
      await writeFile(join(dir, 'new.txt'), 'n\n');
      const rg = new ReviewGit();
      const snap = await rg.snapshot(dir);
      expect(snap.head).toBe(head);
      const sha = await rg.commit(dir, { tree: snap.tree, parent: head, message: 'snap', ref: 'refs/hive/test' });
      expect((await rg.files(dir, head, sha)).map((f) => f.path)).toEqual(['a.txt', 'new.txt']);
      expect(git(['diff', '--cached', '--name-only'], dir)).toBe('');
      expect(
        git(['status', '--porcelain', '--untracked-files=all'], dir)
          .split('\n')
          .map((l) => l.trim())
          .sort(),
      ).toEqual(['?? new.txt', 'M a.txt']);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it('PLQ-542 (D28, D52): a version names its author model and the review runs of it; a review run summary carries its findings count', async () => {
    const agent = await createAgent();
    const task = newTask(42);
    const writer = await runOnTask(agent, task, write('src/pay.ts', 'export const a = 1;\nexport const b = 5;\n'));
    const before = (await api<{ review: ResultReview }>('GET', `/api/agents/runs/${writer}/review`, owner.token)).body.review;
    expect(before.versions[0]).toMatchObject({ author: { provider: 'claude', model: 'sonnet' }, reviewers: [] });

    const block = JSON.stringify({
      verdict: 'request_changes',
      findings: [
        { severity: 'blocker', title: 'Wrong constant', file: 'src/pay.ts', lineStart: 2 },
        { severity: 'nit', title: 'Name' },
      ],
    });
    const handle = await t.services.agents.runAgent(agent.id, {
      prompt: ['Review the change', '', '```json', block, '```'].join('\n'),
      actingUserId: owner.user.id,
      context: { taskId: task.id, projectId },
      reviewer: { kind: 'model', provider: 'claude', model: 'sonnet' },
    });
    await finish(handle.runId);
    await runOnTask(agent, task, 'just a question');

    const after = (await api<{ review: ResultReview }>('GET', `/api/agents/reviews/${before.id}`, owner.token)).body.review;
    expect(after.latestVersion).toBe(1);
    expect(after.versions[0]!.reviewers).toEqual([{ runId: handle.runId, provider: 'claude', model: 'sonnet', workflowRunId: null, status: 'succeeded' }]);
    expect(reviewResponseSchema.safeParse({ review: after }).success).toBe(true);

    const summaries = await api<{ summaries: (AgentRunWorkSummary & { runId: string })[] }>('GET', `/api/agents/runs/summaries?ids=${handle.runId},${writer}`, owner.token);
    expect(summaries.body.summaries.find((x) => x.runId === handle.runId)!.review).toMatchObject({
      provider: 'claude',
      model: 'sonnet',
      reason: 'model',
      verdict: 'request_changes',
      findings: 2,
      blockers: 1,
      majors: 0,
    });
    expect(summaries.body.summaries.find((x) => x.runId === writer)!.review).toBeUndefined();
  });

  it('parses hunks, builds revision contexts and pull request links', () => {
    const hunks = parseHunks('diff --git a/x b/x\n--- a/x\n+++ b/x\n@@ -3,2 +3,3 @@ fn\n a\n-b\n+c\n+d\n\\ No newline at end of file\n');
    expect(hunks).toEqual([
      {
        header: '@@ -3,2 +3,3 @@ fn',
        oldStart: 3,
        newStart: 3,
        lines: [
          { kind: 'context', oldNo: 3, newNo: 3, text: 'a' },
          { kind: 'del', oldNo: 4, newNo: null, text: 'b' },
          { kind: 'add', oldNo: null, newNo: 4, text: 'c' },
          { kind: 'add', oldNo: null, newNo: 5, text: 'd' },
        ],
      },
    ]);
    const source = {
      id: 'r1',
      prompt: 'You were assigned the task SHOP-7: Fix the cart\n\n- Status: To do',
      runner: 'server',
      context: { taskId: 't', channelId: 'c', chatMessageId: 'm', provenance: { kind: 'user' }, chainId: 'x' },
    } as unknown as AgentRunDetails;
    expect(revisionContext(source, { reviewId: 'rv', version: 2, feedback: 'f' })).toEqual({
      taskId: 't',
      channelId: 'c',
      runTitle: 'Fix the cart',
      runnerTarget: 'server',
      review: { reviewId: 'rv', version: 2, feedback: 'f' },
      resumeRunId: 'r1',
    });
    expect(revisionPrompt({ version: 2, feedback: 'Fix the tests', by: 'Ala' })).toContain('Fix the tests');
    expect(runMessage({ prompt: revisionPrompt({ version: 2, feedback: 'Fix the tests', by: 'Ala' }) })).toBe('Fix the tests');
    expect(pullRequestUrl('https://github.com/acme/shop.git', 'hive/task-7')).toBe('https://github.com/acme/shop/pull/new/hive/task-7');
    expect(pullRequestUrl('git@github.com:acme/shop.git', 'hive/task-7')).toBe('https://github.com/acme/shop/pull/new/hive/task-7');
    expect(pullRequestUrl('/srv/repo', 'hive/task-7')).toBeNull();
  });
});
