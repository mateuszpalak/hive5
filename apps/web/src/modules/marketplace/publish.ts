import { marketplaceOrgItemResponseSchema, marketplaceOrgItemsResponseSchema, type OrgItemSummary } from '@hive/contracts';
import { api, type PublishKind, type PublishPayload, type VersionBump } from '@/shell';

export interface PublishResult {
  version: string;
  created: boolean;
}

export async function findOrgItem(kind: PublishKind, slug: string): Promise<OrgItemSummary | null> {
  const { items } = await api.get('/api/marketplace/org-items', marketplaceOrgItemsResponseSchema, { query: { kind } });
  return items.find((i) => i.slug === slug) ?? null;
}

export async function publishToOrgMarketplace(payload: PublishPayload, opts: { bump?: VersionBump; notes?: string } = {}): Promise<PublishResult> {
  const editable = {
    name: payload.name,
    description: payload.description ?? '',
    ...(payload.icon !== undefined ? { icon: payload.icon } : {}),
    ...(payload.category ? { category: payload.category } : {}),
    ...(payload.tags ? { tags: payload.tags } : {}),
    content: payload.content,
    ...(payload.agent ? { agent: payload.agent } : {}),
  };
  const existing = await findOrgItem(payload.kind, payload.slug);
  let draft: { id: string; version: string };
  let created = false;
  if (!existing) {
    draft = (await api.post('/api/marketplace/org-items', { kind: payload.kind, slug: payload.slug, version: '0.1.0', ...editable }, marketplaceOrgItemResponseSchema)).item;
    created = true;
  } else {
    draft = existing.draft
      ? { id: existing.draft.id, version: existing.draft.version }
      : (await api.post(`/api/marketplace/org-items/${payload.kind}/${payload.slug}/versions`, { bump: opts.bump ?? 'patch' }, marketplaceOrgItemResponseSchema)).item;
    draft = (await api.patch(`/api/marketplace/org-items/${draft.id}`, editable, marketplaceOrgItemResponseSchema)).item;
  }
  const published = (await api.post(`/api/marketplace/org-items/${draft.id}/publish`, { notes: opts.notes ?? '' }, marketplaceOrgItemResponseSchema)).item;
  return { version: published.version, created };
}
