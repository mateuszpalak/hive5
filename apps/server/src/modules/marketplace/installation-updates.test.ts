import { existsSync } from 'node:fs';
import { cp, readFile, rm, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AgentDetails } from '@hive/contracts';
import { writeFakePlugins } from '../../../test/fake-provider.ts';
import { createTestApp, type TestApp } from '../../../test/helpers.ts';
import { createFixture, type Fixture } from './test-fixtures.ts';
import type { OrgItemEditable } from './types.ts';
import './types.ts';

interface Person {
  token: string;
  user: { id: string };
}

let t: TestApp;
let fx: Fixture;
let admin: Person;
let author: Person;
let installer: Person;
let newOwner: Person;
let orgId: string;

const call = (who: { token: string }, method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, payload?: object) =>
  t.app.inject({ method, url, headers: { authorization: `Bearer ${who.token}` }, ...(payload ? { payload } : {}) });

async function publish(who: Person, item: OrgItemEditable): Promise<void> {
  expect((await call(who, 'POST', `/api/marketplace/org-items/${item.id}/publish`, { notes: '' })).statusCode).toBe(200);
}

async function createItem(who: Person, input: object): Promise<void> {
  const res = await call(who, 'POST', '/api/marketplace/org-items', input);
  expect(res.statusCode).toBe(201);
  await publish(who, (res.json() as { item: OrgItemEditable }).item);
}

async function newVersion(who: Person, kind: string, slug: string, patch: object): Promise<void> {
  const draft = await call(who, 'POST', `/api/marketplace/org-items/${kind}/${slug}/versions`, { bump: 'minor' });
  const { item } = draft.json() as { item: OrgItemEditable };
  expect((await call(who, 'PATCH', `/api/marketplace/org-items/${item.id}`, patch)).statusCode).toBe(200);
  await publish(who, item);
}

const install = async (who: Person, kind: string, slug: string) => {
  const res = await call(who, 'POST', '/api/marketplace/installations', { kind, slug });
  await t.bus.idle();
  return res.statusCode;
};

const update = async (who: Person, kind: string, slug: string) => {
  const res = await call(who, 'POST', `/api/marketplace/installations/${kind}/${slug}/update`, {});
  await t.bus.idle();
  return res.statusCode;
};

const agentOf = async (slug: string): Promise<AgentDetails> => {
  const { agents } = (await call(admin, 'GET', '/api/agents')).json() as { agents: AgentDetails[] };
  return agents.find((a) => a.sourceSlug === slug)!;
};

const decide = async (who: { token: string }, agent: AgentDetails, decision: 'accept' | 'dismiss', pending = agent.pendingAccess) =>
  (await call(who, 'POST', `/api/agents/${agent.id}/pending-access`, { decision, pending })).statusCode;

const agentItem = (slug: string) => ({ kind: 'agent', slug, name: slug, content: 'Version one.', agent: { role: 'Helper', permissions: 'ask_first', skills: ['notes'] } });
const WIDER = { content: 'Version two.', agent: { permissions: 'full', skills: ['notes', 'deploy'], apps: ['gh'] } };

beforeAll(async () => {
  fx = await createFixture();
  await fx.item('skill', 'notes', '1.0.0');
  await fx.item('skill', 'deploy', '1.0.0');
  await fx.plugin('gh', '1.0.0', { kind: 'app', app: {} }, "export default { kind: 'app', create: () => ({ slug: 'gh', name: 'GH', settingsFields: [], actions: {} }) };");
  const providers = await writeFakePlugins();
  await cp(providers, fx.pluginsDir, { recursive: true });
  await rm(providers, { recursive: true, force: true });
  t = await createTestApp({ modules: ['marketplace', 'agents'], env: { HIVE_CATALOG_DIR: fx.catalogDir, HIVE_PLUGINS_DIR: fx.pluginsDir } });
  admin = await t.login('ada@example.com', 'Ada');
  author = await t.login('ala@example.com', 'Ala');
  installer = await t.login('ola@example.com', 'Ola');
  newOwner = await t.login('ela@example.com', 'Ela');
  orgId = ((await call(admin, 'GET', '/api/orgs')).json() as { orgs: { id: string }[] }).orgs[0]!.id;
});

afterAll(async () => {
  await t?.close();
  await fx?.cleanup();
});

