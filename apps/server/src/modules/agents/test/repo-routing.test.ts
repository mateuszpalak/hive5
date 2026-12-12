import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import {
  decisionChoiceOptions,
  type Actor,
  type AuthTokenResponse,
  type ChatDecisionsService,
  type Decision,
  type ProjectRepo,
  type RequestDecisionInput,
  type Task,
  type TaskBoard,
  type TasksService,
  type UpdateTaskInput,
} from '@hive/contracts';
import { createTestApp, type TestApp } from '../../../../test/helpers.ts';
import { fakeState, writeFakePlugins } from '../../../../test/fake-provider.ts';
import { buildSystemPrompt, type PromptInput } from '../prompt.ts';
import { repoChoiceOptions, repoFromAnswer } from '../repo-routing.ts';
import type { AgentDetails, AgentRunDetails } from '../types.ts';
import { projectRepoSource, runBranchName, WorkspaceManager } from '../workspace.ts';

const git = (args: string[], cwd: string) =>
  execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_AUTHOR_NAME: 't', GIT_AUTHOR_EMAIL: 't@t', GIT_COMMITTER_NAME: 't', GIT_COMMITTER_EMAIL: 't@t' } }).trim();

async function gitRepo(dir: string, file: string): Promise<string> {
  await mkdir(dir, { recursive: true });
  git(['init', '-q', '-b', 'main'], dir);
  await writeFile(join(dir, file), file);
  git(['add', '.'], dir);
  git(['commit', '-qm', 'init'], dir);
  return dir;
}

const repoRow = (over: Partial<ProjectRepo>): ProjectRepo => ({
  id: crypto.randomUUID(),
  orgId: 'o',
  projectId: '22222222-2222-2222-2222-222222222222',
  slug: 'r',
  name: 'r',
  role: 'service',
  description: '',
  sourceKind: 'url',
  source: 'file:///dev/null',
  githubRepo: null,
  defaultBranch: null,
  primary: false,
  position: 0,
  createdAt: '',
  updatedAt: '',
  ...over,
});

describe('decision card for the repository', () => {
  const repos = ['gateway', 'payments', 'orders', 'web', 'libs', 'infra', 'docs'].map((slug) => repoRow({ slug, name: slug, description: `${slug} description` }));

  it('offers at most six lettered repositories and free text for the rest', () => {
    const { options, allowFreeText } = repoChoiceOptions(repos);
    expect(options).toHaveLength(6);
    expect(options[0]).toEqual({ label: 'gateway (gateway)', description: 'service: gateway description' });
    expect(allowFreeText).toBe(true);
    expect(repoChoiceOptions(repos.slice(0, 2)).allowFreeText).toBe(false);
  });

  it('maps a lettered answer or a typed slug to a repository, nothing else', () => {
    const answered = (key: 'A' | 'B' | null, text: string | null): Pick<Decision, 'status' | 'answer'> => ({
      status: 'answered',
      answer: { key, label: null, text, answeredBy: { id: 'u', name: 'Ala' }, answeredAt: '' },
    });
    expect(repoFromAnswer(repos, answered('B', null))?.slug).toBe('payments');
    expect(repoFromAnswer(repos, answered(null, ' docs '))?.slug).toBe('docs');
    expect(repoFromAnswer(repos, answered(null, 'unknown'))).toBeNull();
    expect(repoFromAnswer(repos, { status: 'expired', answer: null })).toBeNull();
  });
});

