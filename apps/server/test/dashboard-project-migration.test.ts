import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SERVER_SRC } from '../src/core/config.ts';
import { createDb, type Db } from '../src/core/db.ts';
import { collectMigrations, runMigrations } from '../src/core/migrate.ts';
import { createTestDatabase, dropDatabase } from './test-db.ts';

/** PLQ-460 (D36 step 10/10): migration 025 removes the retired `dashboard.projectId` setting. */

describe('retired dashboard project setting migration (025 core)', () => {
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

  it('removes dashboard.projectId and keeps every other setting, idempotently', async () => {
    const all = await collectMigrations({ coreDir: join(SERVER_SRC, 'core/migrations'), modulesDir: join(SERVER_SRC, 'modules') });
    const target = all.find((m) => m.id === '025_core_retire_dashboard_project');
    expect(target).toBeDefined();
    await runMigrations(
      db,
      all.filter((m) => m.id !== target!.id),
    );
    const user = async (email: string, settings: unknown) => {
      const [u] = await db<{ id: string }[]>`INSERT INTO users (email, name) VALUES (${email}, ${email}) RETURNING id`;
      await db`INSERT INTO user_settings (user_id, settings) VALUES (${u!.id}, ${db.json(settings as never)})`;
      return u!.id;
    };
    const legacy = await user('a@x.example', { currentProjectId: 'p1', dashboard: { projectId: 'p-old', askStay: true, widgets: [{ id: 'agents', visible: false }] } });
    const onlyProject = await user('b@x.example', { dashboard: { projectId: null } });
    const clean = await user('c@x.example', { theme: 'dark', dashboard: { askStay: false } });
    const odd = await user('d@x.example', { dashboard: 'not an object', projectId: 'top-level stays' });

    expect((await runMigrations(db, all)).applied).toEqual(['025_core_retire_dashboard_project']);
    const read = async (id: string) => (await db<{ settings: unknown }[]>`SELECT settings FROM user_settings WHERE user_id = ${id}`)[0]!.settings;
    expect(await read(legacy)).toEqual({ currentProjectId: 'p1', dashboard: { askStay: true, widgets: [{ id: 'agents', visible: false }] } });
    expect(await read(onlyProject)).toEqual({ dashboard: {} });
    expect(await read(clean)).toEqual({ theme: 'dark', dashboard: { askStay: false } });
    expect(await read(odd)).toEqual({ dashboard: 'not an object', projectId: 'top-level stays' });

    // idempotent: a second run changes nothing
    const before = await db`SELECT user_id, settings FROM user_settings ORDER BY user_id`;
    await db.unsafe(target!.sql);
    expect(await db`SELECT user_id, settings FROM user_settings ORDER BY user_id`).toEqual(before);
  });
});
