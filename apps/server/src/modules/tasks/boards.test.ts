import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Task } from '@hive/contracts';
import { SERVER_SRC } from '../../core/config.ts';
import { createDb, type Db } from '../../core/db.ts';
import { collectMigrations, runMigrations } from '../../core/migrate.ts';
import { createTestApp, type TestApp } from '../../../test/helpers.ts';
import { createTestDatabase, dropDatabase } from '../../../test/test-db.ts';
import { boardSlugFromName, statusOnBoard } from './board.ts';
import type { TaskActivity, TaskBoard, TaskColumn } from './types.ts';

/** PLQ-452 (D36): boards in Zadania: migration, REST, moving tasks between boards. */

describe('board helpers', () => {
  it('derives unique slugs and maps statuses onto another board', () => {
    expect(boardSlugFromName('Zespół Płatności')).toBe('zespol-platnosci');
    expect(boardSlugFromName('Bugi', ['bugi', 'bugi-2'])).toBe('bugi-3');
    expect(boardSlugFromName('!!!')).toBe('tablica');
    expect(statusOnBoard('in_review', ['todo', 'in_review'])).toBe('in_review');
    expect(statusOnBoard('qa', ['todo', 'done'])).toBe('todo');
  });
});

describe('boards migration (405)', () => {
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

  it('gives every project one default board „Główna” and moves columns and tasks onto it, idempotently', async () => {
    const all = await collectMigrations({ coreDir: join(SERVER_SRC, 'core/migrations'), modulesDir: join(SERVER_SRC, 'modules') });
    const isNew = (id: string) => id === '405_tasks_boards';
    expect(all.filter((m) => isNew(m.id))).toHaveLength(1);
    // 405 and every later tasks migration (they build on task_boards)
    const later = (id: string) => id >= '405' && id < '500';
    await runMigrations(
      db,
      all.filter((m) => !later(m.id)),
    );
    const [org] = await db<{ id: string }[]>`INSERT INTO orgs (name, slug) VALUES ('Acme', 'acme') RETURNING id`;
    const orgId = org!.id;
    const project = async (slug: string, archived = false) =>
      (await db<{ id: string }[]>`INSERT INTO projects (org_id, name, slug, archived_at) VALUES (${orgId}, ${slug}, ${slug}, ${archived ? new Date() : null}) RETURNING id`)[0]!.id;
    const used = await project('sklep');
    const empty = await project('pusty');
    const archived = await project('stary', true);
    for (const [i, key] of ['todo', 'qa', 'done'].entries()) {
      await db`INSERT INTO task_columns (org_id, project_id, key, name, position, is_done) VALUES (${orgId}, ${used}, ${key}, ${key.toUpperCase()}, ${i}, ${key === 'done'})`;
    }
    await db`INSERT INTO task_counters (project_id, last_number) VALUES (${used}, 42)`;
    for (const [n, status] of [
      [41, 'qa'],
      [42, 'done'],
    ] as const) {
      await db`INSERT INTO tasks (org_id, project_id, number, title, status, created_by_kind, position) VALUES (${orgId}, ${used}, ${n}, ${`T${n}`}, ${status}, 'system', ${n})`;
    }

    const res = await runMigrations(db, all);
    expect(res.applied[0]).toBe('405_tasks_boards');
    expect(res.applied.every(later)).toBe(true);

    const boards = await db<{ projectId: string; name: string; slug: string; isDefault: boolean; id: string }[]>`
      SELECT id, project_id, name, slug, is_default FROM task_boards ORDER BY project_id`;
    expect(boards).toHaveLength(3);
    expect(new Set(boards.map((b) => b.projectId))).toEqual(new Set([used, empty, archived]));
    expect(boards.every((b) => b.name === 'Główna' && b.slug === 'glowna' && b.isDefault)).toBe(true);
    const main = boards.find((b) => b.projectId === used)!.id;
    const cols = await db<{ key: string; boardId: string }[]>`SELECT key, board_id FROM task_columns ORDER BY position`;
    expect(cols).toEqual(['todo', 'qa', 'done'].map((key) => ({ key, boardId: main })));
    const tasks = await db<{ number: number; status: string; boardId: string }[]>`SELECT number, status, board_id FROM tasks ORDER BY number`;
    expect(tasks).toEqual([
      { number: 41, status: 'qa', boardId: main },
      { number: 42, status: 'done', boardId: main },
    ]);
    // numbering stays per project
    expect((await db<{ lastNumber: number }[]>`SELECT last_number FROM task_counters WHERE project_id = ${used}`)[0]!.lastNumber).toBe(42);
    // the per-project unique key is gone: a second board can reuse column keys
    const [other] = await db<{ id: string }[]>`INSERT INTO task_boards (org_id, project_id, name, slug, position) VALUES (${orgId}, ${used}, 'Bugi', 'bugi', 1) RETURNING id`;
    await db`INSERT INTO task_columns (org_id, project_id, board_id, key, name) VALUES (${orgId}, ${used}, ${other!.id}, 'todo', 'Do zrobienia')`;
    await expect(db`INSERT INTO task_columns (org_id, project_id, board_id, key, name) VALUES (${orgId}, ${used}, ${other!.id}, 'todo', 'Jeszcze raz')`).rejects.toThrow();

    // idempotent: running the SQL again changes nothing
    const before = await db`SELECT id, project_id, is_default FROM task_boards ORDER BY id`;
    await db.unsafe(all.find((m) => isNew(m.id))!.sql);
    expect(await db`SELECT id, project_id, is_default FROM task_boards ORDER BY id`).toEqual(before);
  });
});

