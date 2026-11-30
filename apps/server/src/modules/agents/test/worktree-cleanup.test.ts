import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { AuthTokenResponse, HiveNotification, Task, TasksService, WorktreeCleanup, WorktreeCleanupListing } from '@hive/contracts';
import { createTestApp, type TestApp } from '../../../../test/helpers.ts';
import { fakeState, writeFakePlugins } from '../../../../test/fake-provider.ts';
import { WorkspaceManager } from '../workspace.ts';
import { githubRepoOf } from '../worktree-cleanup.ts';
import type { AgentDetails } from '../types.ts';

/** PLQ-437: a merged PR removes (or offers to remove) its task worktree; the branch stays. */

let t: TestApp;
let owner: AuthTokenResponse;
let member: AuthTokenResponse;
let pluginsDir: string;
let root: string;
let repo: string;
let projectId: string;
let orgId: string;
let agent: AgentDetails;
const tasks = new Map<string, Task>();
const notifications: { users: string[]; notification: HiveNotification }[] = [];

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

let nextTask = 10;
/** a task whose worktree exists (an agent turn ran there) with one commit pushed to the PR */
async function taskWorktree(): Promise<{ task: Task; cwd: string; branch: string; sha: string }> {
  const n = nextTask++;
  const task = { id: crypto.randomUUID(), number: n, title: `Zadanie ${n}`, description: '', status: 'todo', orgId, projectId } as unknown as Task;
  tasks.set(task.id, task);
  const handle = await t.services.agents.runAgent(agent.id, { prompt: 'cześć', actingUserId: owner.user.id, context: { taskId: task.id, projectId } });
  await (t.services.agents as unknown as { getHandle(id: string): { done: Promise<unknown> } | null }).getHandle(handle.runId)?.done;
  await t.bus.idle();
  const cwd = (await t.db<{ cwd: string }[]>`SELECT cwd FROM agent_runs WHERE id = ${handle.runId}`)[0]!.cwd;
  await writeFile(join(cwd, `feature-${n}.ts`), 'export {};\n');
  git(['add', '.'], cwd);
  git(['commit', '-q', '-m', `feature ${n}`], cwd);
  return { task, cwd, branch: `hive/task-${n}`, sha: git(['rev-parse', 'HEAD'], cwd) };
}

async function merged(branch: string, sha: string, over: { repo?: string; merged?: boolean; number?: number } = {}): Promise<void> {
  const number = over.number ?? 42;
  await t.bus.emit('integration.event', {
    orgId,
    app: 'github',
    event: 'pull_request.closed',
    payload: {
      action: 'closed',
      repo: over.repo ?? 'acme/shop',
      pull_request: { number, title: 'x', html_url: `https://github.com/acme/shop/pull/${number}`, state: 'closed', merged: over.merged ?? true, head: { ref: branch, sha }, base: { ref: 'main' } },
    },
  });
  await t.bus.idle();
}

const listing = async (token = owner.token) => (await api<WorktreeCleanupListing>('GET', '/api/agents/worktree-cleanups', token)).body;
const setMode = (onMerge: string, token = owner.token) => api('PUT', '/api/agents/worktree-cleanups/settings', token, { onMerge });

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'hive-wt-cleanup-'));
  repo = join(root, 'repo');
  await mkdir(repo, { recursive: true });
  git(['init', '-q', '-b', 'main'], repo);
  await writeFile(join(repo, 'README.md'), 'hello\n');
  git(['add', '.'], repo);
  git(['commit', '-q', '-m', 'init'], repo);
  pluginsDir = await writeFakePlugins();
  t = await createTestApp({ modules: ['agents'], env: { HIVE_PLUGINS_DIR: pluginsDir } });
  t.services.provide('tasks', fakeTasks);
  owner = await t.login('owner@example.com', 'Ola Właścicielka');
  member = await t.login('jan@example.com', 'Jan Kowalski');
  const project = await api<{ project: { id: string; orgId: string } }>('POST', '/api/projects', owner.token, {
    name: 'Sklep',
    settings: { repoPath: repo, defaultBranch: 'main', githubRepo: 'acme/shop' },
  });
  projectId = project.body.project.id;
  orgId = project.body.project.orgId;
  const created = await api<{ agent: AgentDetails }>('POST', '/api/agents', owner.token, { name: 'Implementer', permissions: 'full' });
  agent = created.body.agent;
  t.bus.on('notification', (payload, meta) => {
    const audience = (meta as { audience?: { users?: string[] } } | undefined)?.audience;
    notifications.push({ users: audience?.users ?? [], notification: payload.notification });
  });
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
  notifications.length = 0;
});

