import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Id, TasksService } from '@hive/contracts';
import { createTestApp, type TestApp } from '../../../test/helpers.ts';

let t: TestApp;
let orgId: Id;
let projectId: Id;
let otherProjectId: Id;

const tasks = () => t.services.tasks as TasksService & Required<Pick<TasksService, 'createTaskDeduped' | 'findTaskByDedupeKey'>>;

beforeAll(async () => {
  t = await createTestApp({ modules: ['tasks'] });
  const a = await t.login('ala@example.com', 'Ala');
  const orgs = (await t.app.inject({ method: 'GET', url: '/api/orgs', headers: t.bearer(a.token) })).json() as { orgs: { id: Id }[] };
  orgId = orgs.orgs[0]!.id;
  const p = await t.app.inject({ method: 'POST', url: '/api/projects', headers: t.bearer(a.token), payload: { name: 'Shop' } });
  projectId = (p.json() as { project: { id: Id } }).project.id;
  const p2 = await t.app.inject({ method: 'POST', url: '/api/projects', headers: t.bearer(a.token), payload: { name: 'Other' } });
  otherProjectId = (p2.json() as { project: { id: Id } }).project.id;
});

afterAll(() => t.close());

describe('task de-duplication', () => {
  it('reuses the open task with the same key and creates a new one after it is done', async () => {
    const input = { orgId, projectId, title: 'Error: NullPointer', dedupeKey: 'sentry:42' };
    const first = await tasks().createTaskDeduped(input, { kind: 'system' });
    expect(first.reused).toBe(false);
    const second = await tasks().createTaskDeduped({ ...input, title: 'other title' }, { kind: 'system' });
    expect(second).toMatchObject({ reused: true, task: { id: first.task.id, title: 'Error: NullPointer' } });
    await expect(tasks().findTaskByDedupeKey(orgId, 'sentry:42', { openOnly: true })).resolves.toMatchObject({ id: first.task.id });

    await t.services.tasks.moveTask(first.task.id, { status: 'done' }, { kind: 'system' });
    await expect(tasks().findTaskByDedupeKey(orgId, 'sentry:42', { openOnly: true })).resolves.toBeNull();
    await expect(tasks().findTaskByDedupeKey(orgId, 'sentry:42')).resolves.toMatchObject({ id: first.task.id });
    const third = await tasks().createTaskDeduped(input, { kind: 'system' });
    expect(third.reused).toBe(false);
    expect(third.task.id).not.toBe(first.task.id);
    await expect(tasks().findTaskByDedupeKey(orgId, 'sentry:42')).resolves.toMatchObject({ id: third.task.id });
  });

  it('is race-free for concurrent creators of the same key', async () => {
    const input = { orgId, projectId: otherProjectId, title: 'In parallel', dedupeKey: 'github:acme/web#7' };
    const results = await Promise.all(Array.from({ length: 6 }, () => tasks().createTaskDeduped(input, { kind: 'system' })));
    expect(new Set(results.map((r) => r.task.id)).size).toBe(1);
    expect(results.filter((r) => !r.reused)).toHaveLength(1);
    const listed = await t.services.tasks.listTasks({ projectId: otherProjectId });
    expect(listed.filter((x) => x.title === 'In parallel')).toHaveLength(1);
  });

  it('plain createTask never dedupes and keys are per org', async () => {
    const a = await t.services.tasks.createTask({ orgId, projectId, title: 'No key' }, { kind: 'system' });
    const b = await t.services.tasks.createTask({ orgId, projectId, title: 'No key' }, { kind: 'system' });
    expect(a.id).not.toBe(b.id);
    await expect(tasks().findTaskByDedupeKey('00000000-0000-0000-0000-000000000000', 'sentry:42')).resolves.toBeNull();
    await expect(tasks().createTaskDeduped({ orgId, projectId, title: 'x', dedupeKey: ' ' }, { kind: 'system' })).rejects.toThrow(/dedupe key/);
  });
});
