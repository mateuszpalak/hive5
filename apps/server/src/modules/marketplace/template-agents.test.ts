import { rm } from 'node:fs/promises';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AgentDetails, AuthTokenResponse, CatalogItemView } from '@hive/contracts';
import { createTestApp, type TestApp } from '../../../test/helpers.ts';
import { writeFakePlugins } from '../../../test/fake-provider.ts';
import { createFixture, type Fixture } from './test-fixtures.ts';

let t: TestApp;
let fx: Fixture;
let pluginsDir: string;
let owner: AuthTokenResponse;
let member: AuthTokenResponse;
let orgId: string;

async function call<T>(token: string, method: 'GET' | 'POST', url: string, payload?: object): Promise<{ status: number; body: T }> {
  const res = await t.app.inject({ method, url, headers: t.bearer(token), ...(payload ? { payload } : {}) });
  return { status: res.statusCode, body: res.json() as T };
}

const agentItems = async (token: string) => (await call<{ items: CatalogItemView[] }>(token, 'GET', '/api/marketplace/items?kind=agent')).body.items;
const installedSkills = async () => (await t.services.marketplace.getInstalled({ orgId, kind: 'skill' })).map((i) => i.slug).sort();
const agentsFrom = async (slug: string) => (await call<{ agents: AgentDetails[] }>(owner.token, 'GET', '/api/agents')).body.agents.filter((a) => a.sourceSlug === slug || a.slug === slug);

beforeAll(async () => {
  fx = await createFixture();
  pluginsDir = await writeFakePlugins();
  await fx.item('skill', 'review-checklist', '1.0.0');
  await fx.item('agent', 'code-reviewer', '1.0.0', { name: 'Code Reviewer', agent: { role: 'Reviewer', instructionsFile: 'AGENT.md', skills: ['review-checklist'] } });
  await fx.item('agent', 'qa-tester', '1.0.0', { name: 'QA Tester' });
  await fx.item('app', 'llm-y', '0.1.0', { kind: 'provider', provider: {} });
  await fx.item('agent', 'needs-llm-y', '1.0.0', { name: 'Needs LLM Y', dependencies: { apps: ['llm-y'] } });
  t = await createTestApp({ modules: ['marketplace', 'agents'], env: { HIVE_CATALOG_DIR: fx.catalogDir, HIVE_PLUGINS_DIR: pluginsDir } });
  owner = await t.login('owner683@example.com', 'Ola Owner');
  member = await t.login('member683@example.com', 'Max Member');
  orgId = (await call<{ orgs: { id: string }[] }>(owner.token, 'GET', '/api/orgs')).body.orgs[0]!.id;
});

afterAll(async () => {
  await t?.close();
  await fx?.cleanup();
  await rm(pluginsDir, { recursive: true, force: true });
});

describe('PLQ-683: an agent made from a template is installed in the Marketplace', () => {
  it('records the installation and its dependencies, keeps the customized agent and makes no copy', async () => {
    const made = await call<{ agent: AgentDetails }>(member.token, 'POST', '/api/agents', { name: 'My Reviewer', role: 'Reviews my way', template: 'code-reviewer' });
    expect(made.status).toBe(201);
    await t.bus.idle();

    const item = (await agentItems(member.token)).find((i) => i.slug === 'code-reviewer');
    expect(item?.installed).toMatchObject({ version: '1.0.0', installedBy: member.user.id });
    expect(await installedSkills()).toEqual(['review-checklist']);

    const agents = await agentsFrom('code-reviewer');
    expect(agents).toHaveLength(1);
    expect(agents[0]).toMatchObject({ id: made.body.agent.id, name: 'My Reviewer', role: 'Reviews my way', source: 'custom', sourceSlug: 'code-reviewer' });
  });

  it('a copy of a template that is already installed keeps the one installation', async () => {
    const first = await call<{ agent: AgentDetails }>(owner.token, 'POST', '/api/agents', { name: 'QA Tester', template: 'qa-tester' });
    const copy = await call<{ agent: AgentDetails }>(owner.token, 'POST', '/api/agents', { name: 'QA Tester', template: 'qa-tester', copy: true });
    expect([first.status, copy.status]).toEqual([201, 201]);
    await t.bus.idle();

    expect((await t.services.marketplace.getInstalled({ orgId, kind: 'agent' })).filter((i) => i.slug === 'qa-tester')).toHaveLength(1);
    expect((await agentsFrom('qa-tester')).map((a) => a.slug).sort()).toEqual(['qa-tester', 'qa-tester-2']);
  });

  it('a member does not pull in an AI provider through a template: the agent is made, nothing is installed', async () => {
    const made = await call<{ agent: AgentDetails }>(member.token, 'POST', '/api/agents', { name: 'Needs LLM Y', template: 'needs-llm-y' });
    expect(made.status).toBe(201);
    await t.bus.idle();

    expect(await t.services.marketplace.getInstalledItem({ orgId, kind: 'agent', slug: 'needs-llm-y' })).toBeNull();
    expect(await t.services.marketplace.getInstalled({ orgId, kind: 'provider' })).toEqual([]);
    expect(await agentsFrom('needs-llm-y')).toHaveLength(1);
  });

  it('an agent without a template installs nothing', async () => {
    const before = (await t.services.marketplace.getInstalled({ orgId })).length;
    const made = await call<{ agent: AgentDetails }>(owner.token, 'POST', '/api/agents', { name: 'Code Reviewer Plain' });
    expect(made.status).toBe(201);
    expect((await t.services.marketplace.getInstalled({ orgId })).length).toBe(before);
  });
});