describe('worktree cleanup after a merged PR', () => {
  it('asks by default; the runner removes it and the branch stays', async () => {
    expect((await listing()).onMerge).toBe('ask');
    const { cwd, branch, sha } = await taskWorktree();
    await merged(branch, sha);
    expect(existsSync(cwd)).toBe(true);
    const list = await listing();
    const pending = list.cleanups.find((c) => c.branch === branch)!;
    expect(pending).toMatchObject({ status: 'pending', repo: 'acme/shop', pullNumber: 42, blockers: [], canDecide: true, automatic: false, projectName: 'Sklep' });
    expect(pending.taskTitle).toMatch(/^Zadanie/);
    expect(notifications.some((n) => n.users.includes(owner.user.id) && n.notification.link === '/settings?tab=agents-worktrees')).toBe(true);

    // a member who never ran an agent there neither sees nor decides it
    expect((await listing(member.token)).cleanups.some((c) => c.id === pending.id)).toBe(false);
    expect((await api('POST', `/api/agents/worktree-cleanups/${pending.id}/remove`, member.token)).status).toBe(404);

    // the same webhook delivered again does not ask twice
    await merged(branch, sha);
    expect((await listing()).cleanups.filter((c) => c.branch === branch)).toHaveLength(1);

    const removed = await api<{ cleanup: WorktreeCleanup }>('POST', `/api/agents/worktree-cleanups/${pending.id}/remove`, owner.token);
    expect(removed.status).toBe(200);
    expect(removed.body.cleanup).toMatchObject({ status: 'removed', decidedBy: owner.user.id, canDecide: false });
    expect(existsSync(cwd)).toBe(false);
    expect(git(['rev-parse', branch], repo)).toBe(sha);
    expect(git(['worktree', 'list', '--porcelain'], repo)).not.toContain(cwd);
    expect((await api('POST', `/api/agents/worktree-cleanups/${pending.id}/keep`, owner.token)).status).toBe(409);
  });

  it('„Zostaw” keeps the worktree', async () => {
    const { cwd, branch, sha } = await taskWorktree();
    await merged(branch, sha);
    const pending = (await listing()).cleanups.find((c) => c.branch === branch)!;
    const kept = await api<{ cleanup: WorktreeCleanup }>('POST', `/api/agents/worktree-cleanups/${pending.id}/keep`, owner.token);
    expect(kept.body.cleanup.status).toBe('kept');
    expect(existsSync(cwd)).toBe(true);
  });

  it('auto removes clean worktrees right away and asks when something could be lost', async () => {
    expect((await setMode('auto', member.token)).status).toBe(403);
    expect((await setMode('auto')).status).toBe(200);
    try {
      const clean = await taskWorktree();
      await merged(clean.branch, clean.sha);
      expect(existsSync(clean.cwd)).toBe(false);
      expect(git(['rev-parse', clean.branch], repo)).toBe(clean.sha);
      expect((await listing()).cleanups.find((c) => c.branch === clean.branch)).toMatchObject({ status: 'removed', automatic: true });

      const dirty = await taskWorktree();
      await writeFile(join(dirty.cwd, 'notes.txt'), 'draft\n');
      await merged(dirty.branch, dirty.sha);
      expect(existsSync(dirty.cwd)).toBe(true);
      expect((await listing()).cleanups.find((c) => c.branch === dirty.branch)).toMatchObject({ status: 'pending', blockers: ['dirty'] });

      // HEAD has a commit the merged PR does not contain
      const ahead = await taskWorktree();
      const prHead = ahead.sha;
      await writeFile(join(ahead.cwd, 'more.ts'), 'export {};\n');
      git(['add', '.'], ahead.cwd);
      git(['commit', '-q', '-m', 'more'], ahead.cwd);
      await merged(ahead.branch, prHead);
      expect(existsSync(ahead.cwd)).toBe(true);
      expect((await listing()).cleanups.find((c) => c.branch === ahead.branch)).toMatchObject({ status: 'pending', blockers: ['unmerged_commits'] });

      // an agent working there blocks the removal, also when a person asks for it
      const busy = await taskWorktree();
      await t.db`UPDATE agent_runs SET status = 'running' WHERE cwd = ${busy.cwd}`;
      await merged(busy.branch, busy.sha);
      const pending = (await listing()).cleanups.find((c) => c.branch === busy.branch)!;
      expect(pending).toMatchObject({ status: 'pending', blockers: ['active_run'] });
      expect((await api('POST', `/api/agents/worktree-cleanups/${pending.id}/remove`, owner.token)).status).toBe(409);
      await t.db`UPDATE agent_runs SET status = 'succeeded' WHERE cwd = ${busy.cwd}`;
      expect(existsSync(busy.cwd)).toBe(true);
    } finally {
      await setMode('ask');
    }
  });

  it('ignores closed-not-merged PRs, other repositories and other branches, and does nothing with `never`', async () => {
    const wt = await taskWorktree();
    await merged(wt.branch, wt.sha, { merged: false });
    await merged(wt.branch, wt.sha, { repo: 'acme/other' });
    await merged('hive/task-9999', wt.sha);
    expect((await listing()).cleanups.some((c) => c.branch === wt.branch)).toBe(false);
    await setMode('never');
    try {
      await merged(wt.branch, wt.sha);
      expect((await listing()).cleanups.some((c) => c.branch === wt.branch)).toBe(false);
      expect(existsSync(wt.cwd)).toBe(true);
    } finally {
      await setMode('ask');
    }
    expect((await setMode('sometimes')).status).toBe(400);
  });
});

