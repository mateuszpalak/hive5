import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SERVER_SRC } from '../src/core/config.ts';
import { createDb, type Db } from '../src/core/db.ts';
import { collectMigrations, runMigrations } from '../src/core/migrate.ts';
import { createTestDatabase, dropDatabase } from './test-db.ts';

describe('A2A scoped tokens migration (853 a2a)', () => {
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

  it('keeps /a2a access only for the API tokens that are valid at the upgrade', async () => {
    const all = await collectMigrations({ coreDir: join(SERVER_SRC, 'core/migrations'), modulesDir: join(SERVER_SRC, 'modules') });
    await runMigrations(
      db,
      all.filter((m) => m.id !== '853_a2a_scoped_tokens'),
    );
    const [user] = await db<{ id: string }[]>`INSERT INTO users (email, name) VALUES ('a@x.example', 'A') RETURNING id`;
    const session = async (client: string, state: 'valid' | 'expired' | 'revoked') => {
      const [row] = await db<{ id: string }[]>`
        INSERT INTO sessions (user_id, token_hash, client, name, expires_at, revoked_at)
        VALUES (${user!.id}, ${`${client}-${state}`}, ${client}, '', now() + ${state === 'expired' ? '-1 day' : '1 day'}::interval, ${state === 'revoked' ? new Date() : null})
        RETURNING id`;
      return row!.id;
    };
    const valid = await session('api', 'valid');
    await session('api', 'expired');
    await session('api', 'revoked');
    await session('web', 'valid');

    expect((await runMigrations(db, all)).applied).toEqual(['853_a2a_scoped_tokens']);
    expect((await db<{ sessionId: string }[]>`SELECT session_id FROM a2a_legacy_api_tokens`).map((r) => r.sessionId)).toEqual([valid]);
  });
});
