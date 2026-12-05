import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AuthTokenResponse } from '@hive/contracts';
import { SERVER_SRC } from '../src/core/config.ts';
import { createDb, type Db } from '../src/core/db.ts';
import { collectMigrations, runMigrations } from '../src/core/migrate.ts';
import { createTestApp, type TestApp } from './helpers.ts';
import { createTestDatabase, dropDatabase } from './test-db.ts';

/** D76: the first-run onboarding state in the user settings, members creating a project, and migration 035. */

describe('onboarding flow settings and the project step (D76)', () => {
  let t: TestApp;
  let owner: AuthTokenResponse;
  let member: AuthTokenResponse;
  beforeAll(async () => {
    t = await createTestApp();
    owner = await t.login('owner@example.com', 'Olga Owner');
    member = await t.login('member@example.com', 'Marek Member');
  });
  afterAll(() => t.close());

  it('starts a new account without an onboarding state (the flow is shown)', async () => {
    const me = await t.app.inject({ url: '/api/me', headers: t.bearer(member.token) });
    expect(me.json().settings.onboardingFlow).toBeUndefined();
  });

  it('stores a valid onboarding state, refuses a malformed one and removes it with null', async () => {
    const h = t.bearer(member.token);
    const done = { version: 1, completedAt: '2026-12-05T10:00:00.000Z', skipped: ['device', 'team'] };
    const ok = await t.app.inject({ method: 'PATCH', url: '/api/me/settings', headers: h, payload: { onboardingFlow: done } });
    expect(ok.statusCode).toBe(200);
    expect(ok.json().settings.onboardingFlow).toEqual(done);
    for (const bad of [
      'done',
      { completedAt: '2026-12-05T10:00:00.000Z' },
      { version: 1, skipped: ['project'] },
      { version: 1, skipped: ['welcome'] },
      { version: 0 },
      { version: 1, completedAt: 5 },
      { version: 1, extra: true },
    ]) {
      const res = await t.app.inject({ method: 'PATCH', url: '/api/me/settings', headers: h, payload: { onboardingFlow: bad } });
      expect(res.statusCode, JSON.stringify(bad)).toBe(400);
    }
    const kept = await t.app.inject({ url: '/api/me', headers: h });
    expect(kept.json().settings.onboardingFlow).toEqual(done);
    // "Run the setup again": the whole state is replaced (the merge is shallow), so completedAt is gone
    const reopened = await t.app.inject({ method: 'PATCH', url: '/api/me/settings', headers: h, payload: { onboardingFlow: { version: 1, reopenedAt: '2026-12-06T08:00:00.000Z' } } });
    expect(reopened.json().settings.onboardingFlow).toEqual({ version: 1, reopenedAt: '2026-12-06T08:00:00.000Z' });
    const cleared = await t.app.inject({ method: 'PATCH', url: '/api/me/settings', headers: h, payload: { onboardingFlow: null } });
    expect(cleared.json().settings.onboardingFlow).toBeUndefined();
  });

  it('lets a member create a project without a repository, and only admins give it one', async () => {
    const asMember = t.bearer(member.token);
    const created = await t.app.inject({ method: 'POST', url: '/api/projects', headers: asMember, payload: { name: 'Member project' } });
    expect(created.statusCode).toBe(201);
    expect(created.json().project.name).toBe('Member project');
    const withRepo = await t.app.inject({ method: 'POST', url: '/api/projects', headers: asMember, payload: { name: 'Repo project', settings: { githubRepo: 'acme/web' } } });
    expect(withRepo.statusCode).toBe(403);
    const asOwner = t.bearer(owner.token);
    const ownerRepo = await t.app.inject({ method: 'POST', url: '/api/projects', headers: asOwner, payload: { name: 'Owner project', settings: { githubRepo: 'acme/web' } } });
    expect(ownerRepo.statusCode).toBe(201);
    expect(ownerRepo.json().project.settings.githubRepo).toBe('acme/web');
    // editing and archiving stay with admins
    const edit = await t.app.inject({ method: 'PATCH', url: `/api/projects/${created.json().project.id}`, headers: asMember, payload: { name: 'Renamed' } });
    expect(edit.statusCode).toBe(403);
  });
});

describe('onboarding for existing accounts migration (035 core)', () => {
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

  it('marks every account that exists before D76 as done, once, and leaves stored states alone', async () => {
    const all = await collectMigrations({ coreDir: join(SERVER_SRC, 'core/migrations'), modulesDir: join(SERVER_SRC, 'modules') });
    const target = all.find((m) => m.id === '035_core_onboarding_existing_users');
    expect(target).toBeDefined();
    await runMigrations(
      db,
      all.filter((m) => m.id !== target!.id),
    );
    const user = async (email: string, settings?: unknown) => {
      const [u] = await db<{ id: string }[]>`INSERT INTO users (email, name) VALUES (${email}, ${email}) RETURNING id`;
      if (settings !== undefined) await db`INSERT INTO user_settings (user_id, settings) VALUES (${u!.id}, ${db.json(settings as never)})`;
      return u!.id;
    };
    const withProject = await user('a@x.example', { theme: 'dark', currentProjectId: '11111111-1111-4111-8111-111111111111', onboarding: { org: { dismissed: true } } });
    const noRow = await user('b@x.example');
    const stored = await user('c@x.example', { onboardingFlow: { version: 1, reopenedAt: '2026-12-06T08:00:00.000Z' } });
    const odd = await user('d@x.example', [1]);

    expect((await runMigrations(db, all)).applied).toEqual(['035_core_onboarding_existing_users']);
    const read = async (id: string) => (await db<{ settings: Record<string, unknown> }[]>`SELECT settings FROM user_settings WHERE user_id = ${id}`)[0]?.settings;
    const marked = (s: Record<string, unknown> | undefined) => s?.['onboardingFlow'] as { version: number; completedAt: string; existing: boolean } | undefined;

    const a = await read(withProject);
    expect(a).toMatchObject({ theme: 'dark', currentProjectId: '11111111-1111-4111-8111-111111111111', onboarding: { org: { dismissed: true } } });
    expect(marked(a)).toMatchObject({ version: 1, existing: true });
    expect(Number.isFinite(Date.parse(marked(a)!.completedAt))).toBe(true);
    // an account without settings gets a row with the mark
    expect(marked(await read(noRow))).toMatchObject({ version: 1, existing: true });
    // a stored state (a reopened flow) and odd values are untouched
    expect(await read(stored)).toEqual({ onboardingFlow: { version: 1, reopenedAt: '2026-12-06T08:00:00.000Z' } });
    expect(await read(odd)).toEqual([1]);

    // idempotent: a second run changes nothing
    const before = await db`SELECT user_id, settings, updated_at FROM user_settings ORDER BY user_id`;
    await db.unsafe(target!.sql);
    expect(await db`SELECT user_id, settings, updated_at FROM user_settings ORDER BY user_id`).toEqual(before);
  });
});
