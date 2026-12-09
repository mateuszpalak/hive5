import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SERVER_SRC } from '../src/core/config.ts';
import { createDb, type Db } from '../src/core/db.ts';
import { collectMigrations, runMigrations } from '../src/core/migrate.ts';
import { createTestDatabase, dropDatabase } from './test-db.ts';

/** PLQ-640 (D86): migration 893 moves the org-level preview flag `channel-canvas` to the module switch. */

describe('canvas module from the preview flag (893 canvas)', () => {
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

  it('turns the canvas module off once for an org that switched the flag off, and removes the flag rows', async () => {
    const all = await collectMigrations({ coreDir: join(SERVER_SRC, 'core/migrations'), modulesDir: join(SERVER_SRC, 'modules') });
    const target = all.find((m) => m.id === '893_canvas_module_from_preview_flag');
    expect(target).toBeDefined();
    await runMigrations(
      db,
      all.filter((m) => m.id !== target!.id),
    );
    const org = async (slug: string) => (await db<{ id: string }[]>`INSERT INTO orgs (name, slug) VALUES (${slug}, ${slug}) RETURNING id`)[0]!.id;
    const flagOff = await org('flag-off');
    const flagOn = await org('flag-on');
    const already = await org('already-stored');
    const untouched = await org('no-flag');
    await db`INSERT INTO org_feature_flags (org_id, feature_id, enabled) VALUES
      (${flagOff}, 'channel-canvas', false), (${flagOn}, 'channel-canvas', true), (${already}, 'channel-canvas', false), (${untouched}, 'inbox', false)`;
    // an admin already chose the module state: it wins over the old flag
    await db`INSERT INTO org_modules (org_id, module_id, enabled) VALUES (${already}, 'canvas', true)`;

    expect((await runMigrations(db, all)).applied).toEqual(['893_canvas_module_from_preview_flag']);
    const modules = async () => db<{ orgId: string; moduleId: string; enabled: boolean }[]>`SELECT org_id, module_id, enabled FROM org_modules ORDER BY org_id, module_id`;
    const state = await modules();
    expect(state.filter((r) => r.orgId === flagOff)).toEqual([{ orgId: flagOff, moduleId: 'canvas', enabled: false }]);
    expect(state.filter((r) => r.orgId === already)).toEqual([{ orgId: already, moduleId: 'canvas', enabled: true }]);
    // no row = on (D86)
    expect(state.filter((r) => r.orgId === flagOn || r.orgId === untouched)).toEqual([]);
    // the canvas flag rows are gone, other flags stay
    expect(await db`SELECT org_id, feature_id, enabled FROM org_feature_flags ORDER BY org_id`).toEqual([{ orgId: untouched, featureId: 'inbox', enabled: false }]);

    // idempotent: a second run changes nothing
    await db.unsafe(target!.sql);
    expect(await modules()).toEqual(state);
  });
});
