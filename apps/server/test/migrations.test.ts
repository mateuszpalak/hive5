import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SERVER_SRC } from '../src/core/config.ts';
import { createDb, pgTimestampToIso, type Db } from '../src/core/db.ts';
import { collectMigrations, MigrationError, runMigrations } from '../src/core/migrate.ts';
import { createTestDatabase, dropDatabase } from './test-db.ts';

async function tree(files: Record<string, string>): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), 'hive-mig-'));
  for (const [path, content] of Object.entries(files)) {
    await mkdir(join(root, path, '..'), { recursive: true });
    await writeFile(join(root, path), content);
  }
  return root;
}

describe('collectMigrations', () => {
  const roots: string[] = [];
  afterAll(async () => {
    for (const r of roots) await rm(r, { recursive: true, force: true });
  });

  it('orders core and module migrations globally by number', async () => {
    const root = await tree({
      'core/000_core_a.sql': 'SELECT 1;',
      'modules/tasks/migrations/400_tasks_init.sql': 'SELECT 4;',
      'modules/chat/migrations/101_chat_more.sql': 'SELECT 2;',
      'modules/chat/migrations/100_chat_init.sql': 'SELECT 1;',
      'modules/empty/README.md': 'no migrations',
    });
    roots.push(root);
    const list = await collectMigrations({ coreDir: join(root, 'core'), modulesDir: join(root, 'modules') });
    expect(list.map((m) => m.id)).toEqual(['000_core_a', '100_chat_init', '101_chat_more', '400_tasks_init']);
    expect(list[1]!.module).toBe('chat');
    expect(list[1]!.checksum).toMatch(/^[a-f0-9]{64}$/);
  });

  it.each([
    ['bad name', { 'modules/chat/migrations/1_chat.sql': '' }, /pattern/],
    ['module mismatch', { 'modules/chat/migrations/100_tasks_init.sql': '' }, /must have the module "chat" in its name/],
    ['out of range', { 'modules/chat/migrations/200_chat_init.sql': '' }, /outside the range 100-199/],
    ['unknown module outside 800-999', { 'modules/extra/migrations/100_extra_init.sql': '' }, /outside the range 800-999/],
    ['duplicate number', { 'core/005_core_a.sql': '', 'core/005_core_b.sql': '' }, /Duplicate migration number/],
  ])('rejects %s', async (_label, files, message) => {
    const root = await tree(files);
    roots.push(root);
    await expect(collectMigrations({ coreDir: join(root, 'core'), modulesDir: join(root, 'modules') })).rejects.toThrow(message);
  });

  it('accepts the repository migrations', async () => {
    const list = await collectMigrations({ coreDir: join(SERVER_SRC, 'core/migrations'), modulesDir: join(SERVER_SRC, 'modules') });
    expect(list[0]!.id).toBe('000_core_extensions');
  });
});

describe('runMigrations', () => {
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

  const mig = (id: string, sql: string) => ({
    id,
    number: Number(id.slice(0, 3)),
    module: 'core',
    path: id,
    sql,
    checksum: id + sql.length,
  });

  it('applies core migrations once and is idempotent', async () => {
    const list = await collectMigrations({ coreDir: join(SERVER_SRC, 'core/migrations'), modulesDir: '/nonexistent' });
    const first = await runMigrations(db, list);
    expect(first.applied).toEqual(list.map((m) => m.id));
    const second = await runMigrations(db, list);
    expect(second.applied).toEqual([]);
    expect(second.skipped).toBe(list.length);

    const tables = await db<{ tablename: string }[]>`SELECT tablename FROM pg_tables WHERE schemaname = 'public'`;
    expect(tables.map((t) => t.tablename)).toEqual(expect.arrayContaining(['users', 'orgs', 'org_members', 'projects', 'sessions', 'user_settings', 'audit_log', 'schema_migrations']));
    const ext = await db<{ extname: string }[]>`SELECT extname FROM pg_extension`;
    expect(ext.map((e) => e.extname)).toEqual(expect.arrayContaining(['vector', 'unaccent', 'pg_trgm']));
  });

  it('provides the "hive" full-text configuration with accent folding', async () => {
    const [row] = await db<{ match: boolean }[]>`
      SELECT to_tsvector('hive', 'Zażółć gęślą jaźń') @@ websearch_to_tsquery('hive', 'zazolc gesla') AS match`;
    expect(row!.match).toBe(true);
  });

  it('returns timestamps as ISO strings and camelCase columns', async () => {
    const [row] = await db<{ createdAt: string }[]>`SELECT now() AS created_at`;
    expect(row!.createdAt).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
  });

  it('rejects edited migrations and rolls back failing ones', async () => {
    await runMigrations(db, [mig('900_core_x', 'CREATE TABLE t_x (id int);')]);
    await expect(runMigrations(db, [{ ...mig('900_core_x', 'CREATE TABLE t_x (id int);'), checksum: 'changed' }])).rejects.toThrow(MigrationError);

    await expect(runMigrations(db, [mig('901_core_ok', 'CREATE TABLE t_ok (id int);'), mig('902_core_bad', 'CREATE TABLE nope (')])).rejects.toThrow(/902_core_bad/);
    const [row] = await db<{ exists: boolean }[]>`SELECT to_regclass('t_ok') IS NOT NULL AS exists`;
    expect(row!.exists).toBe(false);
  });

  it('serializes concurrent runners', async () => {
    const list = [mig('910_core_c', 'CREATE TABLE t_c (id int);')];
    const results = await Promise.all([runMigrations(db, list), runMigrations(db, list)]);
    expect(results.map((r) => r.applied.length).sort()).toEqual([0, 1]);
  });
});

describe('pgTimestampToIso', () => {
  it.each([
    ['2026-11-25 23:30:00.123+00', '2026-11-25T23:30:00.123Z'],
    ['2026-11-25 23:30:00+02', '2026-11-25T21:30:00.000Z'],
    ['2026-11-25 23:30:00.5+05:30', '2026-11-25T18:00:00.500Z'],
    ['2026-11-25 23:30:00', '2026-11-25T23:30:00.000Z'],
    ['infinity', 'infinity'],
  ])('%s → %s', (input, expected) => {
    expect(pgTimestampToIso(input)).toBe(expected);
  });
});
