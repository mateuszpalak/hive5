import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { Project, ProjectRepo } from '@hive/contracts';
import { SERVER_SRC } from '../src/core/config.ts';
import { createDb, type Db } from '../src/core/db.ts';
import { collectMigrations, runMigrations } from '../src/core/migrate.ts';
import { createTestApp, type TestApp } from './helpers.ts';
import { createTestDatabase, dropDatabase } from './test-db.ts';

/** PLQ-451 (D36): project repositories: data migration, REST API, legacy settings mirror. */

describe('project repositories migration (020 core, 608 automations)', () => {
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

  it('moves repository settings and the GitHub mapping 1:1 into project_repos, idempotently', async () => {
    const all = await collectMigrations({ coreDir: join(SERVER_SRC, 'core/migrations'), modulesDir: join(SERVER_SRC, 'modules') });
    const isNew = (id: string) => id === '020_core_project_repos' || id === '608_automations_github_repos';
    expect(all.filter((m) => isNew(m.id))).toHaveLength(2);
    // the database as it was before this change (023_core_repo_sentry, 237_agents_permission_rules_repo, 406_tasks_repos and 705_knowledge_code_per_repo reference project_repos)
    const later = (id: string) => isNew(id) || id === '023_core_repo_sentry' || id === '237_agents_permission_rules_repo' || id === '406_tasks_repos' || id === '705_knowledge_code_per_repo';
    await runMigrations(
      db,
      all.filter((m) => !later(m.id)),
    );
    const [org] = await db<{ id: string }[]>`INSERT INTO orgs (name, slug) VALUES ('Acme', 'acme') RETURNING id`;
    const orgId = org!.id;
    const project = async (slug: string, settings: Record<string, unknown>) =>
      (await db<{ id: string }[]>`INSERT INTO projects (org_id, name, slug, settings) VALUES (${orgId}, ${slug}, ${slug}, ${db.json(settings as never)}) RETURNING id`)[0]!.id;
    const gh = await project('sklep', { githubRepo: 'acme/sklep', defaultBranch: 'develop', linearTeamId: 'T1' });
    const local = await project('lokalny', { repoPath: '/srv/repos/lokalny', githubRepo: 'acme/lokalny' });
    const viaUrl = await project('url', { repoUrl: 'https://github.com/acme/url-repo.git' });
    const none = await project('pusty', {});
    const mappedOnly = await project('mapowany', {});
    const pathMapped = await project('sciezka', { repoPath: '/srv/repos/sciezka' });
    const second = await project('drugi', { githubRepo: 'acme/drugi' });
    const invalid = await project('zly', { githubRepo: 'not a repo' });
    await db`
      INSERT INTO automation_integrations (org_id, slug, settings) VALUES (${orgId}, 'github', ${db.json({
        defaultRepo: 'acme/default',
        repos: [
          { projectId: mappedOnly, repo: 'acme/mapped' },
          { projectId: pathMapped, repo: 'acme/sciezka' },
          { projectId: second, repo: 'acme/drugi-worker' },
          { projectId: gh, repo: 'ACME/sklep' },
          { projectId: '00000000-0000-4000-8000-000000000000', repo: 'acme/ghost' },
        ],
      } as never)})`;

    const res = await runMigrations(db, all);
    expect(res.applied).toEqual([
      '020_core_project_repos',
      '023_core_repo_sentry',
      '237_agents_permission_rules_repo',
      '406_tasks_repos',
      '608_automations_github_repos',
      '705_knowledge_code_per_repo',
    ]);

    const rows = await db<(ProjectRepo & { projectSlug: string })[]>`
      SELECT p.slug AS project_slug, r.slug, r.name, r.source_kind, r.source, r.github_repo, r.default_branch, r.is_primary AS primary
      FROM project_repos r JOIN projects p ON p.id = r.project_id ORDER BY p.slug, r.is_primary DESC, r.slug`;
    expect(
      rows.map(({ projectSlug, slug, name, sourceKind, source, githubRepo, defaultBranch, primary }) => ({ projectSlug, slug, name, sourceKind, source, githubRepo, defaultBranch, primary })),
    ).toEqual([
      { projectSlug: 'drugi', slug: 'drugi', name: 'drugi', sourceKind: 'github', source: 'acme/drugi', githubRepo: 'acme/drugi', defaultBranch: null, primary: true },
      { projectSlug: 'drugi', slug: 'drugi-worker', name: 'drugi-worker', sourceKind: 'github', source: 'acme/drugi-worker', githubRepo: 'acme/drugi-worker', defaultBranch: null, primary: false },
      { projectSlug: 'lokalny', slug: 'lokalny', name: 'lokalny', sourceKind: 'path', source: '/srv/repos/lokalny', githubRepo: 'acme/lokalny', defaultBranch: null, primary: true },
      { projectSlug: 'mapowany', slug: 'mapowany', name: 'mapped', sourceKind: 'github', source: 'acme/mapped', githubRepo: 'acme/mapped', defaultBranch: null, primary: true },
      { projectSlug: 'sciezka', slug: 'sciezka', name: 'sciezka', sourceKind: 'path', source: '/srv/repos/sciezka', githubRepo: 'acme/sciezka', defaultBranch: null, primary: true },
      { projectSlug: 'sklep', slug: 'sklep', name: 'sklep', sourceKind: 'github', source: 'acme/sklep', githubRepo: 'acme/sklep', defaultBranch: 'develop', primary: true },
      { projectSlug: 'url', slug: 'url', name: 'url-repo', sourceKind: 'url', source: 'https://github.com/acme/url-repo.git', githubRepo: 'acme/url-repo', defaultBranch: null, primary: true },
    ]);
    const settingsOf = async (id: string) => (await db<{ settings: Record<string, unknown> }[]>`SELECT settings FROM projects WHERE id = ${id}`)[0]!.settings;
    // existing settings stay; a repository created from the mapping is mirrored for the agents
    expect(await settingsOf(gh)).toEqual({ githubRepo: 'acme/sklep', defaultBranch: 'develop', linearTeamId: 'T1' });
    expect(await settingsOf(mappedOnly)).toEqual({ githubRepo: 'acme/mapped' });
    expect(await settingsOf(none)).toEqual({});
    expect(await settingsOf(invalid)).toEqual({ githubRepo: 'not a repo' });
    // the explicit mapping is gone from the integration, other settings stay
    const [integration] = await db<{ settings: Record<string, unknown> }[]>`SELECT settings FROM automation_integrations WHERE org_id = ${orgId}`;
    expect(integration!.settings).toEqual({ defaultRepo: 'acme/default' });
    void local;
    void viaUrl;

    // idempotent: running the SQL again changes nothing
    const before = await db`SELECT * FROM project_repos ORDER BY id`;
    for (const m of all.filter((x) => isNew(x.id))) await db.unsafe(m.sql.replace(/CREATE (TABLE|TRIGGER|UNIQUE INDEX|INDEX) [\s\S]*?;\n/g, ''));
    expect(await db`SELECT * FROM project_repos ORDER BY id`).toEqual(before);
  });
});

