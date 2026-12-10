import { z } from 'zod';
import type { Id, IsoDate } from './primitives.ts';

export const SIDEBAR_GROUP_SCOPES = ['channels', 'agents'] as const;
export type SidebarGroupScope = (typeof SIDEBAR_GROUP_SCOPES)[number];

export interface SidebarGroup {
  id: string;
  name: string;
  items: Id[];
}

export interface SidebarLayout {
  scope: SidebarGroupScope;
  groups: SidebarGroup[];
  collapsed: string[];
  source: 'personal' | 'org' | 'none';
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

export const updateSidebarLayoutBodySchema = z
  .object({
    groups: groupsSchema.nullable().optional(),
    collapsed: z.array(groupIdSchema).max(SIDEBAR_GROUP_LIMITS.collapsed).optional(),
  })
  .strict()
  .refine((b) => b.groups !== undefined || b.collapsed !== undefined, { message: 'No changes' });
export type UpdateSidebarLayoutBody = z.infer<typeof updateSidebarLayoutBodySchema>;

export const setSidebarOrgDefaultBodySchema = z.object({ groups: groupsSchema.nullable() }).strict();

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