describe('WorkspaceManager.removeTaskWorkspace', () => {
  it('keeps a standalone clone’s branch in the base repository before deleting it', async () => {
    const dataDir = await mkdtemp(join(tmpdir(), 'hive-wt-clone-'));
    const base = join(dataDir, 'base');
    await mkdir(base);
    git(['init', '-q', '-b', 'main'], base);
    await writeFile(join(base, 'a.txt'), 'a\n');
    git(['add', '.'], base);
    git(['commit', '-q', '-m', 'init'], base);
    try {
      const ws = new WorkspaceManager({ dataDir });
      const project = { id: '22222222-2222-2222-2222-222222222222', settings: { repoPath: base } };
      const owner = '33333333-3333-3333-3333-333333333333';
      const info = await ws.forTask({ task: { id: '44444444-4444-4444-4444-444444444444', number: 5 }, project, owner });
      expect(ws.isTaskWorkspace(info.cwd)).toBe(true);
      await writeFile(join(info.cwd, 'b.txt'), 'b\n');
      git(['add', '.'], info.cwd);
      git(['commit', '-q', '-m', 'b'], info.cwd);
      const sha = git(['rev-parse', 'HEAD'], info.cwd);
      await ws.removeTaskWorkspace({ cwd: info.cwd, project, branch: 'hive/task-5' });
      expect(existsSync(info.cwd)).toBe(false);
      expect(git(['rev-parse', 'hive/task-5'], base)).toBe(sha);

      expect(ws.isTaskWorkspace(join(dataDir, 'workspaces', 'agents', 'x'))).toBe(false);
      expect(ws.isTaskWorkspace(base)).toBe(false);
      await expect(ws.removeTaskWorkspace({ cwd: base, project, branch: null })).rejects.toThrow();
      expect(existsSync(base)).toBe(true);
    } finally {
      await rm(dataDir, { recursive: true, force: true });
    }
  });

  it('reads GitHub repositories from remote URLs', () => {
    expect(githubRepoOf('https://github.com/Acme/Shop.git')).toBe('acme/shop');
    expect(githubRepoOf('git@github.com:acme/shop.git')).toBe('acme/shop');
    expect(githubRepoOf('ssh://git@github.com/acme/shop')).toBe('acme/shop');
    expect(githubRepoOf('https://gitlab.com/acme/shop.git')).toBeNull();
    expect(githubRepoOf('')).toBeNull();
  });
});
