import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SERVER_SRC } from '../src/core/config.ts';
import { createDb, type Db } from '../src/core/db.ts';
import { collectMigrations, runMigrations } from '../src/core/migrate.ts';
import { createTestDatabase, dropDatabase } from './test-db.ts';

/** D77: migration 034 marks people who signed in before "What's new" existed as having seen 0.1.0. */

describe('last seen release migration (034 core)', () => {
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

  it('stamps 0.1.0 on signed-in people without the value and leaves everyone else alone', async () => {
    const all = await collectMigrations({ coreDir: join(SERVER_SRC, 'core/migrations'), modulesDir: join(SERVER_SRC, 'modules') });
    const target = all.find((m) => m.id === '034_core_last_seen_release');
    expect(target).toBeDefined();
    await runMigrations(
      db,
      all.filter((m) => m.id !== target!.id),
    );
    const user = async (email: string, { loggedIn, settings }: { loggedIn: boolean; settings?: unknown }) => {
      const [u] = await db<{ id: string }[]>`INSERT INTO users (email, name, last_login_at) VALUES (${email}, ${email}, ${loggedIn ? new Date() : null}) RETURNING id`;
      if (settings !== undefined) await db`INSERT INTO user_settings (user_id, settings) VALUES (${u!.id}, ${db.json(settings as never)})`;
      return u!.id;
    };
    const withSettings = await user('a@x.example', { loggedIn: true, settings: { theme: 'dark' } });
    const withoutRow = await user('b@x.example', { loggedIn: true });
    const alreadySeen = await user('c@x.example', { loggedIn: true, settings: { lastSeenRelease: '0.2.0' } });
    const neverSignedIn = await user('d@x.example', { loggedIn: false });

    expect((await runMigrations(db, all)).applied).toEqual(['034_core_last_seen_release']);
    const read = async (id: string) => (await db<{ settings: unknown }[]>`SELECT settings FROM user_settings WHERE user_id = ${id}`)[0]?.settings;
    expect(await read(withSettings)).toEqual({ theme: 'dark', lastSeenRelease: '0.1.0' });
    expect(await read(withoutRow)).toEqual({ lastSeenRelease: '0.1.0' });
    expect(await read(alreadySeen)).toEqual({ lastSeenRelease: '0.2.0' });
    expect(await read(neverSignedIn)).toBeUndefined();

    // idempotent: a second run changes nothing
    const before = await db`SELECT user_id, settings, updated_at FROM user_settings ORDER BY user_id`;
    await db.unsafe(target!.sql);
    expect(await db`SELECT user_id, settings, updated_at FROM user_settings ORDER BY user_id`).toEqual(before);
  });
});