describe('per-repository workspaces', () => {
  let root: string;
  let gateway: string;
  let payments: string;
  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), 'hive-repo-ws-'));
    gateway = await gitRepo(join(root, 'gateway'), 'gateway.txt');
    payments = await gitRepo(join(root, 'payments'), 'payments.txt');
  });
  afterAll(() => rm(root, { recursive: true, force: true }));
  const project = { id: '22222222-2222-2222-2222-222222222222', settings: {} };

  it('derives sources of project repositories', () => {
    expect(projectRepoSource({ sourceKind: 'github', source: 'acme/web' })).toEqual({ kind: 'url', url: 'https://github.com/acme/web.git' });
    expect(projectRepoSource({ sourceKind: 'path', source: '/srv/x' })).toEqual({ kind: 'path', path: '/srv/x' });
    expect(projectRepoSource({ sourceKind: 'path', source: 'rel' })).toBeNull();
    expect(projectRepoSource({ sourceKind: 'url', source: 'ftp://x' })).toBeNull();
    expect(runBranchName('abcdef12-3456')).toBe('hive/run-abcdef12');
  });

  it('clones each repository into repos/<repoId> and refuses a worktree made from another repository', async () => {
    const ws = new WorkspaceManager({ dataDir: join(root, 'data') });
    const a = repoRow({ slug: 'gateway', source: `file://${gateway}` });
    const b = repoRow({ slug: 'payments', source: `file://${payments}`, defaultBranch: 'main' });
    const task = { id: '11111111-1111-1111-1111-111111111111', number: 5 };
    const info = await ws.forTask({ task, project, repo: b });
    expect(info).toMatchObject({ kind: 'worktree', branch: 'hive/task-5', cwd: join(root, 'data', 'workspaces', task.id) });
    expect(existsSync(join(info.cwd, 'payments.txt'))).toBe(true);
    expect(existsSync(join(root, 'data', 'repos', b.id, '.git'))).toBe(true);
    expect((await ws.forTask({ task, project, repo: b })).cwd).toBe(info.cwd);
    await expect(ws.forTask({ task, project, repo: a })).rejects.toThrow(/different repository/);
  });

  it('gives a run without a task its own worktree of the chosen repository', async () => {
    const ws = new WorkspaceManager({ dataDir: join(root, 'data2') });
    const a = repoRow({ slug: 'gateway', source: `file://${gateway}` });
    const runId = '33333333-3333-3333-3333-333333333333';
    const info = await ws.forRun({ runId, project, repo: a });
    expect(info).toMatchObject({ kind: 'worktree', branch: 'hive/run-33333333', cwd: join(root, 'data2', 'workspaces', 'runs', runId) });
    expect(await readFile(join(info.cwd, 'gateway.txt'), 'utf8')).toBe('gateway.txt');
  });

  it('reuses the clone made before D36 (repos/<projectId>) only for the repository it was cloned from', async () => {
    const dataDir = join(root, 'data3');
    const legacy = new WorkspaceManager({ dataDir });
    await legacy.repoFor({ id: project.id, settings: { repoUrl: `file://${gateway}` } });
    const ws = new WorkspaceManager({ dataDir });
    const same = repoRow({ source: `file://${gateway}` });
    expect(await ws.repoForRepo(same)).toBe(join(dataDir, 'repos', project.id));
    const other = repoRow({ source: `file://${payments}` });
    expect(await ws.repoForRepo(other)).toBe(join(dataDir, 'repos', other.id));
  });
});

describe('repository map in the system prompt', () => {
  const base = (over: Partial<PromptInput>): PromptInput => ({
    agent: { name: 'Dev', role: '', description: '', persona: '', traits: [], instructions: '', permissions: 'full' },
    user: null,
    org: null,
    project: { name: 'Platform', githubRepo: 'acme/gateway' },
    guidelines: '',
    userMemories: [],
    agentMemories: [],
    context: {},
    skills: [],
    tools: [],
    workspace: { cwd: '/w', kind: 'scratch' },
    ...over,
  });
  const gw = repoRow({ slug: 'gateway', name: 'Gateway', githubRepo: 'acme/gateway', description: 'API for customers' });
  const pay = repoRow({ slug: 'payments', name: 'Payments', role: 'service', defaultBranch: 'develop' });

  it('lists every repository, marks the one the run works in and says one task = one repository', () => {
    const p = buildSystemPrompt(base({ repos: [gw, pay], workspace: { cwd: '/w', kind: 'worktree', branch: 'hive/task-1', repoId: pay.id } }));
    expect(p).toContain('Project: **Platform**\n');
    expect(p).toContain('`gateway` (service) Gateway, GitHub acme/gateway: API for customers');
    expect(p).toContain('`payments` (service) Payments, branch develop **(you work here)**');
    expect(p).toContain('git worktree of the **Payments** (`payments`) repository');
    expect(p).toContain('One task = one repository');
  });

  it('keeps the small project prompt as before', () => {
    const p = buildSystemPrompt(base({ repos: [gw], workspace: { cwd: '/w', kind: 'worktree', branch: 'b', repoId: gw.id } }));
    expect(p).not.toContain('Project repositories');
    expect(buildSystemPrompt(base({}))).toContain('Project: **Platform** (repository acme/gateway)');
  });
});