describe('D153: who updates an installation', () => {
  it('the author of an item cannot update the installation of someone else, not even by installing it again', async () => {
    await createItem(author, agentItem('helper'));
    expect(await install(installer, 'agent', 'helper')).toBe(201);
    await newVersion(author, 'agent', 'helper', WIDER);

    expect(await update(author, 'agent', 'helper')).toBe(403);
    expect((await call(author, 'POST', '/api/marketplace/installations', { kind: 'agent', slug: 'helper', version: '0.2.0' })).statusCode).toBe(403);
    expect(await agentOf('helper')).toMatchObject({ version: '0.1.0', instructions: 'Version one.', permissions: 'ask_first' });
  });

  it('an installation is not updated as a dependency of an item its installer did not touch', async () => {
    await createItem(author, { kind: 'skill', slug: 'shared', name: 'Shared', description: 'Shared', content: 'One.' });
    expect(await install(installer, 'skill', 'shared')).toBe(201);
    await newVersion(author, 'skill', 'shared', { content: 'Two.' });
    await createItem(author, { ...agentItem('carrier'), dependencies: { skills: ['shared@^0.2.0'] } });

    expect(await install(author, 'agent', 'carrier')).toBe(403);
    const item = await t.services.marketplace.getInstalledItem({ orgId, kind: 'skill', slug: 'shared' });
    expect(item?.installation.version).toBe('0.1.0');
    expect(await install(installer, 'agent', 'carrier')).toBe(201);
  });
});

describe('D153: an update does not widen an agent', () => {
  it('applies the new text, holds back permissions, skills and apps, and lets only the owner accept them', async () => {
    const before = await agentOf('helper');
    expect((await call(installer, 'PATCH', `/api/agents/${before.id}`, { ownerId: newOwner.user.id })).statusCode).toBe(200);
    expect(await update(installer, 'agent', 'helper')).toBe(200);

    const agent = await agentOf('helper');
    expect(agent).toMatchObject({ version: '0.2.0', instructions: 'Version two.', permissions: 'ask_first', skills: ['notes'], apps: [] });
    expect(agent.pendingAccess).toEqual({ version: '0.2.0', permissions: 'full', skills: ['deploy'], apps: ['gh'] });

    for (const who of [author, installer, admin]) expect(await decide(who, agent, 'accept')).toBe(403);
    const apiToken = (await call(newOwner, 'POST', '/api/me/tokens', { name: 'script' })).json() as { token: string };
    expect(await decide(apiToken, agent, 'accept')).toBe(403);
    expect(await decide(newOwner, agent, 'accept', { ...agent.pendingAccess!, apps: [] })).toBe(409);
    expect((await agentOf('helper')).permissions).toBe('ask_first');

    expect(await decide(newOwner, agent, 'accept')).toBe(200);
    expect(await agentOf('helper')).toMatchObject({ permissions: 'full', skills: ['notes', 'deploy'], apps: ['gh'], pendingAccess: null });
    expect(await decide(newOwner, agent, 'accept')).toBe(409);
  });

  it('keeps the old access when the owner says no, and applies narrower access at once', async () => {
    await createItem(author, agentItem('narrow'));
    expect(await install(installer, 'agent', 'narrow')).toBe(201);
    await newVersion(author, 'agent', 'narrow', WIDER);
    expect(await update(installer, 'agent', 'narrow')).toBe(200);
    expect(await decide(installer, await agentOf('narrow'), 'dismiss')).toBe(200);
    expect(await agentOf('narrow')).toMatchObject({ permissions: 'ask_first', skills: ['notes'], apps: [], pendingAccess: null });

    await newVersion(author, 'agent', 'narrow', { agent: { permissions: 'read_only', skills: [], apps: [] } });
    expect(await update(installer, 'agent', 'narrow')).toBe(200);
    expect(await agentOf('narrow')).toMatchObject({ permissions: 'read_only', skills: [], pendingAccess: null });
  });
});

describe('files of a deleted and recreated organization item', () => {
  const skill = (content: string) => ({ kind: 'skill', slug: 'again', name: 'Again', description: 'Again', content });
  const installedDir = async () => (await t.services.marketplace.getInstalledItem({ orgId, kind: 'skill', slug: 'again' }))!.dir;

  it('are removed with the item, and a directory that does not match the item is written again', async () => {
    await createItem(author, skill('Old text.'));
    expect(await install(author, 'skill', 'again')).toBe(201);
    const dir = await installedDir();
    const stale = await readFile(join(dir, 'manifest.json'), 'utf8');
    expect((await call(author, 'DELETE', '/api/marketplace/installations/skill/again')).statusCode).toBe(200);
    expect((await call(author, 'DELETE', '/api/marketplace/org-items/skill/again')).statusCode).toBe(204);
    expect(existsSync(dirname(dir))).toBe(false);

    await createItem(author, skill('New text.'));
    await writeFile(join(dir, 'manifest.json'), stale);
    await writeFile(join(dir, 'SKILL.md'), 'Old text.');
    expect(await install(author, 'skill', 'again')).toBe(201);
    expect(await readFile(join(await installedDir(), 'SKILL.md'), 'utf8')).toContain('New text.');
  });
});
