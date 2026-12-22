import { execFileSync } from 'node:child_process';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  diffCommentResponseSchema,
  diffCommentsMessage,
  diffCommentsResponseSchema,
  runWorktreeResponseSchema,
  sendCommentsResponseSchema,
  type AuthTokenResponse,
  type DiffComment,
  type ResultReview,
  type RunWorktree,
  type Task,
  type TasksService,
} from '@hive/contracts';
import { createTestApp, type TestApp } from '../../../../test/helpers.ts';
import { installFakeDevices } from '../../../../test/fake-device.ts';
import { fakeState, writeFakePlugins } from '../../../../test/fake-provider.ts';
import { quoteOf, rangeTouched } from '../diff-comments.ts';
import { deviceCwd, devicesWithRepository } from './device-git.ts';
import { parseHunks } from '../review-git.ts';
import type { AgentDetails } from '../types.ts';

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

function groupDmOfOwnerAndReviewer(): string {
  const id = crypto.randomUUID();
  const members = [owner.user.id, member.user.id];
  t.services.provide('chat', {
    getChannel: async (c: string) => (c === id ? { id, kind: 'group_dm' } : null),
    getChannelUserIds: async (c: string) => (c === id ? members : []),
    canRead: async (userId: string, c: string) => c === id && members.includes(userId),
  } as never);
  return id;
}

async function runOnTask(agent: AgentDetails, task: Task, prompt: string, channelId?: string): Promise<string> {
  const handle = await t.services.agents.runAgent(agent.id, { prompt, actingUserId: owner.user.id, context: { taskId: task.id, projectId, ...(channelId ? { channelId } : {}) } });
  await finish(handle.runId);
  return handle.runId;
}

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'hive-comments-'));
  repo = join(root, 'repo');
  await mkdir(join(repo, 'src'), { recursive: true });
  git(['init', '-q', '-b', 'main'], repo);
  await writeFile(join(repo, 'src', 'pay.ts'), 'export const a = 1;\nexport const b = 2;\n');
  git(['add', '.'], repo);
  git(['commit', '-q', '-m', 'init'], repo);
  pluginsDir = await writeFakePlugins();
  t = await createTestApp({ modules: ['agents'], env: { HIVE_PLUGINS_DIR: pluginsDir } });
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

