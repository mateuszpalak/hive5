import { z } from 'zod';
import type { Id, IsoDate } from './domain.ts';

/**
 * Idea U8 — channel categories (Czat) and agent groups (Agenci) in the section sidebar.
 *
 * Scope: every person arranges their own sidebar (per org). An org admin can publish an arrangement
 * as the org default: whoever has not arranged their own sidebar sees it, and „Przywróć domyślne”
 * goes back to it. The first edit of the groups copies the default into the person's own layout;
 * collapsing a group never does (the collapsed list is always personal).
 *
 * Item ids are channel ids (`channels`) or agent ids (`agents`). The server does not check them:
 * the client shows only what the person can see, and ignores the rest.
 */

export const SIDEBAR_GROUP_SCOPES = ['channels', 'agents'] as const;
export type SidebarGroupScope = (typeof SIDEBAR_GROUP_SCOPES)[number];

export interface SidebarGroup {
  /** client-made id, stable across renames (also the key of the collapsed state) */
  id: string;
  name: string;
  /** channel / agent ids in the person's order */
  items: Id[];
}

export interface SidebarLayout {
  scope: SidebarGroupScope;
  /** the groups shown: the person's own, else the org default, else none */
  groups: SidebarGroup[];
  /** ids of the collapsed groups (always the person's own) */
  collapsed: string[];
  /** where `groups` comes from */
  source: 'personal' | 'org' | 'none';
  /** the org default, when an admin set one */
  orgDefault: { groups: SidebarGroup[]; updatedAt: IsoDate } | null;
}

export const SIDEBAR_GROUP_LIMITS = { groups: 40, name: 40, items: 1000, collapsed: 60 } as const;

const groupIdSchema = z.string().regex(/^[A-Za-z0-9_-]{1,40}$/);

export const sidebarGroupSchema = z.object({
  id: groupIdSchema,
  name: z.string().trim().min(1).max(SIDEBAR_GROUP_LIMITS.name),
  items: z.array(z.string().uuid()).max(SIDEBAR_GROUP_LIMITS.items),
});

const groupsSchema = z.array(sidebarGroupSchema).max(SIDEBAR_GROUP_LIMITS.groups);

/** PATCH /api/sidebar-layouts/:scope — `groups: null` drops the own groups (back to the org default) */
export const updateSidebarLayoutBodySchema = z
  .object({
    groups: groupsSchema.nullable().optional(),
    collapsed: z.array(groupIdSchema).max(SIDEBAR_GROUP_LIMITS.collapsed).optional(),
  })
  .strict()
  .refine((b) => b.groups !== undefined || b.collapsed !== undefined, { message: 'Brak zmian' });
export type UpdateSidebarLayoutBody = z.infer<typeof updateSidebarLayoutBodySchema>;

/** PUT /api/sidebar-layouts/:scope/org-default (admin) — `groups: null` removes the org default */
export const setSidebarOrgDefaultBodySchema = z.object({ groups: groupsSchema.nullable() }).strict();

/**
 * Keeps the first occurrence of every item and group id (an item lives in one group), drops
 * empty-after-trim names (the schema already rejects them).
 */
export function normalizeSidebarGroups(groups: readonly SidebarGroup[]): SidebarGroup[] {
  const seenGroups = new Set<string>();
  const seenItems = new Set<string>();
  const out: SidebarGroup[] = [];
  for (const g of groups) {
    if (seenGroups.has(g.id)) continue;
    seenGroups.add(g.id);
    const items = g.items.filter((id) => !seenItems.has(id) && (seenItems.add(id), true));
    out.push({ id: g.id, name: g.name.trim(), items });
  }
  return out;
}
