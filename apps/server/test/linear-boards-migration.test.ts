import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SERVER_SRC } from '../src/core/config.ts';
import { createDb, type Db } from '../src/core/db.ts';
import { collectMigrations, runMigrations } from '../src/core/migrate.ts';
import { createTestDatabase, dropDatabase } from './test-db.ts';

/**
 * PLQ-456 (D36): migration 408 adds `task_boards.linear_team` and moves the Linear team of a
 * project's settings (before D36) to its default board.
 */
describe('Linear team on boards migration (408 tasks)', () => {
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

  it('links the default board to the settings team, leaves the rest unlinked, and is idempotent', async () => {
    const all = await collectMigrations({ coreDir: join(SERVER_SRC, 'core/migrations'), modulesDir: join(SERVER_SRC, 'modules') });
    const target = all.find((m) => m.id === '408_tasks_linear_boards');
    expect(target).toBeTruthy();
    await runMigrations(
      db,
      all.filter((m) => m.id !== target!.id),
    );

    const [org] = await db<{ id: string }[]>`INSERT INTO orgs (name, slug) VALUES ('Acme', 'acme') RETURNING id`;
    const orgId = org!.id;
    const project = async (slug: string, settings: Record<string, unknown>) =>
      (await db<{ id: string }[]>`INSERT INTO projects (org_id, name, slug, settings) VALUES (${orgId}, ${slug}, ${slug}, ${db.json(settings as never)}) RETURNING id`)[0]!.id;
    const board = async (projectId: string, slug: string, isDefault: boolean) =>
      (await db<{ id: string }[]>`INSERT INTO task_boards (org_id, project_id, name, slug, is_default) VALUES (${orgId}, ${projectId}, ${slug}, ${slug}, ${isDefault}) RETURNING id`)[0]!.id;

    const eng = await project('sklep', { linearTeamId: ' ENG ' });
    const engMain = await board(eng, 'glowna', true);
    const engOther = await board(eng, 'bugi', false);
    const plain = await project('pusty', {});
    const plainMain = await board(plain, 'glowna', true);
    const odd = await project('dziwny', { linearTeamId: 'not a key!' });
    const oddMain = await board(odd, 'glowna', true);

    expect((await runMigrations(db, all)).applied).toEqual(['408_tasks_linear_boards']);
    const team = async (id: string) => (await db<{ linearTeam: string | null }[]>`SELECT linear_team FROM task_boards WHERE id = ${id}`)[0]!.linearTeam;
    expect(await team(engMain)).toBe('ENG');
    expect(await team(engOther)).toBeNull();
    expect(await team(plainMain)).toBeNull();
    expect(await team(oddMain)).toBeNull();

    // inside a project a team links to one board
    await expect(db`UPDATE task_boards SET linear_team = 'eng' WHERE id = ${engOther}`).rejects.toMatchObject({ code: '23505' });
    // another project may link the same team
    await db`UPDATE task_boards SET linear_team = 'ENG' WHERE id = ${plainMain}`;

    // running the statements again changes nothing
    await db.unsafe(target!.sql);
    expect(await team(engMain)).toBe('ENG');
    expect(await team(engOther)).toBeNull();
  });
});
