import type { LucideIcon } from 'lucide-react';
import type { Id } from '@hive/contracts';
import type { PaletteCommandContext } from '@/module-api';
import { fuzzyScoreAny } from './fuzzy';
import { normalizePath, recencyBoost, type RecentEntry, type RecentKind } from './recents';

/**
 * Pure model of the ⌘K palette (PLAN §15.1 p.1): items from every source, fuzzy ranking with
 * Polish diacritics folding, recent items first, grouping. The React part is app/CommandPalette.
 */

export type PaletteItemKind = RecentKind | 'command' | 'message';

export interface PaletteItem {
  /** unique within the palette */
  key: string;
  kind: PaletteItemKind;
  label: string;
  hint?: string;
  keywords?: string[];
  /** group heading when listed by kind */
  group: string;
  to?: string;
  run?: (ctx: PaletteCommandContext) => void | 'keep-open' | Promise<void>;
  icon?: LucideIcon;
  avatar?: { name: string; src: string | null; kind: 'user' | 'agent' };
  shortcut?: string;
  unread?: number;
  /** already ranked by the server (search hits): kept even when the label doesn't fuzzy-match */
  serverRanked?: boolean;
}

export interface PaletteGroup {
  heading: string;
  items: PaletteItem[];
}

export const GROUP = {
  recent: 'Ostatnie',
  unread: 'Nieprzeczytane',
  channels: 'Kanały',
  dms: 'Wiadomości prywatne',
  people: 'Osoby',
  agents: 'Agenci',
  tasks: 'Zadania',
  workflows: 'Workflow',
  docs: 'Wiedza',
  messages: 'Wiadomości',
  pages: 'Strony',
  commands: 'Polecenia',
} as const;

const KIND_LABEL: Record<PaletteItemKind, string> = {
  channel: 'Kanał',
  dm: 'Wiadomość prywatna',
  person: 'Osoba',
  agent: 'Agent',
  task: 'Zadanie',
  workflow: 'Workflow',
  doc: 'Dokument',
  page: 'Strona',
  command: 'Polecenie',
  message: 'Wiadomość',
};

export function kindLabel(kind: PaletteItemKind): string {
  return KIND_LABEL[kind];
}

export interface RankOptions {
  /** max items per group when searching */
  perGroup?: number;
  /** max recent items with an empty query */
  recentLimit?: number;
}

interface Scored {
  item: PaletteItem;
  score: number;
}

/**
 * Empty query: recent items, then unread conversations, then commands and pages.
 * With a query: items matching it, grouped by kind; groups ordered by their best hit; recently
 * opened items get a boost (so the channel you use every day wins over a similar name).
 */
export function rankPalette(query: string, items: readonly PaletteItem[], recents: readonly RecentEntry[], opts: RankOptions = {}): PaletteGroup[] {
  const perGroup = opts.perGroup ?? 6;
  const recentRank = new Map<string, number>();
  recents.forEach((r, i) => recentRank.set(normalizePath(r.to), i));
  const rankOf = (item: PaletteItem) => (item.to ? (recentRank.get(normalizePath(item.to)) ?? -1) : -1);

  if (!query.trim()) return emptyQueryGroups(items, recents, rankOf, opts.recentLimit ?? 8);

  const scored: Scored[] = [];
  for (const item of items) {
    const s = fuzzyScoreAny(query, item.label, [...(item.keywords ?? []), ...(item.hint ? [item.hint] : [])]);
    if (s === null && !item.serverRanked) continue;
    const base = s ?? 0.3;
    scored.push({ item, score: base + recencyBoost(rankOf(item)) + (item.unread ? 0.02 : 0) });
  }
  const byGroup = new Map<string, Scored[]>();
  for (const s of scored) {
    const list = byGroup.get(s.item.group) ?? [];
    list.push(s);
    byGroup.set(s.item.group, list);
  }
  const groups = [...byGroup.entries()].map(([heading, list]) => {
    const sorted = dedupe(list.sort((a, b) => b.score - a.score || a.item.label.localeCompare(b.item.label, 'pl'))).slice(0, perGroup);
    return { heading, items: sorted.map((s) => s.item), best: sorted[0]?.score ?? 0 };
  });
  return groups
    .filter((g) => g.items.length > 0)
    .sort((a, b) => b.best - a.best)
    .map(({ heading, items: list }) => ({ heading, items: list }));
}

function dedupe(list: Scored[]): Scored[] {
  const seen = new Set<string>();
  return list.filter((s) => {
    const k = s.item.to ? `to:${normalizePath(s.item.to)}` : `key:${s.item.key}`;
    if (seen.has(k)) return false;
    seen.add(k);
    return true;
  });
}

