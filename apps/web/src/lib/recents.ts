/**
 * Recently opened places for the ⌘K palette ("most recent on top"). Kept per organization in
 * localStorage on this device. Entries are keyed by their in-app path (`/chat/<id>`, `/tasks/<id>`).
 *
 * - `recordRecent(org, { to, label, kind })` — the palette opened something (label known)
 * - `touchRecent(org, path)` — the user navigated there some other way (sidebar, link): only
 *   paths of known entity kinds are recorded; labels are resolved from live data when shown.
 */

export type RecentKind = 'channel' | 'dm' | 'agent' | 'task' | 'workflow' | 'doc' | 'page' | 'person';

export interface RecentEntry {
  to: string;
  at: number;
  label?: string;
  kind?: RecentKind;
  /** secondary line shown under the label */
  hint?: string;
}

export const MAX_RECENTS = 30;
const KEY_PREFIX = 'hive.palette.recent.';

type StorageLike = Pick<Storage, 'getItem' | 'setItem'>;

function storage(): StorageLike | null {
  try {
    return typeof localStorage === 'undefined' ? null : localStorage;
  } catch {
    return null;
  }
}

const listeners = new Set<() => void>();

export function onRecentsChange(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

export function loadRecents(orgId: string, store: StorageLike | null = storage()): RecentEntry[] {
  try {
    const raw = store?.getItem(KEY_PREFIX + orgId);
    if (!raw) return [];
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((e): e is RecentEntry => typeof e === 'object' && e !== null && typeof (e as RecentEntry).to === 'string' && typeof (e as RecentEntry).at === 'number');
  } catch {
    return [];
  }
}

function save(orgId: string, list: RecentEntry[], store: StorageLike | null): void {
  try {
    store?.setItem(KEY_PREFIX + orgId, JSON.stringify(list));
  } catch {
    /* storage full or blocked — recents are best effort */
  }
  listeners.forEach((l) => l());
}

/** Pure: put `entry` on top (merging with an existing entry for the same path). */
export function pushRecent(list: readonly RecentEntry[], entry: RecentEntry, max = MAX_RECENTS): RecentEntry[] {
  const prev = list.find((e) => e.to === entry.to);
  const merged: RecentEntry = { ...prev, ...Object.fromEntries(Object.entries(entry).filter(([, v]) => v !== undefined)), to: entry.to, at: entry.at } as RecentEntry;
  return [merged, ...list.filter((e) => e.to !== entry.to)].slice(0, max);
}

export function recordRecent(orgId: string, entry: Omit<RecentEntry, 'at'> & { at?: number }, store: StorageLike | null = storage()): void {
  const to = normalizePath(entry.to);
  save(orgId, pushRecent(loadRecents(orgId, store), { ...entry, to, at: entry.at ?? Date.now() }), store);
}

/** Strip query and hash, drop trailing slashes. */
export function normalizePath(path: string): string {
  return path.split(/[?#]/)[0]!.replace(/(.)\/+$/, '$1');
}

const UUID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const ENTITY_PATHS: { re: RegExp; kind: RecentKind }[] = [
  { re: new RegExp(`^/chat/${UUID}$`, 'i'), kind: 'channel' },
  { re: new RegExp(`^/agents/${UUID}$`, 'i'), kind: 'agent' },
  { re: new RegExp(`^/tasks/${UUID}$`, 'i'), kind: 'task' },
  { re: new RegExp(`^/workflows/${UUID}$`, 'i'), kind: 'workflow' },
  { re: new RegExp(`^/knowledge/doc/${UUID}$`, 'i'), kind: 'doc' },
];

/** Kind of an entity path worth remembering (null = not an entity page). */
export function recentKindOf(path: string): RecentKind | null {
  const p = normalizePath(path);
  return ENTITY_PATHS.find((x) => x.re.test(p))?.kind ?? null;
}

/** Navigation outside the palette: remember entity pages, keep any label stored earlier. */
export function touchRecent(orgId: string, path: string, store: StorageLike | null = storage(), now = Date.now()): void {
  const to = normalizePath(path);
  const kind = recentKindOf(to);
  if (!kind) return;
  const list = loadRecents(orgId, store);
  const prev = list.find((e) => e.to === to);
  // channel paths cover DMs too — don't overwrite a more specific kind recorded by the palette
  save(orgId, pushRecent(list, { to, at: now, kind: prev?.kind ?? kind }), store);
}

/** Rank boost for an item opened recently: newest ≈ 0.35, fading with position. */
export function recencyBoost(rank: number): number {
  if (rank < 0) return 0;
  return 0.35 / (1 + rank * 0.35);
}
