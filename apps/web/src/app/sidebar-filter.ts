import { useCallback, useSyncExternalStore } from 'react';
import type { SidebarFilter } from '@/module-api';
import { useSession } from './session';

export const SIDEBAR_FILTERS: readonly SidebarFilter[] = ['all', 'unread', 'mentions', 'dm', 'agents'];

const KEY = 'hive.sidebar.filter';
const cache = new Map<string, SidebarFilter>();
const listeners = new Set<() => void>();

const isFilter = (v: unknown): v is SidebarFilter => SIDEBAR_FILTERS.includes(v as SidebarFilter);

function read(userId: string): SidebarFilter {
  let value = cache.get(userId);
  if (value) return value;
  value = 'all';
  try {
    const stored = localStorage.getItem(`${KEY}.${userId}`);
    if (isFilter(stored)) value = stored;
  } catch {
    /* storage unavailable (private mode) */
  }
  cache.set(userId, value);
  return value;
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** The current sidebar filter, remembered per user in this browser. */
export function useSidebarFilter(): [SidebarFilter, (next: SidebarFilter) => void] {
  const { user } = useSession();
  const filter = useSyncExternalStore(
    subscribe,
    () => read(user.id),
    () => 'all' as const,
  );
  const set = useCallback(
    (next: SidebarFilter) => {
      cache.set(user.id, next);
      try {
        localStorage.setItem(`${KEY}.${user.id}`, next);
      } catch {
        /* storage unavailable (private mode) */
      }
      listeners.forEach((l) => l());
    },
    [user.id],
  );
  return [filter, set];
}

/** test helper: forget the in-memory copy (localStorage is the source of truth across reloads) */
export function resetSidebarFilterCache(): void {
  cache.clear();
}
