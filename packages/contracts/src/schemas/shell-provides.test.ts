import { describe, expect, it } from 'vitest';
import { catalogItemsResponseSchema } from './marketplace.ts';
import { dashboardDataSchema } from './dashboard.ts';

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
});
