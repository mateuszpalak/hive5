import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { z } from 'zod';
import {
  channelPinsResponseSchema,
  channelTemplatePreviewResponseSchema,
  channelTemplatesResponseSchema,
  channelUnpinResponseSchema,
  createFromTemplateResultSchema,
  marketplaceInstallationSettingsSchema,
  marketplaceInstallationsResponseSchema,
  marketplaceInstallResultSchema,
  marketplaceOrgItemResponseSchema,
  marketplaceOrgItemsResponseSchema,
  marketplacePlanResponseSchema,
  marketplaceUninstallResultSchema,
  marketplaceUpdatesResponseSchema,
  type Agent,
  type AgentsService,
  type WorkflowDefinition,
  type WorkflowsService,
} from '@hive/contracts';
import { createTestApp, type TestApp } from '../../../test/helpers.ts';
import { createFixture, type Fixture } from './test-fixtures.ts';

const AGENT_ID = '00000000-0000-4000-8000-0000000000a1';
const WORKFLOW_ID = '00000000-0000-4000-8000-0000000000b1';

let t: TestApp;
let fx: Fixture;
let token: string;

async function call(method: 'GET' | 'POST' | 'PATCH' | 'DELETE', url: string, payload?: object): Promise<unknown> {
  const res = await t.app.inject({ method, url: `/api/marketplace${url}`, headers: t.bearer(token), ...(payload ? { payload } : {}) });
  expect(res.statusCode, `${url}: ${res.body}`).toBeLessThan(300);
  return res.statusCode === 204 ? undefined : res.json();
}

function expectContract(schema: z.ZodType, body: unknown): void {
  const r = schema.safeParse(body);
  expect(r.success ? [] : r.error.issues).toEqual([]);
}

beforeAll(async () => {
  fx = await createFixture();
  await fx.item('skill', 'review-checklist', '1.0.0', { description: 'Review checklist', tags: ['review'] });
  await fx.item('skill', 'review-checklist', '1.1.0', { description: 'Review checklist', tags: ['review'] });
  await fx.item('agent', 'code-reviewer', '1.0.0', { agent: { role: 'Reviewer', instructionsFile: 'AGENT.md', skills: ['review-checklist'] } });
  await fx.item('automation', 'standup', '1.0.0');
  await fx.item('agent', 'triager', '1.0.0', { name: 'Triager' });
  await fx.item('workflow', 'fix', '1.0.0', { name: 'Fix' });
  await fx.item(
    'channel-template',
    'inc',
    '1.0.0',
    {
      name: 'Incident',
      icon: '🚨',
      channelTemplate: {
        type: 'incident',
        namePattern: 'inc-{{name}}',
        topic: '{{severity}}: {{name}}',
        variables: [
          { key: 'name', label: 'What happened?', required: true },
          { key: 'severity', label: 'Severity', default: 'SEV-2' },
        ],
        canvas: { title: 'Incident: {{name}}', entry: 'CANVAS.md' },
        agents: ['triager'],
        workflows: ['fix'],
        ttlDays: 7,
      },
    },
    { 'CANVAS.md': '# {{name}}\n\nOwner {{owner}} in #{{channel}}.\n' },
  );
  t = await createTestApp({ modules: ['marketplace', 'chat', 'canvas'], env: { HIVE_CATALOG_DIR: fx.catalogDir, HIVE_PLUGINS_DIR: fx.pluginsDir } });
  const ala = await t.login('ala@contracts.test', 'Ala');
  token = ala.token;
  const orgId = (await t.identity.listOrgs(ala.user.id))[0]!.id;
  const agent = { id: AGENT_ID, orgId, slug: 'triager', name: 'Triager' } as Agent;
  const agents: Partial<AgentsService> = {
    getAgent: async (id) => (id === AGENT_ID ? agent : null),
    getAgentBySlug: async (_o, slug) => (slug === 'triager' ? agent : null),
    listAgents: async () => [agent],
  };
  t.services.provide('agents', agents as AgentsService);
  t.services.provide('chatAgents', agents as AgentsService);
  const workflows: Partial<WorkflowsService> = {
    getDefinitionBySlug: async (_o, slug) => (slug === 'fix' ? ({ id: WORKFLOW_ID, slug, name: 'Fix' } as WorkflowDefinition) : null),
  };
  t.services.provide('workflows', workflows as WorkflowsService);
  t.services.provide('chatWorkflows', workflows as WorkflowsService);
  t.services.provide('agentWorkflows', workflows as WorkflowsService);
  t.services.provide('taskWorkflows', workflows as WorkflowsService);
});