function emptyQueryGroups(items: readonly PaletteItem[], recents: readonly RecentEntry[], rankOf: (i: PaletteItem) => number, recentLimit: number): PaletteGroup[] {
  const groups: PaletteGroup[] = [];
  const byPath = new Map<string, PaletteItem>();
  for (const item of items) if (item.to && item.kind !== 'command' && item.kind !== 'message') byPath.set(normalizePath(item.to), byPath.get(normalizePath(item.to)) ?? item);

  const recent: PaletteItem[] = [];
  const used = new Set<string>();
  for (const r of recents) {
    if (recent.length >= recentLimit) break;
    const to = normalizePath(r.to);
    if (used.has(to)) continue;
    const live = byPath.get(to);
    const item: PaletteItem | null = live
      ? { ...live, group: GROUP.recent }
      : r.label
        ? { key: `recent:${to}`, kind: r.kind ?? 'page', label: r.label, ...(r.hint ? { hint: r.hint } : {}), group: GROUP.recent, to }
        : null;
    if (!item) continue;
    used.add(to);
    recent.push(item);
  }
  if (recent.length) groups.push({ heading: GROUP.recent, items: recent });

  const unread = items
    .filter((i) => (i.kind === 'channel' || i.kind === 'dm') && (i.unread ?? 0) > 0 && !(i.to && used.has(normalizePath(i.to))))
    .sort((a, b) => (b.unread ?? 0) - (a.unread ?? 0) || rankOf(b) - rankOf(a))
    .slice(0, 5);
  if (unread.length) groups.push({ heading: GROUP.unread, items: unread.map((i) => ({ ...i, group: GROUP.unread })) });

  const commands = items.filter((i) => i.kind === 'command');
  if (commands.length) groups.push({ heading: GROUP.commands, items: commands });
  const pages = items.filter((i) => i.kind === 'page' && !(i.to && used.has(normalizePath(i.to))));
  if (pages.length) groups.push({ heading: GROUP.pages, items: pages });
  return groups;
}

// ---------------------------------------------------------------------------------------------
// Unread channel navigation (Alt+↑ / Alt+↓)
// ---------------------------------------------------------------------------------------------

export interface UnreadChannelLike {
  id: Id;
  kind: string;
  name: string;
  isDefault?: boolean;
  projectId?: Id | null;
  unread: number;
  mentions: number;
  lastMessageAt: string | null;
  createdAt: string;
  archivedAt?: string | null;
}

export const isDirectKind = (kind: string): boolean => kind === 'dm' || kind === 'group_dm';

/** Same order as the sidebar: channels (default first, then by name), then DMs (newest first). */
export function sidebarOrder<T extends UnreadChannelLike>(list: readonly T[], projectId: Id | null = null): T[] {
  const channels = list
    .filter((c) => !isDirectKind(c.kind) && (!projectId || !c.projectId || c.projectId === projectId))
    .sort((a, b) => (Boolean(a.isDefault) === Boolean(b.isDefault) ? a.name.localeCompare(b.name, 'pl') : a.isDefault ? -1 : 1));
  const dms = list.filter((c) => isDirectKind(c.kind)).sort((a, b) => (b.lastMessageAt ?? b.createdAt).localeCompare(a.lastMessageAt ?? a.createdAt));
  return [...channels, ...dms];
}

export function hasUnread(c: Pick<UnreadChannelLike, 'unread' | 'mentions'>): boolean {
  return c.unread > 0 || c.mentions > 0;
}

/**
 * The previous (`-1`) / next (`1`) conversation with unread messages, relative to `currentId` in
 * `ordered` (wrapping around). Without a current channel: the first (next) or last (previous).
 */
export function adjacentUnread<T extends UnreadChannelLike>(ordered: readonly T[], currentId: Id | null, dir: 1 | -1): T | null {
  const n = ordered.length;
  if (!n) return null;
  const start = currentId ? ordered.findIndex((c) => c.id === currentId) : -1;
  for (let step = 1; step <= n; step++) {
    const idx = start < 0 ? (dir === 1 ? step - 1 : n - step) : (((start + dir * step) % n) + n) % n;
    const c = ordered[idx]!;
    if (c.id !== currentId && hasUnread(c)) return c;
  }
  return null;
}

/** `/chat/<uuid>` → channel id */
export function channelIdFromPath(pathname: string): Id | null {
  const m = /^\/chat\/([0-9a-f-]{36})(?:\/|$)/i.exec(pathname);
  return m?.[1] ?? null;
}

/** Group items by `group`, keeping the order of first appearance (no ranking). */
export function groupItems(items: readonly PaletteItem[]): PaletteGroup[] {
  const map = new Map<string, PaletteItem[]>();
  for (const item of items) {
    const list = map.get(item.group) ?? [];
    list.push(item);
    map.set(item.group, list);
  }
  return [...map.entries()].map(([heading, list]) => ({ heading, items: list }));
}
