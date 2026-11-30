import { createHash } from 'node:crypto';
import { existsSync } from 'node:fs';
import { readdir, readFile } from 'node:fs/promises';
import { basename, join } from 'node:path';
import type { Db } from './db.ts';
import type { Logger } from './logger.ts';

/**
 * Migration numbering ranges. A migration file is `NNN_<module>_<description>.sql`
 * (e.g. `100_chat_init.sql`). Files are applied once, in global numeric order across all modules.
 * All pending migrations run in ONE transaction (all-or-nothing, so no CREATE INDEX CONCURRENTLY),
 * each inside a savepoint. Applied files are immutable (checksum verified).
 */
export const MIGRATION_RANGES: Record<string, [number, number]> = {
  core: [0, 99],
  chat: [100, 199],
  agents: [200, 299],
  marketplace: [300, 399],
  tasks: [400, 499],
  workflows: [500, 599],
  automations: [600, 699],
  knowledge: [700, 799],
};
/** Modules without a reserved range must use 800-999. */
export const EXTRA_RANGE: [number, number] = [800, 999];

const FILE_RE = /^(\d{3})_([a-z0-9]+)_([a-z0-9_-]+)\.sql$/;

export interface MigrationFile {
  id: string;
  number: number;
  module: string;
  path: string;
  sql: string;
  checksum: string;
}

export class MigrationError extends Error {
  override name = 'MigrationError';
}

async function readDirMigrations(dir: string, owner: string): Promise<MigrationFile[]> {
  if (!existsSync(dir)) return [];
  const files = (await readdir(dir)).filter((f) => f.endsWith('.sql')).sort();
  const out: MigrationFile[] = [];
  for (const file of files) {
    const m = FILE_RE.exec(file);
    if (!m) throw new MigrationError(`${owner}: migration file "${file}" does not match the pattern NNN_<module>_<description>.sql`);
    const number = Number(m[1]);
    const fileModule = m[2]!;
    if (fileModule !== owner) {
      throw new MigrationError(`${owner}: migration "${file}" must have the module "${owner}" in its name (NNN_${owner}_description.sql)`);
    }
    const [lo, hi] = MIGRATION_RANGES[owner] ?? EXTRA_RANGE;
    if (number < lo || number > hi) {
      throw new MigrationError(`${owner}: migration "${file}" is outside the range ${lo}-${hi}`);
    }
    const path = join(dir, file);
    const sql = await readFile(path, 'utf8');
    out.push({
      id: basename(file, '.sql'),
      number,
      module: owner,
      path,
      sql,
      checksum: createHash('sha256').update(sql).digest('hex'),
    });
  }
  return out;
}

/** Collect core migrations + `<modulesDir>/<module>/migrations/*.sql` in global order. */
export async function collectMigrations(opts: { coreDir: string; modulesDir: string }): Promise<MigrationFile[]> {
  const all = await readDirMigrations(opts.coreDir, 'core');
  if (existsSync(opts.modulesDir)) {
    const modules = (await readdir(opts.modulesDir, { withFileTypes: true })).filter((d) => d.isDirectory());
    for (const mod of modules) {
      all.push(...(await readDirMigrations(join(opts.modulesDir, mod.name, 'migrations'), mod.name)));
    }
  }
  const seen = new Map<number, string>();
  for (const m of all) {
    const prev = seen.get(m.number);
    if (prev) throw new MigrationError(`Duplicate migration number ${m.number}: ${prev} and ${m.id}`);
    seen.set(m.number, m.id);
  }
  return all.sort((a, b) => a.number - b.number);
}

const LOCK_KEY = 4_829_117; // arbitrary, stable advisory lock id

export interface MigrateResult {
  applied: string[];
  skipped: number;
}

export async function runMigrations(db: Db, migrations: MigrationFile[], log?: Logger): Promise<MigrateResult> {
  await db`
    CREATE TABLE IF NOT EXISTS schema_migrations (
      id text PRIMARY KEY,
      module text NOT NULL,
      checksum text NOT NULL,
      applied_at timestamptz NOT NULL DEFAULT now()
    )`;
  const applied: string[] = [];
  let skipped = 0;
  await db.begin(async (tx) => {
    // Serialize concurrent runners (several server instances / tests) for the whole run.
    await tx`SELECT pg_advisory_xact_lock(${LOCK_KEY})`;
    const rows = await tx<{ id: string; checksum: string }[]>`SELECT id, checksum FROM schema_migrations`;
    const done = new Map(rows.map((r) => [r.id, r.checksum]));
    for (const m of migrations) {
      const prev = done.get(m.id);
      if (prev !== undefined) {
        if (prev !== m.checksum) {
          throw new MigrationError(`Migration ${m.id} was changed after it was applied (checksum). Add a new migration instead of editing the old one.`);
        }
        skipped++;
        continue;
      }
      try {
        await tx.savepoint(async (sp) => {
          await sp.unsafe(m.sql);
          await sp`INSERT INTO schema_migrations (id, module, checksum) VALUES (${m.id}, ${m.module}, ${m.checksum})`;
        });
      } catch (err) {
        throw new MigrationError(`Migration ${m.id} failed: ${(err as Error).message}`);
      }
      applied.push(m.id);
      log?.info({ migration: m.id }, 'migration applied');
    }
  });
  return { applied, skipped };
}
