import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AuthTokenResponse } from '@hive/contracts';
import { createTestApp, type TestApp } from '../../../../test/helpers.ts';
import type { AgentDetails } from '../types.ts';
import { writeFakePlugins } from '../../../../test/fake-provider.ts';

/**
 * PLQ-629: the owner's team had @code-reviewer and @code-reviewer-2, @product-discovery and
 * @product-discovery-2 without asking for copies. The "New agent" dialog made agents from catalog
 * templates without installing the marketplace package (source `custom`, no `source_slug`), so the
 * catalog still showed the template as not installed; the onboarding "Hire your first agents" step
 * then offered it and installing it went through `installFromManifest`, which matched only
 * `source = 'marketplace'` agents and gave the new one the next free slug (`-2`).
 */

let t: TestApp;
let owner: AuthTokenResponse;
let orgId: string;
let pluginsDir: string;
let catalogDir: string;
const manifests = new Map<string, Record<string, unknown>>();

async function api<T = unknown>(method: string, url: string, payload?: unknown): Promise<{ status: number; body: T }> {
  const res = await t.app.inject({ method: method as 'GET', url, headers: t.bearer(owner.token), ...(payload !== undefined ? { payload: payload as object } : {}) });
  return { status: res.statusCode, body: (res.body ? res.json() : undefined) as T };
}

const listAgents = async () => (await api<{ agents: AgentDetails[] }>('GET', '/api/agents')).body.agents;
const slugsLike = async (prefix: string) =>
  (await listAgents())
    .map((a) => a.slug)
    .filter((s) => s === prefix || s.startsWith(`${prefix}-`))
    .sort();

/** What the marketplace does when someone installs a catalog agent (the onboarding step, the Marketplace page). */
async function installFromMarketplace(slug: string) {
  const installation = { id: crypto.randomUUID(), orgId, kind: 'agent' as const, slug, version: '1.0.0', enabled: true, settings: {}, installedBy: owner.user.id, installedAt: '', updatedAt: '' };
  await t.bus.emit('marketplace.installed', { installation });
  await t.bus.idle();
}

beforeAll(async () => {
  pluginsDir = await writeFakePlugins();
  catalogDir = await mkdtemp(join(tmpdir(), 'hive-plq629-'));
  t = await createTestApp({ modules: ['agents'], env: { HIVE_PLUGINS_DIR: pluginsDir, HIVE_CATALOG_DIR: catalogDir } });
  owner = await t.login('owner629@example.com', 'Ola Owner');
  orgId = (await api<{ orgs: { id: string }[] }>('GET', '/api/me')).body.orgs[0]!.id;
  for (const [slug, name] of [
    ['product-discovery', 'Product Discovery'],
    ['code-reviewer', 'Code Reviewer'],
    ['qa-tester', 'QA Tester'],
  ] as const) {
    manifests.set(slug, { kind: 'agent', slug, name, version: '1.0.0', description: `${name} from the catalog`, agent: { role: name, instructions: `You are the ${name}.` } });
  }
  t.services.provide('marketplace', {
    list: async () => [],
    install: async () => {
      throw new Error('n/a');
    },
    uninstall: async () => {},
    getInstalled: async () => [],
    getInstalledItem: async ({ kind, slug }: { kind: string; slug: string }) => {
      const manifest = kind === 'agent' ? manifests.get(slug) : undefined;
      if (!manifest) return null;
      return {
        installation: { id: 'i', orgId, kind: 'agent', slug, version: '1.0.0', enabled: true, settings: {}, installedBy: owner.user.id, installedAt: '', updatedAt: '' },
        manifest,
        dir: null,
      };
    },
  } as never);
});

afterAll(async () => {
  await t?.close();
  await rm(pluginsDir, { recursive: true, force: true });
  await rm(catalogDir, { recursive: true, force: true });
});

describe('PLQ-629: no second copy of a catalog agent by accident', () => {
  it('installing a catalog agent the dialog already made reuses it instead of adding "-2"', async () => {
    // the dialog before PLQ-629: a plain POST with the template's values (no template, no source_slug)
    const made = await api<{ agent: AgentDetails }>('POST', '/api/agents', { name: 'Product Discovery', role: 'My own wording' });
    expect(made.status).toBe(201);
    expect(made.body.agent).toMatchObject({ slug: 'product-discovery', source: 'custom', sourceSlug: null });

    // then the onboarding offers the template again and installs it
    await installFromMarketplace('product-discovery');

    expect(await slugsLike('product-discovery')).toEqual(['product-discovery']);
    // the team's own agent keeps its settings
    const [agent] = (await listAgents()).filter((a) => a.slug === 'product-discovery');
    expect(agent).toMatchObject({ id: made.body.agent.id, source: 'custom', role: 'My own wording' });
  });

  it('the dialog records the template and refuses a second agent from it unless asked for a copy', async () => {
    const first = await api<{ agent: AgentDetails }>('POST', '/api/agents', { name: 'Code Reviewer', template: 'code-reviewer' });
    expect(first.status).toBe(201);
    expect(first.body.agent).toMatchObject({ slug: 'code-reviewer', source: 'custom', sourceSlug: 'code-reviewer' });

    // the same template again (a stale list, a second click, the team template opened once more)
    const again = await api<{ error: { code: string; message: string; details: { agentId: string; slug: string } } }>('POST', '/api/agents', { name: 'Code Reviewer', template: 'code-reviewer' });
    expect(again.status).toBe(409);
    expect(again.body.error).toMatchObject({ code: 'conflict', details: { agentId: first.body.agent.id, slug: 'code-reviewer' } });
    expect(again.body.error.message).toContain('@code-reviewer');
    expect(await slugsLike('code-reviewer')).toEqual(['code-reviewer']);

    // installing the package afterwards does not copy it either
    await installFromMarketplace('code-reviewer');
    expect(await slugsLike('code-reviewer')).toEqual(['code-reviewer']);

    // "Create another copy" is the explicit way to a second one
    const copy = await api<{ agent: AgentDetails }>('POST', '/api/agents', { name: 'Code Reviewer', template: 'code-reviewer', copy: true });
    expect(copy.status).toBe(201);
    expect(copy.body.agent).toMatchObject({ slug: 'code-reviewer-2', sourceSlug: 'code-reviewer' });
  });

  it('a template installed from the marketplace counts as in the team for the dialog', async () => {
    await installFromMarketplace('qa-tester');
    const [installed] = (await listAgents()).filter((a) => a.sourceSlug === 'qa-tester');
    expect(installed).toMatchObject({ slug: 'qa-tester', source: 'marketplace' });

    const res = await api<{ error: { details: { agentId: string } } }>('POST', '/api/agents', { name: 'QA Tester', template: 'qa-tester' });
    expect(res.status).toBe(409);
    expect(res.body.error.details.agentId).toBe(installed!.id);
    expect(await slugsLike('qa-tester')).toEqual(['qa-tester']);
  });

  it('an agent without a template still gets a free slug (two people may name agents alike)', async () => {
    const a = await api<{ agent: AgentDetails }>('POST', '/api/agents', { name: 'Helper' });
    const b = await api<{ agent: AgentDetails }>('POST', '/api/agents', { name: 'Helper' });
    expect([a.status, b.status]).toEqual([201, 201]);
    expect([a.body.agent.slug, b.body.agent.slug]).toEqual(['helper', 'helper-2']);
  });
});
