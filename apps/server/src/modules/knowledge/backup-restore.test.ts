import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SERVER_SRC } from '../../core/config.ts';
import { createDb, type Db } from '../../core/db.ts';
import { createLogger } from '../../core/logger.ts';
import { collectMigrations, runMigrations, type MigrationFile } from '../../core/migrate.ts';
import { pgToolsMissing, runPgTool } from '../../../test/pg-tools.ts';
import { createTestDatabase, dropDatabase } from '../../../test/test-db.ts';
import { Embedder } from './semantic/embedder.ts';
import { createFakeBackend } from './semantic/fake-embedder.ts';
import { createSemanticIndexer } from './semantic/indexer.ts';

const FIX = '709_knowledge_embed_hash_search_path';
const EMPTY_SEARCH_PATH = "SELECT pg_catalog.set_config('search_path', '', false);";
const PUBLIC_SEARCH_PATH = "SELECT pg_catalog.set_config('search_path', 'public', false);";

type Format = 'plain' | 'custom';
const FORMATS: Format[] = ['plain', 'custom'];
type Dumps = Record<Format, Buffer>;

async function dump(url: string): Promise<Dumps> {
  return { plain: await runPgTool('pg_dump', url, []), custom: await runPgTool('pg_dump', url, ['-Fc']) };
}

const restoreSql = (url: string, sql: Buffer) => runPgTool('psql', url, ['-q', '-v', 'ON_ERROR_STOP=1', '--single-transaction'], sql);

async function restore(format: Format, url: string, data: Buffer): Promise<void> {
  if (format === 'plain') await restoreSql(url, data);
  else await runPgTool('pg_restore', url, ['--no-owner', '--exit-on-error', '--single-transaction', '-d', new URL(url).pathname.slice(1)], data);
}

async function restoreWithPublicSearchPath(format: Format, url: string, data: Buffer): Promise<void> {
  const sql = format === 'plain' ? data : await runPgTool('pg_restore', url, ['--no-owner', '-f', '-'], data);
  const text = sql.toString('utf8');
  expect(text.split(EMPTY_SEARCH_PATH)).toHaveLength(2);
  await restoreSql(url, Buffer.from(text.replace(EMPTY_SEARCH_PATH, PUBLIC_SEARCH_PATH)));
}

async function schemaOf(url: string): Promise<string> {
  const sql = (await runPgTool('pg_dump', url, ['--schema-only', '--no-owner'])).toString('utf8');
  return sql.replace(/^\\(un)?restrict .*$/gm, '');
}

async function rowCounts(db: Db): Promise<Record<string, number>> {
  const tables = await db<{ name: string }[]>`SELECT tablename AS name FROM pg_tables WHERE schemaname = 'public' ORDER BY tablename`;
  const counts: Record<string, number> = {};
  for (const { name } of tables) counts[name] = (await db<{ n: number }[]>`SELECT count(*)::int AS n FROM ${db(name)}`)[0]!.n;
  return counts;
}

const embedHashes = (db: Db) => db<{ id: string; embedHash: string }[]>`
  SELECT id, embed_hash FROM knowledge_docs UNION ALL SELECT id, embed_hash FROM knowledge_memories ORDER BY id`;

async function embedStaleSources(db: Db): Promise<{ sources: number; embedCalls: number }> {
  const backend = createFakeBackend();
  const embedder = new Embedder(backend);
  const indexer = createSemanticIndexer({
    db,
    log: createLogger({ level: 'silent' }),
    embedder,
    indexKey: 'fake#1',
    batchSize: 16,
    stopped: () => false,
    emitStatus: async () => {},
  });
  const sources = await indexer.drain();
  await embedder.close();
  return { sources, embedCalls: backend.calls.length };
}

async function seed(db: Db): Promise<void> {
  const [org] = await db<{ id: string }[]>`INSERT INTO orgs (name, slug) VALUES ('Acme', 'acme') RETURNING id`;
  const [user] = await db<{ id: string }[]>`INSERT INTO users (email, name) VALUES ('ala@example.com', 'Ala') RETURNING id`;
  const [project] = await db<{ id: string }[]>`INSERT INTO projects (org_id, name, slug) VALUES (${org!.id}, 'Shop', 'shop') RETURNING id`;
  const [repo] = await db<{ id: string }[]>`
    INSERT INTO project_repos (org_id, project_id, slug, name, source_kind, source, github_repo, is_primary, position)
    VALUES (${org!.id}, ${project!.id}, 'shop', 'shop', 'github', 'acme/shop', 'acme/shop', true, 0) RETURNING id`;
  await db`
    INSERT INTO knowledge_docs (org_id, scope_kind, type, title, body, tags, author_kind) VALUES
      (${org!.id}, 'org', 'note', 'Zażółć gęślą jaźń', ${"Line one\nit's a \\ backslash\tand a tab"}, ${['ops', 'two words']}, 'system'),
      (${org!.id}, 'org', 'note', 'No body, no tags', '', '{}', 'system')`;
  await db`
    INSERT INTO knowledge_memories (org_id, owner_kind, owner_id, content, tags) VALUES
      (${org!.id}, 'user', ${user!.id}, 'Prefers short answers', ${['style']}),
      (${org!.id}, 'user', ${user!.id}, 'Works in Łódź', '{}')`;
  await db`INSERT INTO knowledge_code_repos (repo_id, project_id, org_id, enabled, status) VALUES (${repo!.id}, ${project!.id}, ${org!.id}, true, 'ready')`;
  const [file] = await db<{ id: string }[]>`
    INSERT INTO knowledge_code_files (repo_id, project_id, org_id, path, language, blob_sha, size, lines)
    VALUES (${repo!.id}, ${project!.id}, ${org!.id}, 'src/a.ts', 'ts', 'sha1', 10, 1) RETURNING id`;
  await db`
    INSERT INTO knowledge_code_chunks (file_id, repo_id, project_id, org_id, path, language, chunk_index, start_line, end_line, symbol, content)
    VALUES (${file!.id}, ${repo!.id}, ${project!.id}, ${org!.id}, 'src/a.ts', 'ts', 0, 1, 1, 'searchDetailed', 'const searchDetailed = 1')`;
}