describe('repository routing of server runs', () => {
  let t: TestApp;
  let owner: AuthTokenResponse;
  let pluginsDir: string;
  let root: string;
  let projectId: string;
  let repos: ProjectRepo[];
  let agent: AgentDetails;
  let answerKey: 'A' | 'B' | null = 'B';
  const requests: RequestDecisionInput[] = [];
  const updates: { taskId: string; patch: UpdateTaskInput; actor: Actor }[] = [];
  const tasks = new Map<string, Task>();
  let boardDefaults: string[] = [];
  const channels = new Map<string, { id: string; orgId: string; kind: 'public' | 'dm' | 'group_dm'; projectId: string | null }>();

  const pending = (input: RequestDecisionInput): Decision => ({
    id: crypto.randomUUID(),
    orgId: input.orgId,
    status: 'pending',
    question: input.question,
    options: decisionChoiceOptions(input.options),
    allowFreeText: input.allowFreeText,
    context: input.context ?? null,
    channelId: 'c',
    messageId: null,
    link: null,
    addressedTo: null,
    askedBy: { kind: 'agent', id: input.asker.id, name: 'Dev' },
    via: 'agent',
    expiresAt: input.expiresAt.toISOString(),
    createdAt: new Date().toISOString(),
    answer: null,
  });
  const decisions: ChatDecisionsService = {
    request: async (input) => (requests.push(input), pending(input)),
    get: async () => null,
    wait: async (id) => {
      const d = pending(requests.at(-1)!);
      return answerKey ? { ...d, id, status: 'answered', answer: { key: answerKey, label: null, text: null, answeredBy: { id: 'u', name: 'Ala' }, answeredAt: '' } } : { ...d, id, status: 'expired' };
    },
    cancel: async () => {},
  };
  const fakeTasks = {
    getTask: async (id: string) => tasks.get(id) ?? null,
    listBoards: async (pid: string) => [{ id: 'board', projectId: pid, defaultRepoIds: boardDefaults } as unknown as TaskBoard],
    updateTask: async (taskId: string, patch: UpdateTaskInput, actor: Actor) => {
      updates.push({ taskId, patch, actor });
      const next = { ...tasks.get(taskId)!, ...patch } as Task;
      tasks.set(taskId, next);
      return next;
    },
  } as unknown as TasksService;

  const api = async <T>(method: string, url: string, payload?: unknown): Promise<{ status: number; body: T }> => {
    const res = await t.app.inject({ method: method as 'GET', url, headers: t.bearer(owner.token), ...(payload !== undefined ? { payload: payload as object } : {}) });
    return { status: res.statusCode, body: (res.body ? res.json() : undefined) as T };
  };
  const newTask = (over: Partial<Task> = {}): Task => {
    const task = {
      id: crypto.randomUUID(),
      orgId: agent.orgId,
      projectId,
      boardId: 'board',
      repoId: null,
      number: tasks.size + 1,
      title: 'Fix payments',
      description: '',
      status: 'todo',
      context: {},
    } as unknown as Task;
    tasks.set(task.id, { ...task, ...over });
    return tasks.get(task.id)!;
  };
  const run = async (body: Record<string, unknown>) => {
    const started = await api<{ run: AgentRunDetails }>('POST', `/api/agents/${agent.id}/runs`, { prompt: 'Do it', ...body });
    expect(started.status, JSON.stringify(started.body)).toBe(201);
    const handle = (t.services.agents as unknown as { getHandle(id: string): { done: Promise<unknown> } | null }).getHandle(started.body.run.id);
    await handle?.done;
    return (await api<{ run: AgentRunDetails }>('GET', `/api/agents/runs/${started.body.run.id}`)).body.run;
  };
  const originOf = (cwd: string) => git(['remote', 'get-url', 'origin'], cwd);
  const runFromChannel = async (kind: 'public' | 'dm' | 'group_dm', pid: string) => {
    const channel = { id: crypto.randomUUID(), orgId: agent.orgId, kind, projectId: pid };
    channels.set(channel.id, channel);
    const handle = await t.services.agents.runAgent(agent.id, { prompt: 'What is in the repo?', actingUserId: owner.user.id, context: { channelId: channel.id, projectId: pid } });
    await handle.done;
    const detail = (await api<{ run: AgentRunDetails; noRepository?: boolean }>('GET', `/api/agents/runs/${handle.runId}`)).body;
    return { ...detail.run, noRepository: detail.noRepository };
  };
  const singleRepoProject = async (): Promise<{ id: string; repo: ProjectRepo }> => {
    const p = await api<{ project: { id: string } }>('POST', '/api/projects', { name: `Shop ${crypto.randomUUID().slice(0, 6)}` });
    const r = await api<{ repos: ProjectRepo[] }>('POST', `/api/projects/${p.body.project.id}/repos`, { name: 'shop', slug: 'shop', role: 'service', sourceKind: 'url', source: `file://${shopDir}` });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    return { id: p.body.project.id, repo: r.body.repos[0]! };
  };
  let shopDir: string;

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), 'hive-repo-route-'));
    const gateway = await gitRepo(join(root, 'gateway'), 'gateway.txt');
    const payments = await gitRepo(join(root, 'payments'), 'payments.txt');
    shopDir = await gitRepo(join(root, 'shop'), 'shop.txt');
    pluginsDir = await writeFakePlugins();
    t = await createTestApp({ modules: ['agents'], env: { HIVE_PLUGINS_DIR: pluginsDir } });
    t.services.provide('tasks', fakeTasks);
    t.services.provide('chatTasks', fakeTasks);
    t.services.provide('agentTasks', fakeTasks);
    t.services.provide('chat', { decisions, getChannel: async (id: string) => channels.get(id) ?? null } as never);
    owner = await t.login('owner@example.com', 'Ola');
    const p = await api<{ project: { id: string } }>('POST', '/api/projects', { name: 'Platform' });
    projectId = p.body.project.id;
    for (const [slug, dir] of [
      ['gateway', gateway],
      ['payments', payments],
    ] as const) {
      const r = await api<{ repos: ProjectRepo[] }>('POST', `/api/projects/${projectId}/repos`, { name: slug, slug, role: 'service', sourceKind: 'url', source: `file://${dir}` });
      expect(r.status, JSON.stringify(r.body)).toBe(201);
      repos = r.body.repos;
    }
    const a = await api<{ agent: AgentDetails }>('POST', '/api/agents', { name: 'Dev', role: 'dev', permissions: 'full' });
    agent = a.body.agent;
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
    requests.length = 0;
    updates.length = 0;
    boardDefaults = [];
    answerKey = 'B';
  });
  const repo = (slug: string) => repos.find((r) => r.slug === slug)!;

  it('asks a person when the repository is ambiguous, works in the chosen one and saves it on the task', async () => {
    const task = newTask();
    const done = await run({ taskId: task.id, projectId });
    expect(done.status).toBe('succeeded');
    expect(requests).toHaveLength(1);
    expect(requests[0]).toMatchObject({ asker: { kind: 'agent', id: agent.id, onBehalfOf: owner.user.id }, addressee: null, channelId: null });
    expect(requests[0]!.options.map((o) => o.label)).toEqual(['gateway (gateway)', 'payments (payments)']);
    const chosen = repo('payments');
    expect(done.cwd).toBe(join(t.config.dataDir, 'workspaces', task.id));
    expect(existsSync(join(done.cwd!, 'payments.txt'))).toBe(true);
    expect(originOf(done.cwd!)).toContain('payments');
    expect(updates).toEqual([{ taskId: task.id, patch: { repoId: chosen.id }, actor: { kind: 'agent', id: agent.id } }]);
    const session = fakeState().sessions.at(-1) as { systemPrompt?: string };
    expect(session.systemPrompt).toContain('**(you work here)**');

    const again = await run({ taskId: task.id, projectId });
    expect(again.cwd).toBe(done.cwd);
    expect(requests).toHaveLength(1);
  });

  it('follows the run, the task and the board without asking', async () => {
    const viaBoard = newTask();
    boardDefaults = [repo('gateway').id];
    const b = await run({ taskId: viaBoard.id });
    expect(existsSync(join(b.cwd!, 'gateway.txt'))).toBe(true);

    const viaTask = newTask({ repoId: repo('payments').id });
    const tsk = await run({ taskId: viaTask.id });
    expect(existsSync(join(tsk.cwd!, 'payments.txt'))).toBe(true);

    const r = await run({ repoId: repo('gateway').id });
    expect(r.cwd).toBe(join(t.config.dataDir, 'workspaces', 'runs', r.id));
    expect(existsSync(join(r.cwd!, 'gateway.txt'))).toBe(true);
    expect(requests).toHaveLength(0);
    expect(updates).toHaveLength(0);
  });

  it('never guesses: without an answer the run stays in the agent directory', async () => {
    answerKey = null;
    const task = newTask();
    const done = await run({ taskId: task.id });
    expect(requests).toHaveLength(1);
    expect(done.cwd).toBe(join(t.config.dataDir, 'workspaces', 'agents', agent.id));
    expect(updates).toHaveLength(0);
  });

  it('refuses a run repository of another project or organization', async () => {
    const other = await api<{ project: { id: string } }>('POST', '/api/projects', { name: 'Other' });
    expect((await api('POST', `/api/agents/${agent.id}/runs`, { prompt: 'x', repoId: repo('gateway').id, projectId: other.body.project.id })).status).toBe(400);
    expect((await api('POST', `/api/agents/${agent.id}/runs`, { prompt: 'x', repoId: crypto.randomUUID() })).status).toBe(400);
  });

  it('gives a project channel run the project only repository in its own worktree (D102)', async () => {
    const shop = await singleRepoProject();
    const done = await runFromChannel('public', shop.id);
    expect(done.status).toBe('succeeded');
    expect(done.cwd).toBe(join(t.config.dataDir, 'workspaces', 'runs', done.id));
    expect(done.branch).toBe(`hive/run-${done.id.slice(0, 8)}`);
    expect(existsSync(join(done.cwd!, 'shop.txt'))).toBe(true);
    expect(done.noRepository).toBe(false);
    expect(requests).toHaveLength(0);
    const session = fakeState().sessions.at(-1) as { systemPrompt?: string };
    expect(session.systemPrompt).toContain('git worktree of the **shop** (`shop`) repository');
    expect(session.systemPrompt).not.toContain('No repository:');
  });

  it('does not guess or ask for a project channel run in a project with several repositories (D102)', async () => {
    const done = await runFromChannel('public', projectId);
    expect(done.status).toBe('succeeded');
    expect(requests).toHaveLength(0);
    expect(done.cwd).toBe(join(t.config.dataDir, 'workspaces', 'agents', agent.id));
    expect(done.branch).toBeNull();
    expect(done.noRepository).toBe(true);
    const session = fakeState().sessions.at(-1) as { systemPrompt?: string };
    expect(session.systemPrompt).toContain('the repository chip in the message composer');
  });

  it('never gives a DM or a group DM run a repository by the project (D102)', async () => {
    const shop = await singleRepoProject();
    for (const kind of ['dm', 'group_dm'] as const) {
      const done = await runFromChannel(kind, shop.id);
      expect(done.cwd).toBe(join(t.config.dataDir, 'workspaces', 'agents', agent.id));
      expect(done.branch).toBeNull();
    }
    expect(requests).toHaveLength(0);
  });
});
