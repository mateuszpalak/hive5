import { api } from './api';

/**
 * Publish a definition created in its own module (agent, workflow, automation …) to the org
 * marketplace: first time → new org item (0.1.0 → published), later → a new version (bump) with
 * the current content. Used by the "Publish in the organization marketplace" actions.
 */

export type PublishKind = 'agent' | 'skill' | 'workflow' | 'automation' | 'guideline';
export type VersionBump = 'patch' | 'minor' | 'major';

export interface PublishPayload {
  kind: PublishKind;
  slug: string;
  name: string;
  description?: string;
  icon?: string | null;
  category?: string;
  tags?: string[];
  /** main content: AGENT.md, workflow.json, automation.json, SKILL.md body, GUIDELINE.md */
  content: string;
  agent?: { role: string; persona?: string; model?: string; provider?: string; permissions?: 'read_only' | 'ask_first' | 'full'; skills?: string[]; apps?: string[]; avatar?: string | null };
}

interface OrgItemSummaryLite {
  kind: string;
  slug: string;
  latestPublished: string | null;
  draft: { id: string; version: string } | null;
}

interface EditableLite {
  id: string;
  version: string;
}

export interface PublishResult {
  version: string;
  created: boolean;
}

export async function findOrgItem(kind: PublishKind, slug: string): Promise<OrgItemSummaryLite | null> {
  const { items } = await api.get<{ items: OrgItemSummaryLite[] }>('/api/marketplace/org-items', { query: { kind } });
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
  let draft: EditableLite;
  let created = false;
  if (!existing) {
    draft = (await api.post<{ item: EditableLite }>('/api/marketplace/org-items', { kind: payload.kind, slug: payload.slug, version: '0.1.0', ...editable })).item;
    created = true;
  } else {
    draft = existing.draft
      ? { id: existing.draft.id, version: existing.draft.version }
      : (await api.post<{ item: EditableLite }>(`/api/marketplace/org-items/${payload.kind}/${payload.slug}/versions`, { bump: opts.bump ?? 'patch' })).item;
    draft = (await api.patch<{ item: EditableLite }>(`/api/marketplace/org-items/${draft.id}`, editable)).item;
  }
  const published = (await api.post<{ item: EditableLite }>(`/api/marketplace/org-items/${draft.id}/publish`, { notes: opts.notes ?? '' })).item;
  return { version: published.version, created };
}
