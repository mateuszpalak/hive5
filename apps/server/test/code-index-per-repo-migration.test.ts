import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SERVER_SRC } from '../src/core/config.ts';
import { createDb, type Db } from '../src/core/db.ts';
import { collectMigrations, runMigrations } from '../src/core/migrate.ts';
import { createTestDatabase, dropDatabase } from './test-db.ts';

/**
 * PLQ-454 (D36): migration 705 moves the per-project code index to the project's primary
 * repository (files and chunks included), drops rows of projects without a repository and gives
 * every other existing repository a row that is switched off.
 */
describe('code index per repository migration (705 knowledge)', () => {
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

  it('keeps the index of a project on its primary repository, without re-indexing', async () => {
    const all = await collectMigrations({ coreDir: join(SERVER_SRC, 'core/migrations'), modulesDir: join(SERVER_SRC, 'modules') });
    const target = all.find((m) => m.id === '705_knowledge_code_per_repo');
    expect(target).toBeTruthy();
    await runMigrations(
      db,
      all.filter((m) => m.id !== target!.id),
    );

    const [org] = await db<{ id: string }[]>`INSERT INTO orgs (name, slug) VALUES ('Acme', 'acme') RETURNING id`;
    const orgId = org!.id;
    const project = async (slug: string) => (await db<{ id: string }[]>`INSERT INTO projects (org_id, name, slug) VALUES (${orgId}, ${slug}, ${slug}) RETURNING id`)[0]!.id;
    const repo = async (projectId: string, slug: string, primary: boolean) =>
      (
        await db<{ id: string }[]>`
          INSERT INTO project_repos (org_id, project_id, slug, name, source_kind, source, github_repo, is_primary, position)
          VALUES (${orgId}, ${projectId}, ${slug}, ${slug}, 'github', ${`acme/${slug}`}, ${`acme/${slug}`}, ${primary}, ${primary ? 0 : 1}) RETURNING id`
      )[0]!.id;
    const shop = await project('sklep');
    const shopMain = await repo(shop, 'sklep', true);
    const shopExtra = await repo(shop, 'platnosci', false);
    const off = await project('wylaczony');
    const offMain = await repo(off, 'wylaczony', true);
    const none = await project('pusty');

    // the per-project index as it was before PLQ-454
    await db`INSERT INTO knowledge_code_repos (project_id, org_id, enabled, source, status, indexed_commit, files, bytes)
      VALUES (${shop}, ${orgId}, true, 'github:acme/sklep#c1', 'ready', 'abc123', 1, 10)`;
    await db`INSERT INTO knowledge_code_repos (project_id, org_id, enabled, status) VALUES (${none}, ${orgId}, true, 'no-repo')`;
    const [file] = await db<{ id: string }[]>`
      INSERT INTO knowledge_code_files (project_id, org_id, path, language, blob_sha, size, lines) VALUES (${shop}, ${orgId}, 'src/a.ts', 'ts', 'sha1', 10, 1) RETURNING id`;
    await db`INSERT INTO knowledge_code_chunks (file_id, project_id, org_id, path, language, chunk_index, start_line, end_line, content)
      VALUES (${file!.id}, ${shop}, ${orgId}, 'src/a.ts', 'ts', 0, 1, 1, 'export const a = 1')`;

    expect((await runMigrations(db, all)).applied).toEqual(['705_knowledge_code_per_repo']);

    const rows = await db<{ repoId: string; projectId: string; enabled: boolean; status: string; source: string; indexedCommit: string | null }[]>`
      SELECT repo_id, project_id, enabled, status, source, indexed_commit FROM knowledge_code_repos ORDER BY enabled DESC, repo_id`;
    expect(rows.find((r) => r.repoId === shopMain)).toMatchObject({ projectId: shop, enabled: true, status: 'ready', source: 'github:acme/sklep#c1', indexedCommit: 'abc123' });
    expect(rows.find((r) => r.repoId === shopExtra)).toMatchObject({ projectId: shop, enabled: false });
    expect(rows.find((r) => r.repoId === offMain)).toMatchObject({ projectId: off, enabled: false });
    expect(rows.some((r) => r.projectId === none)).toBe(false);
    expect(rows).toHaveLength(3);

    expect(await db`SELECT repo_id, path FROM knowledge_code_files`).toEqual([{ repoId: shopMain, path: 'src/a.ts' }]);
    expect(await db`SELECT repo_id, content FROM knowledge_code_chunks`).toEqual([{ repoId: shopMain, content: 'export const a = 1' }]);

    // the repository owns its index now: deleting it removes rows, files and chunks
    await db`DELETE FROM project_repos WHERE id = ${shopMain}`;
    expect((await db<{ n: number }[]>`SELECT count(*)::int AS n FROM knowledge_code_chunks`)[0]!.n).toBe(0);
    expect((await db<{ n: number }[]>`SELECT count(*)::int AS n FROM knowledge_code_repos WHERE repo_id = ${shopMain}`)[0]!.n).toBe(0);
  });
});
