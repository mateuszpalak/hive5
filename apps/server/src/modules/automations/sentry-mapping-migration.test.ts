import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SERVER_SRC } from '../../core/config.ts';
import { createDb, type Db } from '../../core/db.ts';
import { collectMigrations, runMigrations } from '../../core/migrate.ts';
import { createTestDatabase, dropDatabase } from '../../../test/test-db.ts';

/** PLQ-599 (PLQ-596 c1): older explicit Sentry rows move into Projects when nothing changes. */
describe('Sentry mapping migration (616 automations)', () => {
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

  it('moves unambiguous rows into the project setting, keeps the rest, idempotently', async () => {
    const all = await collectMigrations({ coreDir: join(SERVER_SRC, 'core/migrations'), modulesDir: join(SERVER_SRC, 'modules') });
    const migration = all.find((m) => m.id === '616_automations_sentry_mapping')!;
    expect(migration).toBeDefined();
    await runMigrations(
      db,
      all.filter((m) => m.id !== migration.id),
    );
    const [org] = await db<{ id: string }[]>`INSERT INTO orgs (name, slug) VALUES ('Acme', 'acme') RETURNING id`;
    const orgId = org!.id;
    const project = async (slug: string, settings: Record<string, unknown> = {}, archived = false) =>
      (
        await db<{ id: string }[]>`
        INSERT INTO projects (org_id, name, slug, settings, archived_at) VALUES (${orgId}, ${slug}, ${slug}, ${db.json(settings as never)}, ${archived ? new Date().toISOString() : null})
        RETURNING id`
      )[0]!.id;
    const repo = async (projectId: string, slug: string, sentryProject: string) => {
      await db`
        INSERT INTO project_repos (org_id, project_id, slug, name, role, source_kind, source, sentry_project, is_primary, position)
        VALUES (${orgId}, ${projectId}, ${slug}, ${slug}, 'other', 'url', ${`https://example.com/${slug}.git`}, ${sentryProject}, false, 0)`;
    };
    const empty = await project('empty');
    const same = await project('same', { sentryProject: 'Same' });
    const busy = await project('busy', { sentryProject: 'other' });
    const withRepo = await project('with-repo');
    await repo(withRepo, 'api', 'api-errors');
    await repo(withRepo, 'web', 'web-errors');
    const foreign = await project('foreign');
    await project('claimed', { sentryProject: 'claimed' });
    const archived = await project('archived', {}, true);
    const twice = await project('twice');
    const entries = [
      { projectId: empty, sentryProject: 'fresh' }, // → empty.settings.sentryProject
      { projectId: empty, sentryProject: 'second' }, // the project already took "fresh" → stays
      { projectId: same, sentryProject: 'same' }, // already the project setting → dropped
      { projectId: busy, sentryProject: 'mine' }, // the project has another one → stays
      { projectId: withRepo, sentryProject: 'API-errors' }, // only this project's repository names it → dropped
      { projectId: foreign, sentryProject: 'web-errors' }, // another project's repository names it → stays
      { projectId: foreign, sentryProject: 'claimed' }, // another project's setting names it → stays
      { projectId: archived, sentryProject: 'old' }, // archived project → stays
      { projectId: twice, sentryProject: 'dup' }, // two projects for one Sentry project → both stay
      { projectId: empty, sentryProject: 'dup' },
      { projectId: '00000000-0000-4000-8000-000000000000', sentryProject: 'ghost' }, // unknown project → stays
    ];
    await db`INSERT INTO automation_integrations (org_id, slug, enabled, settings) VALUES (${orgId}, 'sentry', true, ${db.json({ projects: entries, other: 1 } as never)})`;
    // an org whose rows all move: the key disappears
    const [org2] = await db<{ id: string }[]>`INSERT INTO orgs (name, slug) VALUES ('Beta', 'beta') RETURNING id`;
    const [p2] = await db<{ id: string }[]>`INSERT INTO projects (org_id, name, slug) VALUES (${org2!.id}, 'b', 'b') RETURNING id`;
    await db`INSERT INTO automation_integrations (org_id, slug, enabled, settings) VALUES (${org2!.id}, 'sentry', true, ${db.json({ projects: [{ projectId: p2!.id, sentryProject: 'beta' }] } as never)})`;

    const kept = [entries[1], entries[3], entries[5], entries[6], entries[7], entries[8], entries[9], entries[10]];
    for (let run = 0; run < 2; run++) {
      await db.unsafe(migration.sql);
      const [row] = await db<{ settings: Record<string, unknown> }[]>`SELECT settings FROM automation_integrations WHERE org_id = ${orgId} AND slug = 'sentry'`;
      expect(row!.settings).toEqual({ projects: kept, other: 1 });
      const settings = Object.fromEntries(
        (await db<{ slug: string; value: string | null }[]>`SELECT slug, settings ->> 'sentryProject' AS value FROM projects WHERE org_id = ${orgId}`).map((r) => [r.slug, r.value]),
      );
      expect(settings).toMatchObject({ empty: 'fresh', same: 'Same', busy: 'other', 'with-repo': null, foreign: null, claimed: 'claimed', archived: null, twice: null });
      const [beta] = await db<{ settings: Record<string, unknown> }[]>`SELECT settings FROM automation_integrations WHERE org_id = ${org2!.id}`;
      expect(beta!.settings).toEqual({});
      const [bp] = await db<{ value: string }[]>`SELECT settings ->> 'sentryProject' AS value FROM projects WHERE id = ${p2!.id}`;
      expect(bp!.value).toBe('beta');
    }
  });
});
