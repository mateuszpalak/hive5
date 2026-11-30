import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SERVER_SRC } from '../src/core/config.ts';
import { createDb, type Db } from '../src/core/db.ts';
import { collectMigrations, runMigrations } from '../src/core/migrate.ts';
import { createTestDatabase, dropDatabase } from './test-db.ts';

/** PLQ-457 (D36): migration 023 moves a project's Sentry project to its primary repository. */

describe('repository Sentry project migration (023 core)', () => {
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

  it('fills the primary repository from settings.sentryProject, keeps the settings, idempotently', async () => {
    const all = await collectMigrations({ coreDir: join(SERVER_SRC, 'core/migrations'), modulesDir: join(SERVER_SRC, 'modules') });
    const target = all.find((m) => m.id === '023_core_repo_sentry');
    expect(target).toBeDefined();
    await runMigrations(
      db,
      all.filter((m) => m.id !== target!.id),
    );
    const [org] = await db<{ id: string }[]>`INSERT INTO orgs (name, slug) VALUES ('Acme', 'acme') RETURNING id`;
    const orgId = org!.id;
    const project = async (slug: string, settings: Record<string, unknown>) =>
      (await db<{ id: string }[]>`INSERT INTO projects (org_id, name, slug, settings) VALUES (${orgId}, ${slug}, ${slug}, ${db.json(settings as never)}) RETURNING id`)[0]!.id;
    const repo = (projectId: string, slug: string, primary: boolean) =>
      db`INSERT INTO project_repos (org_id, project_id, slug, name, source_kind, source, github_repo, is_primary, position)
         VALUES (${orgId}, ${projectId}, ${slug}, ${slug}, 'github', ${`acme/${slug}`}, ${`acme/${slug}`}, ${primary}, ${primary ? 0 : 1})`;
    const shop = await project('sklep', { sentryProject: ' backend ', githubRepo: 'acme/sklep' });
    await repo(shop, 'sklep', true);
    await repo(shop, 'worker', false);
    const bare = await project('bez-repo', { sentryProject: 'bare' });
    const invalid = await project('zly', { sentryProject: 'not a slug!' });
    await repo(invalid, 'zly', true);
    const none = await project('pusty', {});
    await repo(none, 'pusty', true);

    expect((await runMigrations(db, all)).applied).toEqual(['023_core_repo_sentry']);
    const rows = await db<{ slug: string; sentryProject: string | null }[]>`SELECT slug, sentry_project FROM project_repos ORDER BY slug`;
    expect(rows).toEqual([
      { slug: 'pusty', sentryProject: null },
      { slug: 'sklep', sentryProject: 'backend' },
      { slug: 'worker', sentryProject: null },
      { slug: 'zly', sentryProject: null },
    ]);
    // the project-level setting stays (fallback for projects without repositories)
    const [b] = await db<{ settings: Record<string, unknown> }[]>`SELECT settings FROM projects WHERE id = ${bare}`;
    expect(b!.settings).toEqual({ sentryProject: 'bare' });
    // invalid slugs are refused by the column
    await expect(db`UPDATE project_repos SET sentry_project = 'a b' WHERE slug = 'pusty'`).rejects.toThrow();

    // idempotent: a second run changes nothing
    await db`UPDATE projects SET settings = settings || '{"sentryProject": "changed"}'::jsonb WHERE id = ${shop}`;
    await db.unsafe(target!.sql);
    expect(await db`SELECT slug, sentry_project FROM project_repos ORDER BY slug`).toEqual(rows);
  });
});
