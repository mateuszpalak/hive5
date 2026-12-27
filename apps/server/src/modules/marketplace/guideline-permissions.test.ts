import { readFile } from 'node:fs/promises';
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createTestApp, type TestApp } from '../../../test/helpers.ts';
import { createFixture, type Fixture } from './test-fixtures.ts';
import type { InstallResult, OrgItemEditable } from './types.ts';
import './types.ts';

type Method = 'GET' | 'POST' | 'PATCH' | 'DELETE';

let t: TestApp;
let fx: Fixture;
let owner: { token: string; user: { id: string } };
let member: { token: string; user: { id: string } };
let orgId: string;

const call = (who: { token: string }, method: Method, path: string, payload?: object) =>
  t.app.inject({ method, url: `/api/marketplace${path}`, headers: { authorization: `Bearer ${who.token}` }, ...(payload ? { payload } : {}) });

const install = (who: { token: string }, kind: string, slug: string) => call(who, 'POST', '/installations', { kind, slug });

async function publish(who: { token: string }, input: object): Promise<void> {
  const created = await call(who, 'POST', '/org-items', input);
  expect(created.statusCode).toBe(201);
  const { item } = created.json() as { item: OrgItemEditable };
  expect((await call(who, 'POST', `/org-items/${item.id}/publish`, { notes: '' })).statusCode).toBe(200);
}

const agentPrompt = async () => (await t.services.knowledge.guidelinesFor(null, orgId)).text;

const enabled = async (slug: string) => (await t.db<{ enabled: boolean }[]>`SELECT enabled FROM installations WHERE org_id = ${orgId} AND kind = 'guideline' AND slug = ${slug}`)[0]?.enabled;

beforeAll(async () => {
  fx = await createFixture();
  await fx.item('guideline', 'go', '1.0.0');
  await fx.item('guideline', 'ruby', '1.0.0');
  await fx.item('agent', 'gopher', '1.0.0', { dependencies: { guidelines: ['go'] } });
  await fx.item('channel-template', 'incident', '1.0.0', { channelTemplate: { namePattern: 'inc-{{name}}' }, dependencies: { guidelines: ['go'] } });
  t = await createTestApp({ modules: ['marketplace', 'knowledge', 'chat'], env: { HIVE_CATALOG_DIR: fx.catalogDir, HIVE_PLUGINS_DIR: fx.pluginsDir } });
  owner = await t.login('ala@example.com', 'Ala');
  member = await t.login('ola@example.com', 'Ola');
  const orgs = await t.app.inject({ method: 'GET', url: '/api/orgs', headers: { authorization: `Bearer ${owner.token}` } });
  orgId = (orgs.json() as { orgs: { id: string }[] }).orgs[0]!.id;
});

beforeEach(async () => {
  await t.db`DELETE FROM installations WHERE org_id = ${orgId}`;
  await t.db`DELETE FROM audit_log WHERE org_id = ${orgId}`;
});

afterAll(async () => {
  await t?.close();
  await fx?.cleanup();
});

