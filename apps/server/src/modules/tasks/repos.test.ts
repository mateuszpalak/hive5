import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Agent, AgentRunResult, AgentsService, ProjectRepo, Task } from '@hive/contracts';
import { SERVER_SRC } from '../../core/config.ts';
import { createDb, type Db } from '../../core/db.ts';
import { collectMigrations, runMigrations } from '../../core/migrate.ts';
import { createTestApp, type TestApp } from '../../../test/helpers.ts';
import { createTestDatabase, dropDatabase } from '../../../test/test-db.ts';
import type { TaskActivity, TaskBoard } from './types.ts';

/** PLQ-453 (D36): the task's repository and the board's default repositories. */

describe('task repositories migration (406)', () => {
  let url: string;
  let db: Db;
  beforeAll(async () => {
    url = await createTestDatabase(null, { empty: true });
    db = createDb(url, { max: 2 });
  });
  afterAll(async () => {
    await db.end();
    await dropDatabase(url);
  });

  it('adds an empty repository to every task and board, idempotently; deleting a repository clears tasks', async () => {
    const all = await collectMigrations({ coreDir: join(SERVER_SRC, 'core/migrations'), modulesDir: join(SERVER_SRC, 'modules') });
    const isNew = (id: string) => id === '406_tasks_repos';
    expect(all.filter((m) => isNew(m.id))).toHaveLength(1);
    await runMigrations(
      db,
      all.filter((m) => !isNew(m.id)),
    );
    const [org] = await db<{ id: string }[]>`INSERT INTO orgs (name, slug) VALUES ('Acme', 'acme') RETURNING id`;
    const [project] = await db<{ id: string }[]>`INSERT INTO projects (org_id, name, slug) VALUES (${org!.id}, 'Sklep', 'sklep') RETURNING id`;
    const [board] = await db<{ id: string }[]>`INSERT INTO task_boards (org_id, project_id, name, slug, is_default) VALUES (${org!.id}, ${project!.id}, 'Główna', 'glowna', true) RETURNING id`;
    await db`INSERT INTO tasks (org_id, project_id, board_id, number, title, status, created_by_kind) VALUES (${org!.id}, ${project!.id}, ${board!.id}, 1, 'T1', 'todo', 'system')`;

    expect((await runMigrations(db, all)).applied).toEqual(['406_tasks_repos']);
    expect(await db`SELECT repo_id FROM tasks`).toEqual([{ repoId: null }]);
    expect(await db`SELECT default_repo_ids FROM task_boards`).toEqual([{ defaultRepoIds: [] }]);

    const [repo] = await db<{ id: string }[]>`
      INSERT INTO project_repos (org_id, project_id, slug, name, source_kind, source, github_repo, is_primary)
      VALUES (${org!.id}, ${project!.id}, 'sklep', 'Sklep', 'github', 'acme/sklep', 'acme/sklep', true) RETURNING id`;
    await db`UPDATE tasks SET repo_id = ${repo!.id}`;
    await db.unsafe(all.find((m) => isNew(m.id))!.sql);
    expect(await db`SELECT repo_id FROM tasks`).toEqual([{ repoId: repo!.id }]);
    await db`DELETE FROM project_repos WHERE id = ${repo!.id}`;
    expect(await db`SELECT repo_id FROM tasks`).toEqual([{ repoId: null }]);
  });
});

