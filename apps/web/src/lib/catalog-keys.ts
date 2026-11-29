import type { CatalogKind } from '@hive/contracts';

/** Query keys of the catalog (/api/marketplace), shared by the marketplace and agents modules. */
export const catalogKeys = {
  all: (orgId: string) => ['marketplace', orgId] as const,
  items: (orgId: string, kind?: CatalogKind, q?: string) => ['marketplace', orgId, 'items', kind ?? 'all', q ?? ''] as const,
  item: (orgId: string, kind: string, slug: string, version?: string) => ['marketplace', orgId, 'item', kind, slug, version ?? 'latest'] as const,
  plan: (orgId: string, kind: string, slug: string, version?: string) => ['marketplace', orgId, 'plan', kind, slug, version ?? 'latest'] as const,
  installations: (orgId: string) => ['marketplace', orgId, 'installations'] as const,
  updates: (orgId: string) => ['marketplace', orgId, 'updates'] as const,
  settings: (orgId: string, kind: string, slug: string) => ['marketplace', orgId, 'settings', kind, slug] as const,
  orgItems: (orgId: string) => ['marketplace', orgId, 'org-items'] as const,
  orgItem: (orgId: string, id: string) => ['marketplace', orgId, 'org-item', id] as const,
};