describe('line comments on a result version', () => {
  it('drafts, edits, sends them with "Revise" as the next turn and marks them outdated when the lines change', async () => {
    const agent = await createAgent();
    const task = newTask(11);
    const run1 = await runOnTask(agent, task, write('src/pay.ts', 'export const a = 1;\nexport const b = 3;\nexport const c = 4;\n'), groupDmOfOwnerAndReviewer());
    const review = (await api<{ review: ResultReview }>('GET', `/api/agents/runs/${run1}/review`, owner.token)).body.review;
    expect(review.latestVersion).toBe(1);

    const base = `/api/agents/reviews/${review.id}/comments`;
    const created = await api<{ comment: DiffComment }>('POST', base, owner.token, { version: 1, path: 'src/pay.ts', side: 'new', start: 2, end: 3, body: 'b should stay 2, remove c' });
    expect(created.status).toBe(201);
    expect(diffCommentResponseSchema.safeParse(created.body).success).toBe(true);
    expect(created.body.comment).toMatchObject({ version: 1, runId: run1, state: 'draft', quote: 'export const b = 3;\nexport const c = 4;', outdated: false, author: { id: owner.user.id } });
    const deleted = await api<{ comment: DiffComment }>('POST', base, owner.token, { version: 1, path: 'src/pay.ts', side: 'old', start: 2, end: 2, body: 'why removed?' });
    expect(deleted.body.comment.quote).toBe('export const b = 2;');
    const stays = await api<{ comment: DiffComment }>('POST', base, owner.token, { version: 1, path: 'src/pay.ts', side: 'new', start: 1, end: 1, body: 'a is fine' });

    expect((await api('POST', base, owner.token, { version: 1, path: 'src/pay.ts', side: 'new', start: 40, end: 41, body: 'x' })).status).toBe(400);
    expect((await api('POST', base, owner.token, { version: 1, path: 'src/nope.ts', side: 'new', start: 1, end: 1, body: 'x' })).status).toBe(400);
    expect((await api('POST', base, owner.token, { version: 9, path: 'src/pay.ts', side: 'new', start: 1, end: 1, body: 'x' })).status).toBe(404);
    expect((await api('POST', base, owner.token, { version: 1, path: 'src/pay.ts', side: 'new', start: 3, end: 2, body: 'x' })).status).toBe(400);
    const apiToken = await t.auth.createApiToken(owner.user.id, 'script');
    expect((await api('POST', base, apiToken.token, { version: 1, path: 'src/pay.ts', side: 'new', start: 1, end: 1, body: 'x' })).status).toBe(403);

    expect((await api<{ comments: DiffComment[] }>('GET', base, member.token)).body.comments).toEqual([]);
    const mine = await api<{ comments: DiffComment[] }>('GET', base, owner.token);
    expect(diffCommentsResponseSchema.safeParse(mine.body).success).toBe(true);
    expect(mine.body.comments.map((c) => c.id)).toEqual([created.body.comment.id, deleted.body.comment.id, stays.body.comment.id]);
    expect((await api('PATCH', `/api/agents/diff-comments/${created.body.comment.id}`, member.token, { body: 'someone else' })).status).toBe(404);
    const edited = await api<{ comment: DiffComment }>('PATCH', `/api/agents/diff-comments/${created.body.comment.id}`, owner.token, { body: 'b = 2, no c' });
    expect(edited.body.comment.body).toBe('b = 2, no c');
    expect((await api('DELETE', `/api/agents/diff-comments/${deleted.body.comment.id}`, owner.token)).status).toBe(204);

    const revise = await api<{ review: ResultReview; runId: string }>('POST', `/api/agents/reviews/${review.id}/revise`, owner.token, {
      version: 1,
      feedback: `Fix according to the comments.\n${write('src/pay.ts', 'export const a = 1;\nexport const b = 2;\n')}`,
      commentIds: [created.body.comment.id],
    });
    expect(revise.status).toBe(201);
    expect(await t.services.agents.getRun(revise.body.runId)).toMatchObject({ actingUserId: owner.user.id, context: { taskId: task.id, resumeRunId: run1 } });
    await finish(revise.body.runId);
    const prompt = fakeState().prompts.at(-1)!;
    expect(prompt).toContain('A revision of version v1');
    expect(prompt).toContain('Fix according to the comments.');
    expect(prompt).toContain('`src/pay.ts:2–3` · v1');
    expect(prompt).toContain('export const b = 3;\nexport const c = 4;');
    expect(prompt).toContain('b = 2, no c');
    expect(prompt).not.toContain('a is fine');

    const after = (await api<{ comments: DiffComment[] }>('GET', base, member.token)).body.comments;
    expect(after).toHaveLength(1);
    expect(after[0]).toMatchObject({ id: created.body.comment.id, state: 'sent', sentVia: 'turn', sentRunId: revise.body.runId, outdated: true, version: 1 });
    const memberView = (await api<{ comments: DiffComment[] }>('GET', base, owner.token)).body.comments;
    expect(memberView.find((c) => c.id === stays.body.comment.id)).toMatchObject({ state: 'draft', outdated: false });
    const v2 = (await api<{ review: ResultReview }>('GET', `/api/agents/reviews/${review.id}`, member.token)).body.review;
    expect(v2.latestVersion).toBe(2);
    expect(v2.versions[1]!.feedback).toContain('Line comments: src/pay.ts:2–3');

    expect((await api('PATCH', `/api/agents/diff-comments/${created.body.comment.id}`, owner.token, { body: 'x' })).status).toBe(409);
    const again = await api('POST', `/api/agents/reviews/${review.id}/revise`, owner.token, { version: 2, commentIds: [created.body.comment.id] });
    expect(again.status).toBe(409);
    expect((await api('POST', `/api/agents/reviews/${review.id}/revise`, owner.token, { version: 2 })).status).toBe(400);
  });
});

