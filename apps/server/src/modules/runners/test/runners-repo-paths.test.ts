import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import WebSocket from 'ws';
import {
  decisionChoiceOptions,
  type Actor,
  type AgentDetails,
  type AgentRunDetails,
  type AuthTokenResponse,
  type ChatDecisionsService,
  type Decision,
  type ProjectRepo,
  type RegisterDeviceResponse,
  type RequestDecisionInput,
  type RunnerServerMessage,
  type Task,
  type TaskBoard,
  type TasksService,
  type UpdateTaskInput,
} from '@hive/contracts';
import { createTestApp, type TestApp } from '../../../../test/helpers.ts';
import { fakeState, writeFakePlugins } from '../../../../test/fake-provider.ts';

/**
 * PLQ-455 (D36): device runs get the routed repository (`RunnerJob.repo`). The device maps it to a
 * local path; the server never sends a non-primary repository to a device that only knows the
 * per-project path, and a run with only a project of several repositories does not pick one.
 */

let t: TestApp;
let base: string;
let owner: AuthTokenResponse;
let pluginsDir: string;
let catalogDir: string;
let single: { projectId: string; repo: ProjectRepo };
let platform: { projectId: string; repos: ProjectRepo[] };
let answerKey: 'A' | 'B' | null = 'B';
const requests: RequestDecisionInput[] = [];
const updates: { taskId: string; patch: UpdateTaskInput; actor: Actor }[] = [];
const tasks = new Map<string, Task>();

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
  listBoards: async (pid: string) => [{ id: 'board', projectId: pid, defaultRepoIds: [] } as unknown as TaskBoard],
  updateTask: async (taskId: string, patch: UpdateTaskInput, actor: Actor) => {
    updates.push({ taskId, patch, actor });
    const next = { ...tasks.get(taskId)!, ...patch } as Task;
    tasks.set(taskId, next);
    return next;
  },
} as unknown as TasksService;

async function api<T = unknown>(method: string, url: string, payload?: unknown): Promise<{ status: number; body: T }> {
  const res = await t.app.inject({ method: method as 'GET', url, headers: t.bearer(owner.token), ...(payload !== undefined ? { payload: payload as object } : {}) });
  return { status: res.statusCode, body: (res.body ? res.json() : undefined) as T };
}

async function waitFor<T>(fn: () => Promise<T | null | undefined | false> | T | null | undefined | false, timeoutMs = 5000): Promise<T> {
  const until = Date.now() + timeoutMs;
  for (;;) {
    const v = await fn();
    if (v) return v;
    if (Date.now() > until) throw new Error('timeout');
    await new Promise((r) => setTimeout(r, 20));
  }
}

class Device {
  readonly messages: RunnerServerMessage[] = [];
  ws!: WebSocket;
  async connect(token: string, features: string[]): Promise<void> {
    this.ws = new WebSocket(`${base.replace('http', 'ws')}/ws/runner`, { headers: { authorization: `Bearer ${token}` } });
    this.ws.on('message', (raw) => this.messages.push(JSON.parse(raw.toString()) as RunnerServerMessage));
    await new Promise<void>((resolve, reject) => {
      this.ws.once('open', () => resolve());
      this.ws.once('error', reject);
    });
    this.ws.send(JSON.stringify({ t: 'hello', runnerVersion: '0.2.0', os: 'linux', protocol: 2, features, activeRuns: [] }));
    await waitFor(() => this.messages.find((m) => m.t === 'hello'));
  }
  start(runId: string) {
    return waitFor(() => this.messages.find((m): m is Extract<RunnerServerMessage, { t: 'run.start' }> => m.t === 'run.start' && m.job.runId === runId));
  }
  async close(): Promise<void> {
    if (this.ws.readyState === WebSocket.CLOSED) return;
    await new Promise<void>((resolve) => {
      this.ws.once('close', () => resolve());
      this.ws.close();
    });
  }
}

async function deviceAgent(features: string[]): Promise<{ agent: AgentDetails; device: Device }> {
  const reg = (await api<RegisterDeviceResponse>('POST', '/api/runners/devices', { name: `Dev ${Math.random().toString(36).slice(2, 6)}`, os: 'linux' })).body;
  const agent = (await api<{ agent: AgentDetails }>('POST', '/api/agents', { name: 'Zdalny', runnerTarget: `device:${reg.device.id}`, permissions: 'full' })).body.agent;
  const device = new Device();
  await device.connect(reg.token, features);
  return { agent, device };
}

async function startRun(agent: AgentDetails, body: Record<string, unknown>): Promise<string> {
  const started = await api<{ run: AgentRunDetails }>('POST', `/api/agents/${agent.id}/runs`, { prompt: 'Zrób to', ...body });
  expect(started.status, JSON.stringify(started.body)).toBe(201);
  return started.body.run.id;
}

const runOf = async (runId: string) => (await api<{ run: AgentRunDetails }>('GET', `/api/agents/runs/${runId}`)).body.run;

async function project(name: string, slugs: string[]): Promise<{ projectId: string; repos: ProjectRepo[] }> {
  const projectId = (await api<{ project: { id: string } }>('POST', '/api/projects', { name })).body.project.id;
  let repos: ProjectRepo[] = [];
  for (const slug of slugs) {
    const r = await api<{ repos: ProjectRepo[] }>('POST', `/api/projects/${projectId}/repos`, { name: slug, slug, role: 'service', sourceKind: 'github', source: `acme/${slug}` });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    repos = r.body.repos;
  }
  return { projectId, repos };
}

