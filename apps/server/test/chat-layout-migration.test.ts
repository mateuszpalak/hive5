import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SERVER_SRC } from '../src/core/config.ts';
import { createDb, type Db } from '../src/core/db.ts';
import { collectMigrations, runMigrations } from '../src/core/migrate.ts';
import { createTestDatabase, dropDatabase } from './test-db.ts';

/** D72: migration 031 moves a chat appearance saved as 'flat' before the version marker to bubbles. */

describe('chat layout bubbles migration (031 core)', () => {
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

  it('moves an unversioned flat layout to bubbles once and leaves everything else alone', async () => {
    const all = await collectMigrations({ coreDir: join(SERVER_SRC, 'core/migrations'), modulesDir: join(SERVER_SRC, 'modules') });
    const target = all.find((m) => m.id === '031_core_chat_layout_bubbles');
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
    const oldFlat = await user('a@x.example', { theme: 'dark', chatAppearance: { layout: 'flat', textSize: 'l', density: 'compact', wallpaper: 'meadow' } });
    const chosenFlat = await user('b@x.example', { chatAppearance: { layout: 'flat', textSize: 'm', density: 'comfortable', wallpaper: 'none', version: 2 } });
    const bubbles = await user('c@x.example', { chatAppearance: { layout: 'bubbles', textSize: 's', density: 'comfortable', wallpaper: 'none' } });
    const missing = await user('d@x.example', { theme: 'light', locale: 'pl' });
    const noLayout = await user('e@x.example', { chatAppearance: { textSize: 'l' } });
    const odd = await user('f@x.example', { chatAppearance: 'flat' });

    expect((await runMigrations(db, all)).applied).toEqual(['031_core_chat_layout_bubbles']);
    const read = async (id: string) => (await db<{ settings: unknown }[]>`SELECT settings FROM user_settings WHERE user_id = ${id}`)[0]!.settings;
    // old flat (saved before the marker) -> bubbles, other fields kept, marker added
    expect(await read(oldFlat)).toEqual({ theme: 'dark', chatAppearance: { layout: 'bubbles', textSize: 'l', density: 'compact', wallpaper: 'meadow', version: 2 } });
    // flat saved with the marker is a choice and stays
    expect(await read(chosenFlat)).toEqual({ chatAppearance: { layout: 'flat', textSize: 'm', density: 'comfortable', wallpaper: 'none', version: 2 } });
    // bubbles, a missing appearance and odd values are untouched
    expect(await read(bubbles)).toEqual({ chatAppearance: { layout: 'bubbles', textSize: 's', density: 'comfortable', wallpaper: 'none' } });
    expect(await read(missing)).toEqual({ theme: 'light', locale: 'pl' });
    expect(await read(noLayout)).toEqual({ chatAppearance: { textSize: 'l' } });
    expect(await read(odd)).toEqual({ chatAppearance: 'flat' });

    // idempotent: a second run changes nothing
    const before = await db`SELECT user_id, settings, updated_at FROM user_settings ORDER BY user_id`;
    await db.unsafe(target!.sql);
    expect(await db`SELECT user_id, settings, updated_at FROM user_settings ORDER BY user_id`).toEqual(before);

    // a person who switches back to flat afterwards keeps it (the client saves it with the marker)
    await db`UPDATE user_settings SET settings = jsonb_set(settings, '{chatAppearance,layout}', '"flat"') WHERE user_id = ${oldFlat}`;
    await db.unsafe(target!.sql);
    expect(await read(oldFlat)).toEqual({ theme: 'dark', chatAppearance: { layout: 'flat', textSize: 'l', density: 'compact', wallpaper: 'meadow', version: 2 } });
  });
});