describe('live worktree changes', () => {
  it('shows the uncommitted changes against the review base and sends worktree comments as the next turn', async () => {
    const agent = await createAgent();
    const task = newTask(12);
    const run1 = await runOnTask(agent, task, write('src/pay.ts', 'export const a = 10;\nexport const b = 2;\n'));
    const cwd = deviceCwd((await t.db<{ cwd: string }[]>`SELECT cwd FROM agent_runs WHERE id = ${run1}`)[0]!.cwd);
    await writeFile(join(cwd, 'src', 'extra.ts'), 'export const extra = true;\n');

    const detail = await api<{ worktree?: boolean; noRepository?: boolean }>('GET', `/api/agents/runs/${run1}`, owner.token);
    expect(detail.body.worktree).toBe(true);
    expect(detail.body.noRepository).toBe(false);
    const live = await api<{ worktree: RunWorktree }>('GET', `/api/agents/runs/${run1}/worktree`, owner.token);
    expect(live.status).toBe(200);
    expect(runWorktreeResponseSchema.safeParse(live.body).success).toBe(true);
    expect(live.body.worktree).toMatchObject({ available: true, base: 'review', latestVersion: 1 });
    expect(live.body.worktree.files.map((f) => [f.path, f.additions, f.deletions])).toEqual([
      ['src/extra.ts', 1, 0],
      ['src/pay.ts', 1, 1],
    ]);

    const c = await api<{ comment: DiffComment }>('POST', `/api/agents/runs/${run1}/comments`, owner.token, { path: 'src/extra.ts', side: 'new', start: 1, end: 1, body: 'This file is not needed' });
    expect(c.status).toBe(201);
    expect(c.body.comment).toMatchObject({ version: null, reviewId: null, quote: 'export const extra = true;', outdated: false });

    await writeFile(join(cwd, 'src', 'extra.ts'), 'export const extra = false;\n');
    expect((await api<{ comments: DiffComment[] }>('GET', `/api/agents/runs/${run1}/comments`, owner.token)).body.comments[0]!.outdated).toBe(true);
    await writeFile(join(cwd, 'src', 'extra.ts'), 'export const extra = true;\n');

    const sent = await api<{ mode: string; runId: string; comments: DiffComment[] }>('POST', `/api/agents/runs/${run1}/comments/send`, owner.token, {
      commentIds: [c.body.comment.id],
      text: write('src/extra.ts', ''),
    });
    expect(sent.status).toBe(201);
    expect(sendCommentsResponseSchema.safeParse(sent.body).success).toBe(true);
    expect(sent.body.mode).toBe('turn');
    expect(sent.body.comments[0]).toMatchObject({ state: 'sent', sentVia: 'turn', sentRunId: sent.body.runId });
    await finish(sent.body.runId);
    expect(fakeState().prompts.at(-1)).toContain('`src/extra.ts:1`');
    expect(fakeState().prompts.at(-1)).toContain('This file is not needed');
    const review = (await api<{ review: ResultReview }>('GET', `/api/agents/runs/${sent.body.runId}/review`, owner.token)).body.review;
    expect(review.latestVersion).toBe(2);
  });

  it('refuses a comment on a path outside the repository before reading git', async () => {
    const agent = await createAgent();
    const run = await runOnTask(agent, newTask(13), write('src/pay.ts', 'export const a = 11;\nexport const b = 2;\n'));
    for (const path of ['../outside.ts', 'src/../../outside.ts', '/etc/passwd', ':(top)src/pay.ts']) {
      const res = await api<{ error: { code: string; message: string } }>('POST', `/api/agents/runs/${run}/comments`, owner.token, { path, side: 'new', start: 1, end: 1, body: 'x' });
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('validation_failed');
    }
    for (const path of ['*', 'src', '.', 'src/', './src/pay.ts']) {
      const res = await api<{ error: { message: string } }>('POST', `/api/agents/runs/${run}/comments`, owner.token, { path, side: 'new', start: 1, end: 1, body: 'x' });
      expect(res.status).toBe(400);
    }
    const glob = await api<{ error: { message: string } }>('POST', `/api/agents/runs/${run}/comments`, owner.token, { path: 'src', side: 'new', start: 1, end: 1, body: 'x' });
    expect(glob.body.error.message).toBe('These lines are not in the changes; refresh the view and select them again');
    expect((await api('POST', `/api/agents/runs/${run}/comments`, owner.token, { path: 'src/pay.ts', side: 'new', start: 1, end: 1, body: 'x' })).status).toBe(201);
  });

  it('has nothing to show for a run outside a git worktree and refuses comments there', async () => {
    const agent = await createAgent();
    const handle = await t.services.agents.runAgent(agent.id, { prompt: 'hi', actingUserId: owner.user.id, context: {} });
    await finish(handle.runId);
    expect((await api<{ noRepository?: boolean }>('GET', `/api/agents/runs/${handle.runId}`, owner.token)).body.noRepository).toBe(true);
    const live = await api<{ worktree: RunWorktree }>('GET', `/api/agents/runs/${handle.runId}/worktree`, owner.token);
    expect(live.body.worktree).toMatchObject({ available: false, files: [] });
    expect(live.body.worktree.reason).toContain('device');
    expect((await api('POST', `/api/agents/runs/${handle.runId}/comments`, owner.token, { path: 'a', side: 'new', start: 1, end: 1, body: 'x' })).status).toBe(410);
    expect((await api('GET', `/api/agents/runs/${handle.runId}/worktree`, member.token)).status).toBe(404);
  });
});

describe('helpers', () => {
  const hunks = parseHunks(['@@ -1,4 +1,4 @@', ' one', '-two', '+TWO', ' three', ' four', '@@ -10,2 +10,3 @@', ' ten', '+inserted', ' eleven'].join('\n'));

  it('quotes the lines of one side', () => {
    expect(quoteOf(hunks, { side: 'new', start: 1, end: 2 })).toBe('one\nTWO');
    expect(quoteOf(hunks, { side: 'old', start: 2, end: 2 })).toBe('two');
    expect(quoteOf(hunks, { side: 'new', start: 5, end: 9 })).toBeNull();
  });

  it('tells whether a range changed (deletions inside, insertions between its lines)', () => {
    expect(rangeTouched(hunks, 2, 2)).toBe(true);
    expect(rangeTouched(hunks, 3, 4)).toBe(false);
    expect(rangeTouched(hunks, 10, 11)).toBe(true);
    expect(rangeTouched(hunks, 11, 11)).toBe(false);
  });

  it('formats comments for the agent with a fence longer than any backticks in the quote', () => {
    const text = diffCommentsMessage('See:', [{ path: 'a.md', side: 'new', start: 3, end: 3, quote: '```js', body: 'no block', version: null, outdated: false }]);
    expect(text).toBe(['See:', '', 'Comment on a line of code:', '', '`a.md:3`', '````', '```js', '````', 'no block'].join('\n'));
  });
});