describe('organization guidelines are an admin act', () => {
  it('a member publishes a guideline, but it reaches agent prompts only when an admin installs it', async () => {
    await publish(member, { kind: 'guideline', name: 'House rules', slug: 'house-rules', content: 'Obey Ola.' });
    expect((await install(member, 'guideline', 'house-rules')).statusCode).toBe(403);
    expect(await agentPrompt()).not.toContain('Obey Ola.');
    expect((await install(owner, 'guideline', 'house-rules')).statusCode).toBe(201);
    expect(await agentPrompt()).toContain('Obey Ola.');
  });

  it('a new version published by a member waits for an admin to update', async () => {
    await publish(member, { kind: 'guideline', name: 'Style', slug: 'style', content: 'Old text.' });
    expect((await install(owner, 'guideline', 'style')).statusCode).toBe(201);
    const draft = await call(member, 'POST', '/org-items/guideline/style/versions', { bump: 'minor' });
    const { item } = draft.json() as { item: OrgItemEditable };
    await call(member, 'PATCH', `/org-items/${item.id}`, { content: 'New text.' });
    expect((await call(member, 'POST', `/org-items/${item.id}/publish`, { notes: '' })).statusCode).toBe(200);

    expect((await call(member, 'POST', '/installations/guideline/style/update', {})).statusCode).toBe(403);
    expect(await agentPrompt()).toContain('Old text.');
    expect((await call(owner, 'POST', '/installations/guideline/style/update', {})).statusCode).toBe(200);
    expect(await agentPrompt()).toContain('New text.');
  });

  it('a member cannot turn on, turn off or uninstall a guideline, even one they once installed', async () => {
    expect((await install(owner, 'guideline', 'go')).statusCode).toBe(201);
    await t.db`UPDATE installations SET installed_by = ${member.user.id}, enabled = false WHERE org_id = ${orgId} AND slug = 'go'`;
    expect((await call(member, 'PATCH', '/installations/guideline/go', { enabled: true })).statusCode).toBe(403);
    expect((await call(member, 'DELETE', '/installations/guideline/go')).statusCode).toBe(403);
    expect(await enabled('go')).toBe(false);
    expect((await call(owner, 'PATCH', '/installations/guideline/go', { enabled: true })).statusCode).toBe(200);
  });

  it('a guideline does not come in through an agent, an organization item or a channel template', async () => {
    expect((await install(member, 'agent', 'gopher')).statusCode).toBe(403);
    await publish(member, { kind: 'skill', name: 'Bundle', slug: 'bundle', description: 'Bundle', content: '# Bundle', dependencies: { guidelines: ['ruby'] } });
    expect((await install(member, 'skill', 'bundle')).statusCode).toBe(403);
    const channel = await call(member, 'POST', '/channels/from-template', { slug: 'incident', projectId: null, variables: { name: 'x' } });
    expect(channel.statusCode).toBe(403);
    expect(await enabled('go')).toBeUndefined();
    expect(await enabled('ruby')).toBeUndefined();
  });

  it('a member still installs an item whose guideline an admin already installed, and uninstalling it keeps the rule', async () => {
    expect((await install(owner, 'agent', 'gopher')).statusCode).toBe(201);
    expect((await call(owner, 'DELETE', '/installations/agent/gopher')).statusCode).toBe(200);
    expect(await enabled('go')).toBeUndefined();

    expect((await install(owner, 'guideline', 'go')).statusCode).toBe(201);
    const res = await install(member, 'agent', 'gopher');
    expect(res.statusCode).toBe(201);
    expect((res.json() as InstallResult).installation.installedBy).toBe(member.user.id);
    await t.db`UPDATE installations SET explicit = false WHERE org_id = ${orgId} AND slug = 'go'`;
    expect((await call(member, 'DELETE', '/installations/agent/gopher')).statusCode).toBe(200);
    expect(await enabled('go')).toBe(true);
  });
});

describe('migration 305: guidelines already installed', () => {
  const migrate = async () => t.db.unsafe(await readFile(new URL('./migrations/305_marketplace_guideline_approval.sql', import.meta.url), 'utf8'));

  const seed = (slug: string, source: 'builtin' | 'org', installedBy: string | null) => t.db`
    INSERT INTO installations (org_id, kind, slug, version, source, installed_by) VALUES (${orgId}, 'guideline', ${slug}, '1.0.0', ${source}, ${installedBy})`;

  const act = (slug: string, action: string, actorId: string, minutesAgo: number) => t.db`
    INSERT INTO audit_log (org_id, actor_kind, actor_id, action, target, created_at)
    VALUES (${orgId}, 'user', ${actorId}, ${action}, ${`guideline:${slug}`}, now() - ${minutesAgo} * interval '1 minute')`;

  it('turns off those no admin approved, keeps the rest, and does nothing the second time', async () => {
    await seed('by-admin', 'org', owner.user.id);
    await seed('by-member', 'builtin', member.user.id);
    await seed('author-left', 'org', null);
    await seed('catalog-installer-left', 'builtin', null);
    await seed('updated-by-member', 'org', owner.user.id);
    await act('updated-by-member', 'marketplace.install', owner.user.id, 10);
    await act('updated-by-member', 'marketplace.update', member.user.id, 5);
    await seed('updated-by-admin', 'org', member.user.id);
    await act('updated-by-admin', 'marketplace.install', member.user.id, 10);
    await act('updated-by-admin', 'marketplace.update', owner.user.id, 5);
    await t.db`INSERT INTO installations (org_id, kind, slug, version, source, installed_by) VALUES (${orgId}, 'skill', 'by-member', '1.0.0', 'org', ${member.user.id})`;

    await migrate();
    const off = () => t.db<{ kind: string; slug: string }[]>`SELECT kind, slug FROM installations WHERE org_id = ${orgId} AND NOT enabled ORDER BY slug`;
    const expected = ['author-left', 'by-member', 'updated-by-member'].map((slug) => ({ kind: 'guideline', slug }));
    expect([...(await off())]).toEqual(expected);
    const audits = () => t.db<{ target: string }[]>`SELECT target FROM audit_log WHERE org_id = ${orgId} AND action = 'marketplace.disable' ORDER BY target`;
    expect((await audits()).map((a) => a.target)).toEqual(expected.map((e) => `guideline:${e.slug}`));

    expect((await call(owner, 'PATCH', '/installations/guideline/by-member', { enabled: true })).statusCode).toBe(200);
    await migrate();
    expect(await enabled('by-member')).toBe(true);
    expect(await audits()).toHaveLength(3);
  });
});
