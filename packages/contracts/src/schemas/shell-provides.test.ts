import { describe, expect, it } from 'vitest';
import { catalogItemDetailResponseSchema, catalogItemsResponseSchema, orgItemRefsResponseSchema, orgItemVersionRefResponseSchema } from './marketplace.ts';
import { dashboardDataSchema } from './dashboard.ts';
import { providerNamesResponseSchema } from './agents.ts';

const item = {
  kind: 'agent',
  slug: 'reviewer',
  name: 'Reviewer',
  description: 'Reviews pull requests',
  author: 'Hive5',
  icon: null,
  category: 'engineering',
  tags: ['review'],
  latestVersion: '0.1.0',
  versions: ['0.1.0'],
  source: 'builtin',
  installed: null,
  updateAvailable: false,
  installable: true,
  codeAvailable: null,
};

describe('response schemas the shell reaches through module provides', () => {
  it('catalog items keep known kinds and drop an unknown one', () => {
    const parsed = catalogItemsResponseSchema.parse({ items: [item, { ...item, kind: 'hologram' }] });
    expect(parsed.items).toEqual([item]);
    expect(catalogItemsResponseSchema.safeParse({ items: [{ ...item, slug: 7 }] }).success).toBe(false);
  });

  it('a catalog item detail', () => {
    const detail = {
      ...item,
      version: '0.1.0',
      manifest: { kind: 'agent' },
      sha256: 'abc',
      entry: null,
      content: '# Reviewer',
      files: [{ path: 'AGENT.md', size: 10, content: null }],
      dependencies: [],
      dependents: [],
      changelog: [{ version: '0.1.0', notes: 'First' }],
      changelogSinceInstalled: [],
      orgItemId: null,
    };
    expect(catalogItemDetailResponseSchema.parse({ item: detail }).item).toEqual(detail);
    expect(catalogItemDetailResponseSchema.safeParse({ item: { ...detail, files: null } }).success).toBe(false);
  });

  it('org items for publishing', () => {
    const refs = { items: [{ kind: 'agent', slug: 'reviewer', name: 'Reviewer', latestPublished: '0.1.0', draft: { id: 'd1', version: '0.1.1', updatedAt: '2026-12-10T10:00:00Z' } }] };
    expect(orgItemRefsResponseSchema.parse(refs).items[0]!.draft).toEqual({ id: 'd1', version: '0.1.1', updatedAt: '2026-12-10T10:00:00Z' });
    expect(orgItemVersionRefResponseSchema.parse({ item: { id: 'd1', version: '0.1.1', content: 'x' } }).item.version).toBe('0.1.1');
    expect(orgItemVersionRefResponseSchema.safeParse({ item: { id: 'd1' } }).success).toBe(false);
  });

  it('dashboard data drops decisions of an unknown kind', () => {
    const decision = { key: 'k1', kind: 'tool_approval', title: 'Approve', link: '/agents/runs/r1', createdAt: '2026-12-10T10:00:00Z', ref: { runId: 'r1' } };
    const data = {
      decisions: [decision, { ...decision, key: 'k2', kind: 'telepathy' }],
      counters: {},
      activity: [],
      limits: null,
      teamLimits: null,
      unavailable: [],
      generatedAt: '2026-12-10T10:00:00Z',
    };
    expect(dashboardDataSchema.parse(data).decisions).toEqual([decision]);
    expect(dashboardDataSchema.safeParse({ ...data, decisions: [{ ...decision, link: 5 }] }).success).toBe(false);
  });

  it('provider names', () => {
    expect(providerNamesResponseSchema.parse({ providers: [{ id: 'claude', name: 'Claude', models: [] }] }).providers[0]).toMatchObject({ id: 'claude', name: 'Claude' });
  });
});