function newTask(projectId: string, orgId: string, over: Partial<Task> = {}): Task {
  const task = {
    id: crypto.randomUUID(),
    orgId,
    projectId,
    boardId: 'board',
    repoId: null,
    number: tasks.size + 1,
    title: 'Napraw płatności',
    description: '',
    status: 'todo',
    context: {},
    ...over,
  } as unknown as Task;
  tasks.set(task.id, task);
  return task;
}

beforeAll(async () => {
  pluginsDir = await writeFakePlugins();
  catalogDir = await mkdtemp(join(tmpdir(), 'hive-repo-paths-catalog-'));
  t = await createTestApp({ modules: ['agents', 'runners'], env: { HIVE_PLUGINS_DIR: pluginsDir, HIVE_CATALOG_DIR: catalogDir } });
  t.services.provide('tasks', fakeTasks);
  t.services.provide('chat', { decisions } as never);
  await t.app.listen({ host: '127.0.0.1', port: 0 });
  const addr = t.app.server.address();
  base = `http://127.0.0.1:${typeof addr === 'object' && addr ? addr.port : 0}`;
  owner = await t.login('ewa@example.com', 'Ewa');
  fakeState().connected = true;
  const s = await project('Sklep', ['sklep']);
  single = { projectId: s.projectId, repo: s.repos[0]! };
  platform = await project('Platforma', ['gateway', 'payments']);
});

afterAll(async () => {
  await t?.close();
  await rm(pluginsDir, { recursive: true, force: true });
  await rm(catalogDir, { recursive: true, force: true });
});

beforeEach(() => {
  requests.length = 0;
  updates.length = 0;
  answerKey = 'B';
});

const NEW_DEVICE = ['seq', 'resume', 'approvals', 'steer', 'repo_paths'];
const repoOf = (slug: string) => platform.repos.find((r) => r.slug === slug)!;

describe('device runs: repository routing (PLQ-455)', () => {
  it('sends the project only repository with the job', async () => {
    const { agent, device } = await deviceAgent(NEW_DEVICE);
    const runId = await startRun(agent, { projectId: single.projectId });
    const { job } = await device.start(runId);
    expect(job.project).toMatchObject({ id: single.projectId });
    expect(job.repo).toEqual({ id: single.repo.id, projectId: single.projectId, slug: 'sklep', name: 'sklep', githubRepo: 'acme/sklep', defaultBranch: null, primary: true });
    expect(job.workspace).toBe('task_worktree');
    expect(job.systemPrompt).toContain('lokalne repozytorium sklep (sklep) na urządzeniu');
    await device.close();
  });

  it('sends the task repository, also a non-primary one', async () => {
    const { agent, device } = await deviceAgent(NEW_DEVICE);
    const task = newTask(platform.projectId, agent.orgId, { repoId: repoOf('payments').id });
    const runId = await startRun(agent, { taskId: task.id, projectId: platform.projectId });
    const { job } = await device.start(runId);
    expect(job.repo).toMatchObject({ id: repoOf('payments').id, slug: 'payments', primary: false });
    expect(job.systemPrompt).toContain('**(tu pracujesz)**');
    expect(requests).toHaveLength(0);
    await device.close();
  });

  it('asks a person when the task repository is ambiguous and saves the answer on the task', async () => {
    const { agent, device } = await deviceAgent(NEW_DEVICE);
    const task = newTask(platform.projectId, agent.orgId);
    const runId = await startRun(agent, { taskId: task.id, projectId: platform.projectId });
    const { job } = await device.start(runId);
    expect(requests).toHaveLength(1);
    expect(job.repo).toMatchObject({ id: repoOf('payments').id });
    expect(updates).toEqual([{ taskId: task.id, patch: { repoId: repoOf('payments').id }, actor: { kind: 'agent', id: agent.id } }]);
    await device.close();
  });

  it('works in the agent directory when nobody chooses or the run names only a project of several repositories', async () => {
    const { agent, device } = await deviceAgent(NEW_DEVICE);
    answerKey = null;
    const task = newTask(platform.projectId, agent.orgId);
    const unanswered = await startRun(agent, { taskId: task.id, projectId: platform.projectId });
    const a = (await device.start(unanswered)).job;
    expect(a).toMatchObject({ project: null, projectId: null, workspace: 'none' });
    expect(a.repo).toBeUndefined();
    expect(updates).toHaveLength(0);

    const projectOnly = await startRun(agent, { projectId: platform.projectId });
    const b = (await device.start(projectOnly)).job;
    expect(b).toMatchObject({ project: null, projectId: null, workspace: 'none' });
    expect(b.repo).toBeUndefined();
    expect(requests).toHaveLength(1);
    await device.close();
  });

  it('refuses a non-primary repository on a device before PLQ-455, the primary one still goes there', async () => {
    const { agent, device } = await deviceAgent(['seq', 'resume', 'approvals', 'steer']);
    const task = newTask(platform.projectId, agent.orgId, { repoId: repoOf('payments').id });
    const refused = await startRun(agent, { taskId: task.id, projectId: platform.projectId });
    const run = await waitFor(async () => {
      const r = await runOf(refused);
      return r.status === 'failed' ? r : null;
    });
    expect(run.error).toContain('nie zna ścieżek repozytoriów');
    expect(device.messages.some((m) => m.t === 'run.start' && m.job.runId === refused)).toBe(false);

    const primary = newTask(platform.projectId, agent.orgId, { repoId: repoOf('gateway').id });
    const ok = await startRun(agent, { taskId: primary.id, projectId: platform.projectId });
    expect((await device.start(ok)).job.repo).toMatchObject({ slug: 'gateway', primary: true });
    await device.close();
  });
});
