import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Id, InboxResponse, Task } from '@hive/contracts';
import { createTestApp, type TestApp } from '../../../test/helpers.ts';

let t: TestApp;
let ala: { token: string; id: Id };
let bob: { token: string; id: Id };
let projectId: Id;

async function api<T>(method: 'GET' | 'POST' | 'PATCH' | 'PUT', url: string, token: string, payload?: unknown): Promise<{ status: number; body: T }> {
  const res = await t.app.inject({ method, url, headers: t.bearer(token), ...(payload !== undefined ? { payload: payload as object } : {}) });
  return { status: res.statusCode, body: (res.body ? res.json() : undefined) as T };
}

const assigned = async (token: string) => (await api<InboxResponse>('GET', '/api/dashboard/inbox?filter=assigned', token)).body.items;

async function createTask(token: string, title: string, assignee: Id | null): Promise<Task> {
  const res = await api<{ task: Task }>('POST', '/api/tasks', token, { projectId, title, ...(assignee ? { assignee: { kind: 'user', id: assignee } } : {}) });
  expect(res.status, JSON.stringify(res.body)).toBe(201);
  return res.body.task;
}

beforeAll(async () => {
  t = await createTestApp({ modules: ['tasks', 'dashboard'], env: { HIVE_DASHBOARD_BACKGROUND: '0' } });
  const a = await t.login('ala@assigned.test', 'Ala');
  const b = await t.login('bob@assigned.test', 'Bob');
  ala = { token: a.token, id: a.user.id };
  bob = { token: b.token, id: b.user.id };
  projectId = (await api<{ project: { id: Id } }>('POST', '/api/projects', ala.token, { name: 'Web' })).body.project.id;
  for (const u of [ala, bob]) expect((await api('PUT', '/api/me/features/inbox', u.token, { enabled: true })).status).toBe(200);
});

afterAll(async () => {
  await t?.close();
});

describe('tasks assigned to me in the Inbox (PLQ-814, D145)', () => {
  it('lists a task someone else assigned to me, at creation or later, until it is reassigned', async () => {
    const created = await createTask(ala.token, 'Fix the login', bob.id);
    const items = await assigned(bob.token);
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      kind: 'task_assigned',
      title: 'You were assigned a task',
      preview: 'Fix the login',
      link: `/tasks/${created.id}`,
      unread: true,
      needsAction: false,
      from: { kind: 'user', id: ala.id, name: 'Ala' },
    });

    const later = await createTask(ala.token, 'Write the docs', null);
    expect(await assigned(bob.token)).toHaveLength(1);
    expect((await api('PATCH', `/api/tasks/${later.id}`, ala.token, { assignee: { kind: 'user', id: bob.id } })).status).toBe(200);
    expect((await assigned(bob.token)).map((i) => i.preview).sort()).toEqual(['Fix the login', 'Write the docs']);

    expect((await api('PATCH', `/api/tasks/${created.id}`, bob.token, { assignee: { kind: 'user', id: ala.id } })).status).toBe(200);
    expect((await assigned(bob.token)).map((i) => i.preview)).toEqual(['Write the docs']);
    expect((await assigned(ala.token)).map((i) => i.from?.name)).toEqual(['Bob']);
  });

  it('leaves out tasks I assigned to myself', async () => {
    await createTask(bob.token, 'My own chore', bob.id);
    const mine = await createTask(bob.token, 'Picked up later', null);
    expect((await api('PATCH', `/api/tasks/${mine.id}`, bob.token, { assignee: { kind: 'user', id: bob.id } })).status).toBe(200);
    expect((await assigned(bob.token)).map((i) => i.preview)).toEqual(['Write the docs']);
  });
});