describe('boards API', () => {
  let t: TestApp;
  let owner: string;
  let member: string;
  let projectId: string;

  type BoardView = { board: TaskBoard | null; boards: TaskBoard[]; columns: TaskColumn[]; boardColumns: Record<string, TaskColumn[]>; boardCounts: Record<string, number>; tasks: Task[] };
  const api = (method: 'GET' | 'POST' | 'PATCH' | 'PUT' | 'DELETE', url: string, payload?: unknown, token = owner) =>
    t.app.inject({ method, url: `/api/tasks${url}`, headers: t.bearer(token), ...(payload !== undefined ? { payload: payload as object } : {}) });
  const view = async (query = '') => {
    const res = await api('GET', `/projects/${projectId}/board${query}`);
    expect(res.statusCode, res.body).toBe(200);
    return res.json() as BoardView;
  };
  const create = async (body: Record<string, unknown>) => {
    const res = await api('POST', '', { projectId, ...body });
    expect(res.statusCode, res.body).toBe(201);
    return (res.json() as { task: Task }).task;
  };

  beforeAll(async () => {
    t = await createTestApp({ modules: ['tasks'] });
    owner = (await t.login('owner@example.com', 'Ola')).token;
    member = (await t.login('member@example.com', 'Mateusz')).token;
    const res = await t.app.inject({ method: 'POST', url: '/api/projects', headers: t.bearer(owner), payload: { name: 'Platforma' } });
    expect(res.statusCode).toBe(201);
    projectId = (res.json() as { project: { id: string } }).project.id;
  });
  afterAll(() => t.close());

  it('creates the default board for a new project and keeps old clients on it', async () => {
    const v = await view();
    expect(v.boards).toHaveLength(1);
    expect(v.board).toMatchObject({ name: 'Główna', slug: 'glowna', isDefault: true });
    expect(v.columns.map((c) => c.key)).toEqual(['backlog', 'todo', 'in_progress', 'in_review', 'done']);
    expect(v.columns.every((c) => c.boardId === v.board!.id)).toBe(true);
    const task = await create({ title: 'Bez tablicy' });
    expect(task.boardId).toBe(v.board!.id);
    const list = (await api('GET', `/projects/${projectId}/boards`)).json() as { boards: TaskBoard[] };
    expect(list.boards.map((b) => b.id)).toEqual([v.board!.id]);
  });

  it('creates, renames, reorders and defaults boards; members write, numbering stays per project', async () => {
    const main = (await view()).board!;
    const updated = t.bus.waitFor('task.boards.updated');
    const res = await api('POST', `/projects/${projectId}/boards`, { name: 'Zespół Płatności', team: 'Płatności' }, member);
    expect(res.statusCode, res.body).toBe(201);
    const pay = (res.json() as { board: TaskBoard }).board;
    expect(pay).toMatchObject({ slug: 'zespol-platnosci', team: 'Płatności', isDefault: false, position: 1 });
    expect((await updated).boards).toHaveLength(2);
    expect((await api('POST', `/projects/${projectId}/boards`, { name: 'Inna', slug: 'zespol-platnosci' })).statusCode).toBe(409);
    expect((await api('POST', `/projects/${projectId}/boards`, { name: '' })).statusCode).toBe(400);

    // custom columns on the second board do not touch the first
    const cols = await api('PUT', `/projects/${projectId}/columns?boardId=${pay.id}`, {
      columns: [{ key: 'todo', name: 'Do zrobienia' }, { name: 'QA' }, { key: 'done', name: 'Gotowe', isDone: true }],
    });
    expect(cols.statusCode, cols.body).toBe(200);
    expect((await view(`?board=${pay.id}`)).columns.map((c) => c.key)).toEqual(['todo', 'qa', 'done']);
    expect((await view()).columns.map((c) => c.key)).toEqual(['backlog', 'todo', 'in_progress', 'in_review', 'done']);

    const a = await create({ title: 'Płatność kartą', boardId: pay.id, status: 'qa' });
    const b = await create({ title: 'Na głównej' });
    expect(b.number).toBe(a.number + 1);
    expect((await api('POST', '', { projectId, title: 'x', boardId: pay.id, status: 'in_review' })).statusCode).toBe(400);
    expect((await api('POST', '', { projectId, title: 'x', boardId: randomUUID() })).statusCode).toBe(400);

    // copy columns from another board
    const copy = await api('POST', `/projects/${projectId}/boards`, { name: 'Bugi', copyColumnsFrom: pay.id });
    const bugs = (copy.json() as { board: TaskBoard }).board;
    expect((await view(`?board=${bugs.id}`)).columns.map((c) => c.key)).toEqual(['todo', 'qa', 'done']);

    const order = await api('PUT', `/projects/${projectId}/boards/order`, { boardIds: [pay.id, bugs.id, main.id] });
    expect(order.statusCode, order.body).toBe(200);
    expect((order.json() as { boards: TaskBoard[] }).boards.map((x) => x.name)).toEqual(['Zespół Płatności', 'Bugi', 'Główna']);
    expect((await api('PUT', `/projects/${projectId}/boards/order`, { boardIds: [pay.id] })).statusCode).toBe(400);

    const renamed = await api('PATCH', `/projects/${projectId}/boards/${bugs.id}`, { name: 'Błędy', isDefault: true });
    expect(renamed.statusCode, renamed.body).toBe(200);
    const boards = (renamed.json() as { boards: TaskBoard[] }).boards;
    expect(boards.filter((x) => x.isDefault).map((x) => x.name)).toEqual(['Błędy']);
    expect((await create({ title: 'Domyślna' })).boardId).toBe(bugs.id);
    await api('PATCH', `/projects/${projectId}/boards/${main.id}`, { isDefault: true });

    // „Wszystkie tablice”: every task, the union of columns, columns per board
    const everything = await view('?board=all');
    expect(everything.board).toBeNull();
    expect(everything.tasks.map((x) => x.title)).toEqual(expect.arrayContaining(['Płatność kartą', 'Na głównej', 'Domyślna']));
    expect(everything.columns.map((c) => c.key)).toEqual(['todo', 'qa', 'done', 'backlog', 'in_progress', 'in_review']);
    expect(Object.keys(everything.boardColumns).sort()).toEqual([main.id, pay.id, bugs.id].sort());
    expect(everything.boardCounts).toEqual({ [main.id]: 2, [pay.id]: 1, [bugs.id]: 1 });
    expect((await view(`?board=${pay.id}`)).tasks.map((x) => x.title)).toEqual(['Płatność kartą']);
    const other = await t.app.inject({ method: 'POST', url: '/api/projects', headers: t.bearer(owner), payload: { name: 'Inny' } });
    const otherId = (other.json() as { project: { id: string } }).project.id;
    expect((await api('GET', `/projects/${otherId}/board?board=${pay.id}`)).statusCode).toBe(404);
    expect((await api('PATCH', `/projects/${otherId}/boards/${pay.id}`, { name: 'x' })).statusCode).toBe(404);
  });

  it('moves a task to another board: same number and key, status mapped, activity and event', async () => {
    const v = await view('?board=all');
    const main = v.boards.find((b) => b.slug === 'glowna')!;
    const pay = v.boards.find((b) => b.slug === 'zespol-platnosci')!;
    const task = await create({ title: 'Przenoszone', status: 'in_progress' });
    const keyBefore = ((await api('GET', `/${task.id}`)).json() as { key: string }).key;
    const event = t.bus.waitFor('task.updated', (p) => p.task.id === task.id);
    const res = await api('PATCH', `/${task.id}`, { boardId: pay.id }, member);
    expect(res.statusCode, res.body).toBe(200);
    const moved = (res.json() as { task: Task }).task;
    expect(moved).toMatchObject({ boardId: pay.id, number: task.number, status: 'todo' });
    expect((await event).changes).toEqual(expect.arrayContaining(['boardId', 'status']));
    const detail = (await api('GET', `/${task.id}`)).json() as { key: string; activity: TaskActivity[]; columns: TaskColumn[]; boards: TaskBoard[] };
    expect(detail.key).toBe(keyBefore);
    expect(detail.columns.map((c) => c.key)).toEqual(['todo', 'qa', 'done']);
    expect(detail.boards).toHaveLength(3);
    expect(detail.activity.find((a) => a.kind === 'board_changed')!.data).toMatchObject({ from: main.id, to: pay.id, fromName: 'Główna', toName: 'Zespół Płatności' });
    // explicit status on the target board
    const back = await api('PATCH', `/${task.id}`, { boardId: main.id, status: 'in_review' });
    expect((back.json() as { task: Task }).task).toMatchObject({ boardId: main.id, status: 'in_review' });
    // move within the board validates against the task's board
    expect((await api('POST', `/${task.id}/move`, { status: 'qa' })).statusCode).toBe(400);
    const otherProject = await t.app.inject({ method: 'POST', url: '/api/projects', headers: t.bearer(owner), payload: { name: 'Obcy' } });
    const foreign = (await api('GET', `/projects/${(otherProject.json() as { project: { id: string } }).project.id}/board`)).json() as BoardView;
    expect((await api('PATCH', `/${task.id}`, { boardId: foreign.board!.id })).statusCode).toBe(400);
  });

  it('deletes a board (admins only), moving its tasks; the last board stays', async () => {
    const v = await view('?board=all');
    const main = v.boards.find((b) => b.slug === 'glowna')!;
    const bugs = v.boards.find((b) => b.slug === 'bugi')!;
    const bug = await create({ title: 'Błąd', boardId: bugs.id, status: 'qa' });
    expect((await api('DELETE', `/projects/${projectId}/boards/${bugs.id}`, undefined, member)).statusCode).toBe(403);
    const res = await api('DELETE', `/projects/${projectId}/boards/${bugs.id}?moveTo=${main.id}`);
    expect(res.statusCode, res.body).toBe(200);
    // „Błąd” and „Domyślna” (created while this board was the default)
    expect(res.json()).toMatchObject({ moved: 2, to: { id: main.id } });
    const after = ((await api('GET', `/${bug.id}`)).json() as { task: Task }).task;
    expect(after).toMatchObject({ boardId: main.id, status: 'backlog', number: bug.number });
    const left = (await view('?board=all')).boards;
    expect(left.map((b) => b.slug).sort()).toEqual(['glowna', 'zespol-platnosci']);

    // deleting the default board makes the target the default
    const pay = left.find((b) => b.slug === 'zespol-platnosci')!;
    await api('DELETE', `/projects/${projectId}/boards/${main.id}`);
    const only = (await view()).board!;
    expect(only).toMatchObject({ id: pay.id, isDefault: true });
    expect((await api('DELETE', `/projects/${projectId}/boards/${pay.id}`)).statusCode).toBe(400);
  });
});
