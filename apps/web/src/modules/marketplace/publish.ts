import { orgItemRefsResponseSchema, orgItemVersionRefResponseSchema, type OrgItemRef, type OrgItemVersionRef } from '@hive/contracts';
import { api, type PublishKind, type PublishPayload, type VersionBump } from '@/shell';

export interface PublishResult {
  version: string;
  created: boolean;
}

export async function findOrgItem(kind: PublishKind, slug: string): Promise<OrgItemRef | null> {
  const { items } = await api.get('/api/marketplace/org-items', orgItemRefsResponseSchema, { query: { kind } });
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
  let draft: OrgItemVersionRef;
  let created = false;
  if (!existing) {
    draft = (await api.post('/api/marketplace/org-items', { kind: payload.kind, slug: payload.slug, version: '0.1.0', ...editable }, orgItemVersionRefResponseSchema)).item;
    created = true;
  } else {
    draft = existing.draft
      ? { id: existing.draft.id, version: existing.draft.version }
      : (await api.post(`/api/marketplace/org-items/${payload.kind}/${payload.slug}/versions`, { bump: opts.bump ?? 'patch' }, orgItemVersionRefResponseSchema)).item;
    draft = (await api.patch(`/api/marketplace/org-items/${draft.id}`, editable, orgItemVersionRefResponseSchema)).item;
  }
  const published = (await api.post(`/api/marketplace/org-items/${draft.id}/publish`, { notes: opts.notes ?? '' }, orgItemVersionRefResponseSchema)).item;
  return { version: published.version, created };
}