describe.skipIf(pgToolsMissing)('backup and restore (needs pg_dump 17, see HIVE_TEST_PG_BIN_DIR in the module README)', () => {
  const databases: { url: string; db: Db }[] = [];
  let migrations: MigrationFile[];
  let source: { url: string; db: Db };
  let hashesBeforeFix: { id: string; embedHash: string }[];
  let dumpsBeforeFix: Dumps;
  let dumps: Dumps;

  async function emptyDatabase() {
    const url = await createTestDatabase(null, { empty: true });
    const entry = { url, db: createDb(url, { max: 1 }) };
    databases.push(entry);
    return entry;
  }

  beforeAll(async () => {
    migrations = await collectMigrations({ coreDir: join(SERVER_SRC, 'core/migrations'), modulesDir: join(SERVER_SRC, 'modules') });
    source = await emptyDatabase();
    await runMigrations(
      source.db,
      migrations.filter((m) => m.id !== FIX),
    );
    await seed(source.db);
    expect(await embedStaleSources(source.db)).toMatchObject({ sources: 4 });
    hashesBeforeFix = await embedHashes(source.db);
    dumpsBeforeFix = await dump(source.url);
    await runMigrations(source.db, migrations);
    dumps = await dump(source.url);
  });

  afterAll(async () => {
    for (const { url, db } of databases) {
      await db.end();
      await dropDatabase(url);
    }
  });

  it('the migration keeps every stored embed_hash, computes the same ones and embeds nothing again', async () => {
    expect(hashesBeforeFix).toHaveLength(4);
    expect(await embedHashes(source.db)).toEqual(hashesBeforeFix);
    const recomputed = await source.db`
      SELECT id, knowledge_doc_embed_hash(title, tags, body) AS embed_hash FROM knowledge_docs
      UNION ALL SELECT id, knowledge_memory_embed_hash(tags, content) FROM knowledge_memories ORDER BY id`;
    expect(recomputed).toEqual(hashesBeforeFix);
    expect(await embedStaleSources(source.db)).toEqual({ sources: 0, embedCalls: 0 });
  });

  it.each(FORMATS)('a %s dump restores without errors into an equal database', async (format) => {
    const target = await emptyDatabase();
    await restore(format, target.url, dumps[format]);

    const counts = await rowCounts(target.db);
    expect(counts).toEqual(await rowCounts(source.db));
    expect(counts).toMatchObject({ knowledge_docs: 2, knowledge_memories: 2, knowledge_code_chunks: 1, knowledge_embedding_state: 4 });
    expect(await schemaOf(target.url)).toBe(await schemaOf(source.url));
    expect(await embedHashes(target.db)).toEqual(hashesBeforeFix);
    expect(await runMigrations(target.db, migrations)).toEqual({ applied: [], skipped: migrations.length });
    expect(await embedStaleSources(target.db)).toEqual({ sources: 0, embedCalls: 0 });
  });

  it.each(FORMATS)('a %s dump from before the fix restores with search_path set to public, then upgrades', async (format) => {
    const failed = await emptyDatabase();
    await expect(restore(format, failed.url, dumpsBeforeFix[format])).rejects.toThrow(/function knowledge_tags_text\(text\[\]\) does not exist/);

    const target = await emptyDatabase();
    await restoreWithPublicSearchPath(format, target.url, dumpsBeforeFix[format]);
    expect((await runMigrations(target.db, migrations)).applied).toEqual([FIX]);
    expect(await rowCounts(target.db)).toEqual(await rowCounts(source.db));
    expect(await schemaOf(target.url)).toBe(await schemaOf(source.url));
    expect(await embedHashes(target.db)).toEqual(hashesBeforeFix);
    expect(await embedStaleSources(target.db)).toEqual({ sources: 0, embedCalls: 0 });
  });
});
