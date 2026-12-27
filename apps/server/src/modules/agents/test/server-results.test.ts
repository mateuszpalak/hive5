import { cp, mkdir, mkdtemp, realpath, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type AuthTokenResponse, type Id, type ResultReview, type Task, type TasksService } from '@hive/contracts';
import { installFakeDevices } from '../../../../test/fake-device.ts';
import { fakeState, writeFakePlugins } from '../../../../test/fake-provider.ts';
import { createTestApp, type TestApp } from '../../../../test/helpers.ts';
import type { AgentDetails, AgentRunDetails } from '../types.ts';
import { reviewMirrorDir } from '../workspace-git.ts';
import { deviceCwd, deviceMirror, devicesWithRepository, testGit } from './device-git.ts';

const BRANCH = 'hive/task-7';

let t: TestApp;
let owner: AuthTokenResponse;
let pluginsDir: string;
let root: string;
let repo: string;
let task: Task;

async function api<T = unknown>(method: string, url: string, payload?: unknown): Promise<{ status: number; body: T }> {
  const res = await t.app.inject({ method: method as 'GET', url, headers: t.bearer(owner.token), ...(payload !== undefined ? { payload: payload as object } : {}) });
  return { status: res.statusCode, body: (res.body ? res.json() : undefined) as T };
}

async function storeAsServerRun(runId: Id, reviewId: Id): Promise<string> {
  const [run] = await t.db<{ cwd: string }[]>`SELECT cwd FROM agent_runs WHERE id = ${runId}`;
  const cwd = await realpath(deviceCwd(run!.cwd));
  await cp(deviceMirror(cwd), reviewMirrorDir(join(t.config.dataDir, 'review-git'), cwd), { recursive: true });
  await t.db`UPDATE agent_runs SET runner = 'server', cwd = ${cwd} WHERE id = ${runId}`;
  await t.db`UPDATE agent_result_reviews SET workspace = ${cwd} WHERE id = ${reviewId}`;
  return cwd;
}

beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), 'hive-server-results-'));
  repo = join(root, 'repo');
  await mkdir(join(repo, 'src'), { recursive: true });
  testGit(['init', '-q', '-b', 'main'], repo);
  await writeFile(join(repo, 'src', 'pay.ts'), 'export const a = 1;\n');
  testGit(['add', '.'], repo);
  testGit(['commit', '-q', '-m', 'init'], repo);
  pluginsDir = await writeFakePlugins();
  t = await createTestApp({ modules: ['agents'], env: { HIVE_PLUGINS_DIR: pluginsDir } });
  installFakeDevices(t, devicesWithRepository({ root, repo, branchOf: () => BRANCH }));
  const tasks = { getTask: async (id: Id) => (id === task.id ? task : null) } as unknown as TasksService;
  t.services.provide('tasks', tasks);
  t.services.provide('chatTasks', tasks);
  t.services.provide('agentTasks', tasks);
  owner = await t.login('ola@server-results.test', 'Ola');
  fakeState().connected = true;
  const { project } = (await api<{ project: { id: Id; orgId: Id } }>('POST', '/api/projects', { name: 'Shop', settings: { repoPath: repo, defaultBranch: 'main' } })).body;
  task = { id: crypto.randomUUID(), number: 7, title: 'Task 7', description: '', status: 'todo', orgId: project.orgId, projectId: project.id } as unknown as Task;
});

afterAll(async () => {
  await t?.close();
  await rm(pluginsDir, { recursive: true, force: true });
  await rm(root, { recursive: true, force: true });
});

describe('results of runs from the removed server runtime (D146)', () => {
  it('stay readable and can be committed, never on a commit nobody reviewed', async () => {
    const { agent } = (await api<{ agent: AgentDetails }>('POST', '/api/agents', { name: 'Dev', permissions: 'full' })).body;
    const handle = await t.services.agents.runAgent(agent.id, {
      prompt: `write:src/pay.ts ${JSON.stringify('export const a = 2;\n')}`,
      actingUserId: owner.user.id,
      context: { taskId: task.id, projectId: task.projectId! },
    });
    await handle.done;
    await t.bus.idle();
    const reviewId = (await api<{ review: ResultReview }>('GET', `/api/agents/runs/${handle.runId}/review`)).body.review.id;
    const cwd = await storeAsServerRun(handle.runId, reviewId);

    expect((await api<{ run: AgentRunDetails }>('GET', `/api/agents/runs/${handle.runId}`)).body.run).toMatchObject({ runner: 'server', status: 'succeeded' });
    expect((await api('GET', `/api/agents/reviews/${reviewId}/diff?version=1`)).status).toBe(200);
    expect((await api('POST', `/api/agents/reviews/${reviewId}/accept`, { version: 1 })).status).toBe(200);

    const merge = () => api<{ review: ResultReview; error: { message: string } }>('POST', `/api/agents/reviews/${reviewId}/merge`, { version: 1 });
    expect((await merge()).status).toBe(409);
    const startCommit = testGit(['rev-parse', 'main'], repo);
    const unrelated = testGit(['commit-tree', testGit(['rev-parse', 'HEAD:src'], repo), '-m', 'unrelated'], repo);
    await t.db`INSERT INTO agent_workspace_starts (workspace, org_id, branch, start_commit) VALUES (${cwd}, ${task.orgId}, ${BRANCH}, ${unrelated})`;
    const refused = await merge();
    expect(refused.status).toBe(409);
    expect(refused.body.error.message).toContain('never reviewed');

    await t.db`UPDATE agent_workspace_starts SET start_commit = ${startCommit} WHERE workspace = ${cwd}`;
    const merged = await merge();
    expect(merged.status).toBe(200);
    expect(merged.body.review).toMatchObject({ status: 'merged', merge: { branch: BRANCH } });
    expect(testGit(['rev-parse', `${BRANCH}^`], cwd)).toBe(startCommit);
  });
});
