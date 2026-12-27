import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import type { AuthTokenResponse, HiveNotification, ProjectRepo, Task, TasksService, WorktreeCleanup, WorktreeCleanupListing } from '@hive/contracts';
import { createTestApp, type TestApp } from '../../../../test/helpers.ts';
import { fakeState, writeFakePlugins } from '../../../../test/fake-provider.ts';
import { insertRun } from '../repo.ts';
import { WorkspaceManager } from '../workspace.ts';
import { githubRepoOf } from '../worktree-cleanup.ts';
import type { AgentDetails } from '../types.ts';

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
async function leftoverWorktree(over: { taskId?: string; projectId: string; repoId?: string; base: string; branch: string }, label: string): Promise<{ cwd: string; branch: string; sha: string }> {
  const { base, branch, ...context } = over;
  const run = await insertRun(t.db, {
    agentId: agent.id,
    orgId,
    actingUserId: owner.user.id,
    prompt: 'hello',
    context,
    provider: 'claude',
    model: null,
    runner: 'server',
    runtime: 'sdk',
    projectId: over.projectId,
  });
  const cwd = join(t.config.dataDir, 'workspaces', 'users', owner.user.id, ...(over.taskId ? [over.taskId] : ['runs', run.id]));
  await mkdir(dirname(cwd), { recursive: true });
  git(['worktree', 'add', '-q', '-b', branch, cwd, 'main'], base);
  await t.db`UPDATE agent_runs SET status = 'succeeded', finished_at = now(), cwd = ${cwd}, branch = ${branch}, repo_id = ${over.repoId ?? null} WHERE id = ${run.id}`;
  await writeFile(join(cwd, `feature-${label}.ts`), 'export {};\n');
  git(['add', '.'], cwd);
  git(['commit', '-q', '-m', `feature ${label}`], cwd);
  return { cwd, branch, sha: git(['rev-parse', 'HEAD'], cwd) };
}

async function taskWorktree(over: Partial<Task> = {}, base = repo): Promise<{ task: Task; cwd: string; branch: string; sha: string }> {
  const n = nextTask++;
  const task = { id: crypto.randomUUID(), number: n, title: `Task ${n}`, description: '', status: 'todo', orgId, projectId, repoId: null, ...over } as unknown as Task;
  tasks.set(task.id, task);
  const wt = await leftoverWorktree({ taskId: task.id, projectId: task.projectId, ...(task.repoId ? { repoId: task.repoId } : {}), base, branch: `hive/task-${n}` }, String(n));
  return { task, ...wt };
}

