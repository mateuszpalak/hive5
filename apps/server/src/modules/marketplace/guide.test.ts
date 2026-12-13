import { cp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { GUIDE_AGENT_SLUG, GUIDE_SKILL_SLUG, type AgentDetails, type AuthTokenResponse } from '@hive/contracts';
import { createTestApp, type TestApp } from '../../../test/helpers.ts';
import { writeFakePlugins } from '../../../test/fake-provider.ts';
import { createFixture, REPO_ROOT, type Fixture } from './test-fixtures.ts';

let t: TestApp;
let fx: Fixture;
let pluginsDir: string;
let owner: AuthTokenResponse;
let member: AuthTokenResponse;
let orgId: string;

const GUIDE_VERSIONS = (await readdir(join(REPO_ROOT, 'catalog', 'agents', GUIDE_AGENT_SLUG))).sort((a, b) => a.localeCompare(b, 'en', { numeric: true }));

async function call<T>(token: string, method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, payload?: object): Promise<{ status: number; body: T }> {
  const res = await t.app.inject({ method, url, headers: t.bearer(token), ...(payload ? { payload } : {}) });
  return { status: res.statusCode, body: (res.body ? res.json() : undefined) as T };
}

const guides = async () => (await call<{ agents: AgentDetails[] }>(owner.token, 'GET', '/api/agents')).body.agents.filter((a) => a.sourceSlug === GUIDE_AGENT_SLUG);

beforeAll(async () => {
  fx = await createFixture();
  pluginsDir = await writeFakePlugins();
  for (const [dir, slug] of [
    ['agents', GUIDE_AGENT_SLUG],
    ['skills', GUIDE_SKILL_SLUG],
  ] as const) {
    await cp(join(REPO_ROOT, 'catalog', dir, slug), join(fx.catalogDir, dir, slug), { recursive: true });
  }
  for (const version of GUIDE_VERSIONS) {
    const manifestPath = join(fx.catalogDir, 'agents', GUIDE_AGENT_SLUG, version, 'manifest.json');
    const manifest = JSON.parse(await readFile(manifestPath, 'utf8')) as { agent: { model: string } };
    manifest.agent.model = 'sonnet';
    await writeFile(manifestPath, JSON.stringify(manifest));
  }
  t = await createTestApp({ modules: ['marketplace', 'agents'], env: { HIVE_CATALOG_DIR: fx.catalogDir, HIVE_PLUGINS_DIR: pluginsDir } });
  owner = await t.login('owner684@example.com', 'Ola Owner');
  member = await t.login('member684@example.com', 'Max Member');
  await t.bus.idle();
  orgId = (await call<{ orgs: { id: string }[] }>(owner.token, 'GET', '/api/orgs')).body.orgs[0]!.id;
});

afterAll(async () => {
  await t?.close();
  await fx?.cleanup();
  await rm(pluginsDir, { recursive: true, force: true });
});

describe('D106: the built-in Guide', () => {
  it('is installed once with its skill, owned by the org owner, read only', async () => {
    const installed = await t.services.marketplace.getInstalledItem({ orgId, kind: 'agent', slug: GUIDE_AGENT_SLUG });
    expect(installed?.installation.installedBy).toBe(owner.user.id);
    expect(await t.services.marketplace.getInstalledItem({ orgId, kind: 'skill', slug: GUIDE_SKILL_SLUG })).not.toBeNull();

    const list = await guides();
    expect(list).toHaveLength(1);
    expect(list[0]).toMatchObject({ name: 'Guide', source: 'marketplace', permissions: 'read_only', ownerId: owner.user.id });
  });

  it('cannot be uninstalled or turned off in the Marketplace, by an admin either', async () => {
    for (const [kind, slug] of [
      ['agent', GUIDE_AGENT_SLUG],
      ['skill', GUIDE_SKILL_SLUG],
    ] as const) {
      const remove = await call<{ error: { code: string } }>(owner.token, 'DELETE', `/api/marketplace/installations/${kind}/${slug}?force=1`);
      expect(remove.status).toBe(409);
      expect(remove.body.error.code).toBe('conflict');
      const off = await call(owner.token, 'PATCH', `/api/marketplace/installations/${kind}/${slug}`, { enabled: false });
      expect(off.status).toBe(409);
    }
    await expect(t.services.marketplace.uninstall({ orgId, kind: 'agent', slug: GUIDE_AGENT_SLUG, actingUserId: owner.user.id })).rejects.toThrow();
    expect((await t.services.marketplace.getInstalledItem({ orgId, kind: 'agent', slug: GUIDE_AGENT_SLUG }))?.installation.enabled).toBe(true);
  });

  it('cannot be deleted or turned off as an agent, but can be edited', async () => {
    const [guide] = await guides();
    expect((await call(owner.token, 'DELETE', `/api/agents/${guide!.id}`)).status).toBe(409);
    expect((await call(owner.token, 'PATCH', `/api/agents/${guide!.id}`, { disabled: true })).status).toBe(409);

    const edited = await call<{ agent: AgentDetails }>(owner.token, 'PATCH', `/api/agents/${guide!.id}`, { persona: 'Short answers, please.' });
    expect(edited.status).toBe(200);
    expect(edited.body.agent.persona).toBe('Short answers, please.');
    expect((await guides())[0]).toMatchObject({ id: guide!.id, disabledAt: null });
  });

  it('a member can talk to it but not remove it', async () => {
    const [guide] = await guides();
    expect((await call(member.token, 'DELETE', `/api/agents/${guide!.id}`)).status).toBe(403);
    expect((await call(member.token, 'DELETE', `/api/marketplace/installations/agent/${GUIDE_AGENT_SLUG}`)).status).toBe(409);
  });

  it('comes back for an organization that lost it (start-up and join path)', async () => {
    await t.db`DELETE FROM installations WHERE org_id = ${orgId} AND kind = 'agent' AND slug = ${GUIDE_AGENT_SLUG}`;
    await t.db`UPDATE agents SET archived_at = now(), slug = slug || '-gone' WHERE org_id = ${orgId} AND source_slug = ${GUIDE_AGENT_SLUG}`;
    await t.login('late684@example.com', 'Lea Late');
    await t.bus.idle();

    expect(await t.services.marketplace.getInstalledItem({ orgId, kind: 'agent', slug: GUIDE_AGENT_SLUG })).not.toBeNull();
    expect(await guides()).toHaveLength(1);
  });

  it('is brought to the newest catalog version by itself', async () => {
    await t.db`UPDATE installations SET version = '0.1.0' WHERE org_id = ${orgId} AND kind = 'agent' AND slug = ${GUIDE_AGENT_SLUG}`;
    await t.login('later684@example.com', 'Lu Later');
    await t.bus.idle();

    expect((await t.services.marketplace.getInstalledItem({ orgId, kind: 'agent', slug: GUIDE_AGENT_SLUG }))?.installation.version).toBe(GUIDE_VERSIONS.at(-1));
    expect(await guides()).toHaveLength(1);
  });
});
