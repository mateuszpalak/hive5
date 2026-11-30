import { useCallback, useMemo } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import type { SidebarGroup, SidebarGroupScope, SidebarLayout, UpdateSidebarLayoutBody } from '@hive/contracts';
import { api } from '@/lib/api';
import { useWsEvent } from '@/lib/hooks';
import { useServerCapability } from '@/lib/server-contract';
import { toast } from '@/ui';
import { useSession } from './session';
import { shellMessages } from './messages';

/**
 * Idea U8: channel categories (Chat) and agent groups (Agents). Pure helpers over the group list
 * plus `useSidebarGroups(scope)`: the person's layout from the server, saved optimistically and kept in
 * sync across devices (`sidebar.layout.changed`).
 */

/** pseudo-group of everything not in a group ("Channels" / "Other agents"); its collapsed state is stored like any group's */
export const REST_GROUP = '__rest';

export interface Arranged<T> {
  groups: { group: SidebarGroup; members: T[] }[];
  rest: T[];
}

/** Splits `items` into the groups (in each group's order) and the rest (in the given order). */
export function arrangeGroups<T>(items: readonly T[], groups: readonly SidebarGroup[], idOf: (item: T) => string): Arranged<T> {
  const byId = new Map(items.map((it) => [idOf(it), it]));
  const placed = new Set<string>();
  const out = groups.map((group) => {
    const members: T[] = [];
    for (const id of group.items) {
      const it = byId.get(id);
      if (it === undefined || placed.has(id)) continue;
      placed.add(id);
      members.push(it);
    }
    return { group, members };
  });
  return { groups: out, rest: items.filter((it) => !placed.has(idOf(it))) };
}

export function groupOf(groups: readonly SidebarGroup[], itemId: string): string | null {
  return groups.find((g) => g.items.includes(itemId))?.id ?? null;
}

export function newGroupId(): string {
  return `g${Date.now().toString(36)}${Math.random().toString(36).slice(2, 7)}`;
}

export function createGroup(groups: readonly SidebarGroup[], id: string, name: string): SidebarGroup[] {
  return [...groups, { id, name, items: [] }];
}

export function renameGroup(groups: readonly SidebarGroup[], id: string, name: string): SidebarGroup[] {
  const trimmed = name.trim().slice(0, 40);
  if (!trimmed) return [...groups];
  return groups.map((g) => (g.id === id ? { ...g, name: trimmed } : g));
}

export function deleteGroup(groups: readonly SidebarGroup[], id: string): SidebarGroup[] {
  return groups.filter((g) => g.id !== id);
}

/** Moves a group to `index` (clamped). */
export function moveGroup(groups: readonly SidebarGroup[], id: string, index: number): SidebarGroup[] {
  const from = groups.findIndex((g) => g.id === id);
  if (from < 0) return [...groups];
  const next = groups.filter((g) => g.id !== id);
  next.splice(Math.max(0, Math.min(index, next.length)), 0, groups[from]!);
  return next;
}

export type ItemPlace = { before: string } | { after: string } | 'start' | 'end';

/**
 * Puts an item into a group (`null` = out of every group) at `place`; a neighbour that is not in the
 * target group falls back to the end.
 */
export function moveItem(groups: readonly SidebarGroup[], itemId: string, to: string | null, place: ItemPlace = 'end'): SidebarGroup[] {
  return groups.map((g) => {
    const items = g.items.filter((id) => id !== itemId);
    if (g.id !== to) return items.length === g.items.length ? g : { ...g, items };
    let at = items.length;
    if (place === 'start') at = 0;
    else if (typeof place === 'object') {
      const ref = items.indexOf('before' in place ? place.before : place.after);
      if (ref >= 0) at = 'before' in place ? ref : ref + 1;
    }
    items.splice(at, 0, itemId);
    return { ...g, items };
  });
}

/** Moves an item one step up / down inside its group (no-op at the edges or outside groups). */
export function nudgeItem(groups: readonly SidebarGroup[], itemId: string, delta: -1 | 1): SidebarGroup[] {
  return groups.map((g) => {
    const i = g.items.indexOf(itemId);
    const j = i + delta;
    if (i < 0 || j < 0 || j >= g.items.length) return g;
    const items = [...g.items];
    [items[i], items[j]] = [items[j]!, items[i]!];
    return { ...g, items };
  });
}