describe('project repositories API', () => {
  let t: TestApp;
  let owner: string;
  let member: string;
  let project: Project;
  beforeAll(async () => {
    t = await createTestApp();
    owner = (await t.login('owner@example.com', 'Ola')).token;
    member = (await t.login('member@example.com', 'Marek')).token;
    project = (await t.app.inject({ method: 'POST', url: '/api/projects', headers: t.bearer(owner), payload: { name: 'Platforma' } })).json<{ project: Project }>().project;
  });
  afterAll(() => t?.close());

  const base = () => `/api/projects/${project.id}/repos`;
  const list = async (token = owner) => (await t.app.inject({ url: base(), headers: t.bearer(token) })).json<{ repos: ProjectRepo[] }>().repos;
  const settings = async () => (await t.identity.getProject(project.id))!.settings;

  it('the first repository becomes primary and is mirrored into the legacy settings', async () => {
    expect(await list()).toEqual([]);
    const res = await t.app.inject({
      method: 'POST',
      url: base(),
      headers: t.bearer(owner),
      payload: { name: 'payments', source: 'acme/payments', role: 'service', description: 'Płatności', defaultBranch: 'main' },
    });
    expect(res.statusCode).toBe(201);
    expect(res.json<{ repo: ProjectRepo }>().repo).toMatchObject({
      slug: 'payments',
      sourceKind: 'github',
      githubRepo: 'acme/payments',
      role: 'service',
      description: 'Płatności',
      defaultBranch: 'main',
      primary: true,
      projectId: project.id,
      orgId: project.orgId,
    });
    expect(await settings()).toEqual({ githubRepo: 'acme/payments', defaultBranch: 'main' });
  });

  it('adds more repositories; „główne” moves and the mirror follows', async () => {
    const orders = (await t.app.inject({ method: 'POST', url: base(), headers: t.bearer(owner), payload: { name: 'Orders', sourceKind: 'url', source: 'https://github.com/acme/orders.git' } })).json<{
      repo: ProjectRepo;
    }>().repo;
    expect(orders).toMatchObject({ slug: 'orders', githubRepo: 'acme/orders', primary: false, position: 1 });
    expect((await settings()).githubRepo).toBe('acme/payments');

    const moved = await t.app.inject({ method: 'PATCH', url: `${base()}/${orders.id}`, headers: t.bearer(owner), payload: { primary: true, defaultBranch: 'release' } });
    expect(moved.statusCode).toBe(200);
    const repos = await list(member);
    expect(repos.map((r) => [r.slug, r.primary])).toEqual([
      ['orders', true],
      ['payments', false],
    ]);
    expect(await settings()).toEqual({ githubRepo: 'acme/orders', repoUrl: 'https://github.com/acme/orders.git', defaultBranch: 'release' });

    const org = (await t.app.inject({ url: '/api/repos', headers: t.bearer(member) })).json<{ repos: ProjectRepo[] }>().repos;
    expect(org.map((r) => r.slug)).toEqual(['orders', 'payments']);
  });

  it('deleting the primary repository promotes the next one; deleting the last clears the mirror', async () => {
    const [orders, payments] = await list();
    const del = await t.app.inject({ method: 'DELETE', url: `${base()}/${orders!.id}`, headers: t.bearer(owner) });
    expect(del.statusCode).toBe(200);
    expect(del.json<{ repos: ProjectRepo[] }>().repos).toMatchObject([{ id: payments!.id, primary: true }]);
    expect(await settings()).toEqual({ githubRepo: 'acme/payments', defaultBranch: 'main' });
    await t.app.inject({ method: 'DELETE', url: `${base()}/${payments!.id}`, headers: t.bearer(owner) });
    expect(await list()).toEqual([]);
    expect(await settings()).toEqual({});
  });

  it('validates input and refuses duplicates, members and other orgs', async () => {
    const post = (payload: Record<string, unknown>, token = owner) => t.app.inject({ method: 'POST', url: base(), headers: t.bearer(token), payload });
    expect((await post({ name: 'x', source: 'not a repo' })).statusCode).toBe(400);
    expect((await post({ name: 'x', sourceKind: 'url', source: 'ftp://host/x' })).statusCode).toBe(400);
    expect((await post({ name: 'x', sourceKind: 'path', source: 'relative/path' })).statusCode).toBe(400);
    expect((await post({ name: 'x', source: 'acme/x', role: 'boss' })).statusCode).toBe(400);
    expect((await post({ name: 'web', source: 'acme/web' }, member)).statusCode).toBe(403);
    expect((await post({ name: 'web', source: 'acme/web' })).statusCode).toBe(201);
    expect((await post({ name: 'Web', source: 'acme/web2' })).statusCode).toBe(409);
    const [web] = await list();
    expect((await t.app.inject({ method: 'PATCH', url: `${base()}/${web!.id}`, headers: t.bearer(owner), payload: { source: 'nope' } })).statusCode).toBe(400);
    expect((await t.app.inject({ method: 'PATCH', url: `${base()}/${web!.id}`, headers: t.bearer(member), payload: { name: 'x' } })).statusCode).toBe(403);
    expect((await t.app.inject({ method: 'DELETE', url: `${base()}/${web!.id}`, headers: t.bearer(member) })).statusCode).toBe(403);

    // a project of another org is out of reach, and so is a repository through someone else's project
    const [other] = await t.db<{ id: string }[]>`INSERT INTO orgs (name, slug) VALUES ('Inna', 'inna') RETURNING id`;
    const [foreign] = await t.db<{ id: string }[]>`INSERT INTO projects (org_id, name, slug) VALUES (${other!.id}, 'Obcy', 'obcy') RETURNING id`;
    expect((await t.app.inject({ url: `/api/projects/${foreign!.id}/repos`, headers: t.bearer(owner) })).statusCode).toBe(403);
    const mine = (await t.app.inject({ method: 'POST', url: '/api/projects', headers: t.bearer(owner), payload: { name: 'Drugi' } })).json<{ project: Project }>().project;
    expect((await t.app.inject({ method: 'PATCH', url: `/api/projects/${mine.id}/repos/${web!.id}`, headers: t.bearer(owner), payload: { name: 'x' } })).statusCode).toBe(404);
    await t.app.inject({ method: 'DELETE', url: `${base()}/${web!.id}`, headers: t.bearer(owner) });
  });

  it('legacy repository keys in project settings keep driving the primary repository', async () => {
    const created = await t.app.inject({ method: 'POST', url: '/api/projects', headers: t.bearer(owner), payload: { name: 'Stary klient', settings: { githubRepo: 'acme/legacy' } } });
    const legacy = created.json<{ project: Project }>().project;
    const repos = () => t.identity.listProjectRepos(legacy.id);
    expect(await repos()).toMatchObject([{ slug: 'stary-klient', name: 'legacy', sourceKind: 'github', source: 'acme/legacy', primary: true }]);

    await t.app.inject({ method: 'PATCH', url: `/api/projects/${legacy.id}`, headers: t.bearer(owner), payload: { settings: { githubRepo: 'acme/legacy2', defaultBranch: 'dev' } } });
    expect(await repos()).toMatchObject([{ source: 'acme/legacy2', githubRepo: 'acme/legacy2', defaultBranch: 'dev', primary: true }]);
    // other settings leave the repositories alone
    await t.app.inject({ method: 'PATCH', url: `/api/projects/${legacy.id}`, headers: t.bearer(owner), payload: { settings: { sentryProject: 'backend' } } });
    expect(await repos()).toHaveLength(1);
    // clearing the repository removes the primary repository
    const cleared = await t.app.inject({ method: 'PATCH', url: `/api/projects/${legacy.id}`, headers: t.bearer(owner), payload: { settings: { githubRepo: '', defaultBranch: '' } } });
    expect(await repos()).toEqual([]);
    expect(cleared.json<{ project: Project }>().project.settings).toEqual({ sentryProject: 'backend' });
  });

  it('announces repository changes to the org', async () => {
    const seen: string[] = [];
    const off = t.bus.on('project.repos.updated', ({ projectId, repos }) => void seen.push(`${projectId}:${repos.length}`));
    await t.app.inject({ method: 'POST', url: base(), headers: t.bearer(owner), payload: { name: 'gateway', source: 'acme/gateway' } });
    off();
    expect(seen).toEqual([`${project.id}:1`]);
  });
});
