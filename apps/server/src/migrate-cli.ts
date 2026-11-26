/** `npm run migrate` — apply pending migrations and print the status. */
import { join } from 'node:path';
import { loadConfig, loadDotEnv, SERVER_SRC } from './core/config.ts';
import { createDb } from './core/db.ts';
import { collectMigrations, runMigrations } from './core/migrate.ts';

loadDotEnv();
const config = loadConfig();
const db = createDb(config.databaseUrl, { max: 1 });
try {
  const migrations = await collectMigrations({ coreDir: join(SERVER_SRC, 'core/migrations'), modulesDir: join(SERVER_SRC, 'modules') });
  const res = await runMigrations(db, migrations);
  console.log(`Zastosowano: ${res.applied.length ? res.applied.join(', ') : '(brak)'}; wcześniej zastosowane: ${res.skipped}`);
} finally {
  await db.end();
}
