import { rm } from 'node:fs/promises';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { z } from 'zod';
import {
  agentDetailResponseSchema,
  agentResponseSchema,
  catalogItemResponseSchema,
  catalogItemsResponseSchema,
  chatChannelsResponseSchema,
  dashboardDataSchema,
  marketplaceOrgItemsResponseSchema,
  marketplaceOrgItemResponseSchema,
  providersResponseSchema,
  type AuthTokenResponse,
} from '@hive/contracts';
import { createTestApp, type TestApp } from './helpers.ts';
import { writeFakePlugins } from './fake-provider.ts';

let t: TestApp;
let pluginsDir: string;
let ala: AuthTokenResponse;

async function call(method: 'GET' | 'POST' | 'PATCH', url: string, payload?: object): Promise<unknown> {
  const res = await t.app.inject({ method, url, headers: t.bearer(ala.token), ...(payload ? { payload } : {}) });
  expect(res.statusCode, `${method} ${url}: ${res.body}`).toBeLessThan(300);
  return res.json();
}

function expectContract<S extends z.ZodType>(schema: S, body: unknown): z.output<S> {
  const r = schema.safeParse(body);
  expect(r.success ? [] : r.error.issues).toEqual([]);
  return schema.parse(body);
}

beforeAll(async () => {
  pluginsDir = await writeFakePlugins();
  t = await createTestApp({ modules: ['chat', 'agents', 'dashboard', 'marketplace'], env: { HIVE_PLUGINS_DIR: pluginsDir, HIVE_AGENT_RUNTIME: 'sdk' } });
  ala = await t.login('ala@shell-contracts.test', 'Ala');
});

afterAll(async () => {
  await t?.close();
  if (pluginsDir) await rm(pluginsDir, { recursive: true, force: true });
});

describe('responses the web shell reads through module provides match the contracts (PLQ-643 plan row 3.5)', () => {
  it('agent profile, provider names and opening a DM', async () => {
    const { agent } = expectContract(agentResponseSchema, await call('POST', '/api/agents', { name: 'Profil', permissions: 'ask_first' }));
    expectContract(agentDetailResponseSchema, await call('GET', `/api/agents/${agent.id}`));
    expect(expectContract(providersResponseSchema, await call('GET', '/api/agents/providers')).providers.length).toBeGreaterThan(0);
    const dm = await call('POST', '/api/chat/dms', { members: [{ kind: 'agent', id: agent.id }] });
    expectContract(chatChannelsResponseSchema, { channels: [(dm as { channel: unknown }).channel] });
  });

  it('dashboard data for the status bar', async () => {
    expectContract(dashboardDataSchema, await call('GET', '/api/dashboard'));
  });

  it('catalog items and one item', async () => {
    const { items } = expectContract(catalogItemsResponseSchema, await call('GET', '/api/marketplace/items?kind=agent'));
    const first = items[0];
    expect(first).toBeTruthy();
    expectContract(catalogItemResponseSchema, await call('GET', `/api/marketplace/items/${first!.kind}/${first!.slug}`));
  });

  it('publishing to the organization marketplace', async () => {
    const editable = { name: 'Shell skill', description: 'From the contract test', content: '# Skill' };
    const created = expectContract(marketplaceOrgItemResponseSchema, await call('POST', '/api/marketplace/org-items', { kind: 'skill', slug: 'shell-skill', version: '0.1.0', ...editable }));
    expectContract(marketplaceOrgItemResponseSchema, await call('PATCH', `/api/marketplace/org-items/${created.item.id}`, editable));
    expectContract(marketplaceOrgItemResponseSchema, await call('POST', `/api/marketplace/org-items/${created.item.id}/publish`, { notes: '' }));
    const next = expectContract(marketplaceOrgItemResponseSchema, await call('POST', '/api/marketplace/org-items/skill/shell-skill/versions', { bump: 'patch' }));
    expect(next.item.version).toBe('0.1.1');
    const refs = expectContract(marketplaceOrgItemsResponseSchema, await call('GET', '/api/marketplace/org-items?kind=skill'));
    expect(refs.items.find((i) => i.slug === 'shell-skill')).toMatchObject({ latestPublished: '0.1.0', draft: { id: next.item.id, version: '0.1.1' } });
  });
});