describe('task repositories API', () => {
  let t: TestApp;
  let owner: { token: string; id: string };
  let orgId: string;
  let projectId: string;
  let otherProjectId: string;
  let gateway: ProjectRepo;
  let payments: ProjectRepo;
  let foreign: ProjectRepo;
  const agentId = randomUUID();
  const runAgent = vi.fn<AgentsService['runAgent']>(async (id) => {
    const runId = randomUUID();
    const done: AgentRunResult = { runId, status: 'succeeded', result: 'Done', error: null };
    return { runId, agentId: id, events: (async function* () {})(), onEvent: () => () => {}, done: Promise.resolve(done), cancel: async () => {} };
  });

  const api = (method: 'GET' | 'POST' | 'PATCH', url: string, payload?: unknown) =>
    t.app.inject({ method, url: `/api/tasks${url}`, headers: t.bearer(owner.token), ...(payload !== undefined ? { payload: payload as object } : {}) });
  const addRepo = async (project: string, slug: string) => {
    const res = await t.app.inject({
      method: 'POST',
      url: `/api/projects/${project}/repos`,
      headers: t.bearer(owner.token),
      payload: { name: slug, slug, role: 'service', sourceKind: 'github', source: `acme/${slug}` },
    });
    expect(res.statusCode, res.body).toBe(201);
    return (res.json() as { repos: ProjectRepo[] }).repos.find((r) => r.slug === slug)!;
  };
  const newProject = async (name: string) => {
    const res = await t.app.inject({ method: 'POST', url: '/api/projects', headers: t.bearer(owner.token), payload: { name } });
    expect(res.statusCode).toBe(201);
    return (res.json() as { project: { id: string } }).project.id;
  };

  beforeAll(async () => {
    t = await createTestApp({ modules: ['tasks'] });
    const a = await t.login('ala@example.com', 'Ala');
    owner = { token: a.token, id: a.user.id };
    orgId = ((await t.app.inject({ method: 'GET', url: '/api/me', headers: t.bearer(owner.token) })).json() as { orgs: { id: string }[] }).orgs[0]!.id;
    projectId = await newProject('Platforma');
    otherProjectId = await newProject('Inny');
    gateway = await addRepo(projectId, 'gateway');
    payments = await addRepo(projectId, 'payments');
    foreign = await addRepo(otherProjectId, 'obcy');
    const agent = { id: agentId, orgId, name: 'Implementer' } as Agent;
    t.services.provide('agents', {
      runAgent,
      getAgent: async (id: string) => (id === agentId ? agent : null),
      listAgents: async () => [agent],
    } as unknown as AgentsService);
  });
  afterAll(() => t.close());

  it('creates and changes a task repository of the same project only, with an activity entry', async () => {
    const created = await api('POST', '', { projectId, title: 'Płatności', repoId: payments.id });
    expect(created.statusCode, created.body).toBe(201);
    const task = (created.json() as { task: Task }).task;
    expect(task.repoId).toBe(payments.id);
    expect((await api('POST', '', { projectId, title: 'x', repoId: foreign.id })).statusCode).toBe(400);
    expect((await api('POST', '', { projectId, title: 'x', repoId: randomUUID() })).statusCode).toBe(400);
    expect(((await api('POST', '', { projectId, title: 'No repo' })).json() as { task: Task }).task.repoId).toBeNull();

    const event = t.bus.waitFor('task.updated', (p) => p.task.id === task.id);
    const moved = await api('PATCH', `/${task.id}`, { repoId: gateway.id });
    expect(moved.statusCode, moved.body).toBe(200);
    expect((moved.json() as { task: Task }).task.repoId).toBe(gateway.id);
    expect((await event).changes).toEqual(['repoId']);
    expect((await api('PATCH', `/${task.id}`, { repoId: foreign.id })).statusCode).toBe(400);
    const cleared = await api('PATCH', `/${task.id}`, { repoId: null });
    expect((cleared.json() as { task: Task }).task.repoId).toBeNull();
    const detail = (await api('GET', `/${task.id}`)).json() as { activity: TaskActivity[] };
    const entries = detail.activity.filter((a) => a.kind === 'repo_changed').map((a) => a.data);
    expect(entries).toEqual(
      expect.arrayContaining([expect.objectContaining({ from: payments.id, to: gateway.id, fromName: 'payments', toName: 'gateway' }), expect.objectContaining({ from: gateway.id, to: null })]),
    );
  });

  it('keeps board default repositories of the project, deduplicated', async () => {
    const boards = (await api('GET', `/projects/${projectId}/boards`)).json() as { boards: TaskBoard[] };
    const main = boards.boards[0]!;
    expect(main.defaultRepoIds).toEqual([]);
    const set = await api('PATCH', `/projects/${projectId}/boards/${main.id}`, { defaultRepoIds: [payments.id, payments.id] });
    expect(set.statusCode, set.body).toBe(200);
    expect((set.json() as { board: TaskBoard }).board.defaultRepoIds).toEqual([payments.id]);
    expect((await api('PATCH', `/projects/${projectId}/boards/${main.id}`, { defaultRepoIds: [foreign.id] })).statusCode).toBe(400);
    const created = await api('POST', `/projects/${projectId}/boards`, { name: 'Front', defaultRepoIds: [gateway.id, payments.id] });
    expect(created.statusCode, created.body).toBe(201);
    expect((created.json() as { board: TaskBoard }).board.defaultRepoIds).toEqual([gateway.id, payments.id]);
    const cleared = await api('PATCH', `/projects/${projectId}/boards/${main.id}`, { defaultRepoIds: [] });
    expect((cleared.json() as { board: TaskBoard }).board.defaultRepoIds).toEqual([]);

    // a deleted repository stays in the stored list; echoing it back still lets a person edit the list
    const gone = await addRepo(projectId, 'gone');
    expect((await api('PATCH', `/projects/${projectId}/boards/${main.id}`, { defaultRepoIds: [gone.id] })).statusCode).toBe(200);
    const del = await t.app.inject({ method: 'DELETE', url: `/api/projects/${projectId}/repos/${gone.id}`, headers: t.bearer(owner.token) });
    expect(del.statusCode, del.body).toBeLessThan(300);
    const edited = await api('PATCH', `/projects/${projectId}/boards/${main.id}`, { defaultRepoIds: [gone.id, gateway.id] });
    expect(edited.statusCode, edited.body).toBe(200);
    expect((edited.json() as { board: TaskBoard }).board.defaultRepoIds).toEqual([gateway.id]);
  });

  it('saves the repository chosen in "Assign to an agent" and passes it to the run', async () => {
    const task = ((await api('POST', '', { projectId, title: 'For the agent' })).json() as { task: Task }).task;
    const res = await api('POST', `/${task.id}/assign-agent`, { agentId, repoId: payments.id });
    expect(res.statusCode, res.body).toBe(200);
    expect((res.json() as { task: Task }).task.repoId).toBe(payments.id);
    expect(runAgent.mock.calls.at(-1)![1].context).toMatchObject({ taskId: task.id, projectId, repoId: payments.id });
    expect((await api('POST', `/${task.id}/assign-agent`, { agentId, repoId: foreign.id })).statusCode).toBe(400);
  });
});