afterAll(async () => {
  await t?.close();
  await fx?.cleanup();
});

describe('marketplace responses match the web contracts (PLQ-643 plan row 3.6)', () => {
  it('plan, install, update, settings, installations and uninstall', async () => {
    expectContract(marketplacePlanResponseSchema, await call('GET', '/items/agent/code-reviewer/plan'));
    expectContract(marketplaceInstallResultSchema, await call('POST', '/installations', { kind: 'skill', slug: 'review-checklist', version: '1.0.0' }));
    expectContract(marketplaceInstallResultSchema, await call('POST', '/installations', { kind: 'automation', slug: 'standup' }));
    const updates = await call('GET', '/updates');
    expectContract(marketplaceUpdatesResponseSchema, updates);
    expect(marketplaceUpdatesResponseSchema.parse(updates).updates.length).toBeGreaterThan(0);
    expectContract(marketplaceInstallResultSchema, await call('POST', '/installations/skill/review-checklist/update', {}));
    const settings = await call('GET', '/installations/automation/standup/settings');
    expectContract(marketplaceInstallationSettingsSchema, settings);
    expect(marketplaceInstallationSettingsSchema.parse(settings).fields.length).toBeGreaterThan(0);
    const installations = await call('GET', '/installations');
    expectContract(marketplaceInstallationsResponseSchema, installations);
    expect(marketplaceInstallationsResponseSchema.parse(installations).installations.length).toBe(2);
    expectContract(marketplaceUninstallResultSchema, await call('DELETE', '/installations/skill/review-checklist'));
  });

  it('org items', async () => {
    const created = await call('POST', '/org-items', { kind: 'skill', name: 'Release notes', description: 'Writes release notes', content: '# Release notes\n' });
    expectContract(marketplaceOrgItemResponseSchema, created);
    const id = marketplaceOrgItemResponseSchema.parse(created).item.id;
    expectContract(marketplaceOrgItemResponseSchema, await call('PATCH', `/org-items/${id}`, { content: '# Release notes v2\n' }));
    expectContract(marketplaceOrgItemResponseSchema, await call('GET', `/org-items/${id}`));
    const published = await call('POST', `/org-items/${id}/publish`, { notes: 'First' });
    expectContract(marketplaceOrgItemResponseSchema, published);
    const slug = marketplaceOrgItemResponseSchema.parse(published).item.slug;
    expectContract(marketplaceOrgItemResponseSchema, await call('POST', `/org-items/skill/${slug}/versions`, { bump: 'minor' }));
    const items = await call('GET', '/org-items');
    expectContract(marketplaceOrgItemsResponseSchema, items);
    expect(marketplaceOrgItemsResponseSchema.parse(items).items.length).toBe(1);
  });

  it('channel templates and pins', async () => {
    expectContract(channelTemplatesResponseSchema, await call('GET', '/channel-templates'));
    expectContract(channelTemplatePreviewResponseSchema, await call('POST', '/channel-templates/preview', { slug: 'inc', variables: { name: 'API down' } }));
    const created = await call('POST', '/channels/from-template', { slug: 'inc', variables: { name: 'API down' } });
    expectContract(createFromTemplateResultSchema, created);
    const result = createFromTemplateResultSchema.parse(created);
    expect(result.pins.length).toBe(1);
    expectContract(channelPinsResponseSchema, await call('GET', `/channels/${result.channel.id}/pins`));
    expectContract(channelUnpinResponseSchema, await call('DELETE', `/channels/${result.channel.id}/pins/${result.pins[0]!.id}`));
  });
});