async function merged(branch: string, sha: string, over: { repo?: string; merged?: boolean; number?: number } = {}): Promise<void> {
  const number = over.number ?? 42;
  const repo = over.repo ?? 'acme/shop';
  await t.bus.emit('integration.event', {
    orgId,
    app: 'github',
    event: 'pull_request.closed',
    payload: {
      action: 'closed',
      repo,
      pull_request: { number, title: 'x', html_url: `https://github.com/${repo}/pull/${number}`, state: 'closed', merged: over.merged ?? true, head: { ref: branch, sha }, base: { ref: 'main' } },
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
  t.services.provide('chatTasks', fakeTasks);
  t.services.provide('agentTasks', fakeTasks);
  owner = await t.login('owner@example.com', 'Olivia Owner');
  member = await t.login('john@example.com', 'John Member');
  const project = await api<{ project: { id: string; orgId: string } }>('POST', '/api/projects', owner.token, {
    name: 'Shop',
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

describe('cleanup of the worktrees earlier server runs left, after a merged PR', () => {
  it('asks by default; the runner removes it and the branch stays', async () => {
    expect((await listing()).onMerge).toBe('ask');
    const { cwd, branch, sha } = await taskWorktree();
    await merged(branch, sha);
    expect(existsSync(cwd)).toBe(true);
    const list = await listing();
    const pending = list.cleanups.find((c) => c.branch === branch)!;
    expect(pending).toMatchObject({ status: 'pending', repo: 'acme/shop', pullNumber: 42, blockers: [], canDecide: true, automatic: false, projectName: 'Shop' });
    expect(pending.taskTitle).toMatch(/^Task/);
    expect(notifications.some((n) => n.users.includes(owner.user.id) && n.notification.link === '/settings?tab=agents-worktrees')).toBe(true);

    expect((await listing(member.token)).cleanups.some((c) => c.id === pending.id)).toBe(false);
    expect((await api('POST', `/api/agents/worktree-cleanups/${pending.id}/remove`, member.token)).status).toBe(404);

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

  it('"Keep" keeps the worktree', async () => {
    const { cwd, branch, sha } = await taskWorktree();
    await merged(branch, sha);
    const pending = (await listing()).cleanups.find((c) => c.branch === branch)!;
    const kept = await api<{ cleanup: WorktreeCleanup }>('POST', `/api/agents/worktree-cleanups/${pending.id}/keep`, owner.token);
    expect(kept.body.cleanup.status).toBe('kept');
    expect(existsSync(cwd)).toBe(true);
    notifications.length = 0;
    await merged(branch, sha);
    expect((await listing()).cleanups.filter((c) => c.branch === branch).map((c) => c.status)).toEqual(['kept']);
    expect(notifications).toHaveLength(0);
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

      const ahead = await taskWorktree();
      const prHead = ahead.sha;
      await writeFile(join(ahead.cwd, 'more.ts'), 'export {};\n');
      git(['add', '.'], ahead.cwd);
      git(['commit', '-q', '-m', 'more'], ahead.cwd);
      await merged(ahead.branch, prHead);
      expect(existsSync(ahead.cwd)).toBe(true);
      expect((await listing()).cleanups.find((c) => c.branch === ahead.branch)).toMatchObject({ status: 'pending', blockers: ['unmerged_commits'] });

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

describe('worktree cleanup with project repositories (D36)', () => {
  let platformId: string;
  let paymentsDir: string;
  let payments: ProjectRepo;

  beforeAll(async () => {
    paymentsDir = join(root, 'payments');
    await mkdir(paymentsDir, { recursive: true });
    git(['init', '-q', '-b', 'main'], paymentsDir);
    await writeFile(join(paymentsDir, 'pay.txt'), 'pay\n');
    git(['add', '.'], paymentsDir);
    git(['commit', '-q', '-m', 'init'], paymentsDir);
    const p = await api<{ project: { id: string } }>('POST', '/api/projects', owner.token, { name: 'Platform' });
    platformId = p.body.project.id;
    const r = await api<{ repos: ProjectRepo[] }>('POST', `/api/projects/${platformId}/repos`, owner.token, {
      name: 'payments',
      slug: 'payments',
      role: 'service',
      sourceKind: 'path',
      source: paymentsDir,
      githubRepo: 'acme/payments',
    });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    payments = r.body.repos.find((x) => x.slug === 'payments')!;
  });

  it('matches a task worktree by its repository, not the project settings', async () => {
    const { cwd, branch, sha } = await taskWorktree({ projectId: platformId, repoId: payments.id }, paymentsDir);
    expect(git(['rev-parse', '--git-common-dir'], cwd)).toBe(join(paymentsDir, '.git'));
    await merged(branch, sha, { repo: 'acme/shop' });
    expect((await listing()).cleanups.some((c) => c.branch === branch)).toBe(false);
    await merged(branch, sha, { repo: 'acme/payments' });
    const pending = (await listing()).cleanups.find((c) => c.branch === branch)!;
    expect(pending).toMatchObject({ status: 'pending', repo: 'acme/payments', repoId: payments.id, projectName: 'Platform', blockers: [] });
    const removed = await api<{ cleanup: WorktreeCleanup }>('POST', `/api/agents/worktree-cleanups/${pending.id}/remove`, owner.token);
    expect(removed.status, JSON.stringify(removed.body)).toBe(200);
    expect(existsSync(cwd)).toBe(false);
    expect(git(['rev-parse', branch], paymentsDir)).toBe(sha);
  });

  it('also cleans up the worktree of a repository run without a task (hive/run-…)', async () => {
    const { cwd, branch, sha } = await leftoverWorktree({ projectId: platformId, repoId: payments.id, base: paymentsDir, branch: 'hive/run-0a1b2c3d' }, 'run');
    await setMode('auto');
    try {
      await merged(branch, sha, { repo: 'acme/payments' });
    } finally {
      await setMode('ask');
    }
    expect((await listing()).cleanups.find((c) => c.branch === branch)).toMatchObject({ status: 'removed', automatic: true, taskId: null });
    expect(existsSync(cwd)).toBe(false);
    expect(git(['rev-parse', branch], paymentsDir)).toBe(sha);
  });
});

describe('WorkspaceManager.removeAgentWorktree', () => {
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
      const info = { cwd: join(dataDir, 'workspaces', 'users', owner, '44444444-4444-4444-4444-444444444444') };
      await mkdir(dirname(info.cwd), { recursive: true });
      git(['clone', '-q', base, info.cwd], dataDir);
      git(['checkout', '-q', '-b', 'hive/task-5'], info.cwd);
      expect(ws.isAgentWorktree(info.cwd)).toBe(true);
      await writeFile(join(info.cwd, 'b.txt'), 'b\n');
      git(['add', '.'], info.cwd);
      git(['commit', '-q', '-m', 'b'], info.cwd);
      const sha = git(['rev-parse', 'HEAD'], info.cwd);
      await ws.removeAgentWorktree({ cwd: info.cwd, project, branch: 'hive/task-5' });
      expect(existsSync(info.cwd)).toBe(false);
      expect(git(['rev-parse', 'hive/task-5'], base)).toBe(sha);

      expect(ws.isAgentWorktree(join(dataDir, 'workspaces', 'agents', 'x'))).toBe(false);
      expect(ws.isAgentWorktree(join(dataDir, 'workspaces', 'runs'))).toBe(false);
      expect(ws.isAgentWorktree(join(dataDir, 'workspaces', 'runs', 'abc'))).toBe(true);
      expect(ws.isAgentWorktree(join(dataDir, 'workspaces', 'users', 'u1', 'runs', 'abc'))).toBe(true);
      expect(ws.isAgentWorktree(join(dataDir, 'workspaces', 'users', 'u1', 'abc', 'x'))).toBe(false);
      expect(ws.isAgentWorktree(base)).toBe(false);
      await expect(ws.removeAgentWorktree({ cwd: base, project, branch: null })).rejects.toThrow();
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