// ---- server state ------------------------------------------------------------------------------

export const sidebarLayoutKey = (orgId: string, scope: SidebarGroupScope) => ['core', 'sidebar-layout', orgId, scope] as const;

const emptyLayout = (scope: SidebarGroupScope): SidebarLayout => ({ scope, groups: [], collapsed: [], source: 'none', orgDefault: null });

export interface SidebarGroupsApi {
  layout: SidebarLayout;
  groups: SidebarGroup[];
  isCollapsed(id: string): boolean;
  setCollapsed(id: string, collapsed: boolean): void;
  /** saves the person's own groups (the first edit copies the org default) */
  setGroups(next: SidebarGroup[] | ((current: SidebarGroup[]) => SidebarGroup[])): void;
  /** drops the own groups: back to the org default */
  resetToDefault(): void;
  /** admins: publish the current groups as the org default (`null` removes it) */
  publishDefault(groups: SidebarGroup[] | null): Promise<void>;
  canPublish: boolean;
}

export function useSidebarGroups(scope: SidebarGroupScope): SidebarGroupsApi {
  const { org, hasRole } = useSession();
  const qc = useQueryClient();
  const key = sidebarLayoutKey(org.id, scope);
  // PLQ-421: a server without `sidebar-groups` → the plain sidebar, no failing request
  const supported = useServerCapability('sidebar-groups') !== false;
  const query = useQuery({
    queryKey: key,
    queryFn: async () => (await api.get<{ layout: SidebarLayout }>(`/api/sidebar-layouts/${scope}`)).layout,
    enabled: supported,
    staleTime: 60_000,
  });
  // another device / tab, or an admin publishing the org default
  useWsEvent('sidebar.layout.changed', (p) => {
    if (p.orgId === org.id && p.scope === scope) void qc.invalidateQueries({ queryKey: key });
  });

  const current = useCallback(() => qc.getQueryData<SidebarLayout>(key) ?? query.data ?? emptyLayout(scope), [qc, key, query.data, scope]);

  const save = useMutation({
    mutationFn: (body: UpdateSidebarLayoutBody) => api.patch<{ layout: SidebarLayout }>(`/api/sidebar-layouts/${scope}`, body),
    onMutate: async (body) => {
      await qc.cancelQueries({ queryKey: key });
      const prev = current();
      const groups = body.groups === undefined ? prev.groups : body.groups === null ? (prev.orgDefault?.groups ?? []) : body.groups;
      const source = body.groups === undefined ? prev.source : body.groups === null ? (prev.orgDefault ? 'org' : 'none') : 'personal';
      qc.setQueryData<SidebarLayout>(key, { ...prev, groups, source, collapsed: body.collapsed ?? prev.collapsed });
    },
    onSuccess: ({ layout }) => qc.setQueryData(key, layout),
    onError: () => {
      toast.error(shellMessages.t('sidebar.layoutSaveFailed'), { description: shellMessages.t('sidebar.tryAgain') });
      void qc.invalidateQueries({ queryKey: key });
    },
  });

  const layout = query.data ?? emptyLayout(scope);
  return useMemo<SidebarGroupsApi>(() => {
    const collapsed = new Set(layout.collapsed);
    return {
      layout,
      groups: layout.groups,
      isCollapsed: (id) => collapsed.has(id),
      setCollapsed: (id, value) => {
        const set = new Set(current().collapsed);
        if (value) set.add(id);
        else set.delete(id);
        save.mutate({ collapsed: [...set].slice(-60) });
      },
      setGroups: (next) => {
        const groups = typeof next === 'function' ? next(current().groups) : next;
        save.mutate({ groups });
      },
      resetToDefault: () => save.mutate({ groups: null }),
      publishDefault: async (groups) => {
        const { layout: fresh } = await api.put<{ layout: SidebarLayout }>(`/api/sidebar-layouts/${scope}/org-default`, { groups });
        qc.setQueryData(key, fresh);
      },
      canPublish: hasRole('admin'),
    };
    // `save.mutate` is stable; the rest is derived from `layout`
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [layout, current, hasRole, scope, qc]);
}
