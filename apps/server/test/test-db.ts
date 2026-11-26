import { join } from 'node:path';
import postgres from 'postgres';
import { SERVER_SRC, loadDotEnv } from '../src/core/config.ts';
import { createDb, databaseName, withDatabase } from '../src/core/db.ts';
import { collectMigrations, runMigrations } from '../src/core/migrate.ts';

/**
 * Test databases live on the docker postgres (127.0.0.1:5442). Every `npm test` run creates a
 * migrated template database `hive_tpl_<run>` once (global setup), and every test file clones it
 * into its own database (`createTestDatabase()`), so test files and parallel test runs (several
 * module agents at once) never share state.
 */
export function testServerUrl(): string {
  loadDotEnv();
  if (process.env['TEST_DATABASE_URL']) return process.env['TEST_DATABASE_URL'];
  const password = process.env['POSTGRES_PASSWORD'] || 'hive';
  return `postgres://hive:${encodeURIComponent(password)}@127.0.0.1:5442/hive_test`;
}

export function adminSql(url = testServerUrl()) {
  return postgres(withDatabase(url, 'postgres'), { max: 1, onnotice: () => {} });
}

const RUN_PREFIX = 'hive_t';

export function newRunId(): string {
  return `${Math.floor(Date.now() / 1000)}_${Math.random().toString(36).slice(2, 8)}`;
}

/** Drop leftovers of crashed runs (older than 2h). */
export async function dropStaleDatabases(admin: postgres.Sql): Promise<void> {
  const rows = await admin<{ datname: string }[]>`
    SELECT datname FROM pg_database WHERE datname LIKE 'hive\\_t\\_%' OR datname LIKE 'hive\\_tpl\\_%'`;
  const cutoff = Date.now() / 1000 - 2 * 3600;
  for (const { datname } of rows) {
    const ts = Number(/_(\d{10})_/.exec(datname)?.[1] ?? 0);
    if (ts && ts < cutoff) await admin.unsafe(`DROP DATABASE IF EXISTS "${datname}" WITH (FORCE)`);
  }
}

export async function createTemplate(runId: string, url = testServerUrl()): Promise<string> {
  const admin = adminSql(url);
  const name = `hive_tpl_${runId}`;
  try {
    await dropStaleDatabases(admin);
    await admin.unsafe(`CREATE DATABASE "${name}"`);
  } finally {
    await admin.end();
  }
  const db = createDb(withDatabase(url, name), { max: 1 });
  try {
    const migrations = await collectMigrations({ coreDir: join(SERVER_SRC, 'core/migrations'), modulesDir: join(SERVER_SRC, 'modules') });
    await runMigrations(db, migrations);
  } finally {
    await db.end();
  }
  return withDatabase(url, name);
}

export async function dropDatabase(url: string): Promise<void> {
  const admin = adminSql(url);
  try {
    await admin.unsafe(`DROP DATABASE IF EXISTS "${databaseName(url)}" WITH (FORCE)`);
  } finally {
    await admin.end();
  }
}

/** Clone the run template (or create an empty DB when `empty`). Returns its URL. */
export async function createTestDatabase(templateUrl: string | null, opts: { empty?: boolean } = {}): Promise<string> {
  const admin = adminSql(templateUrl ?? testServerUrl());
  const base = templateUrl ? databaseName(templateUrl).replace(/^hive_tpl_/, '') : newRunId();
  const name = `${RUN_PREFIX}_${base}_${Math.random().toString(36).slice(2, 8)}`;
  try {
    for (let attempt = 0; ; attempt++) {
      try {
        if (opts.empty || !templateUrl) await admin.unsafe(`CREATE DATABASE "${name}"`);
        else await admin.unsafe(`CREATE DATABASE "${name}" TEMPLATE "${databaseName(templateUrl)}"`);
        break;
      } catch (err) {
        // concurrent clones of one template: "source database is being accessed by other users"
        if (attempt >= 20 || !/being accessed by other users/.test((err as Error).message)) throw err;
        await new Promise((r) => setTimeout(r, 100 + Math.random() * 200));
      }
    }
  } finally {
    await admin.end();
  }
  return withDatabase(templateUrl ?? testServerUrl(), name);
}
