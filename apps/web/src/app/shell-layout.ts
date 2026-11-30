import { createContext, useCallback, useContext, useSyncExternalStore } from 'react';
import type { NavItem } from '@/module-api';
import { useSession } from './session';

/**
 * Desktop shell layout state: is the section sidebar (the panel next to the icon rail) hidden?
 * Remembered per user on this device. NOTE: no import of './modules' here — '@/shell' re-exports it.
 */

const KEY = 'hive.sidebar.collapsed';
const cache = new Map<string, boolean>();
const listeners = new Set<() => void>();

function read(userId: string): boolean {
  const hit = cache.get(userId);
  if (hit !== undefined) return hit;
  let value = false;
  try {
    value = localStorage.getItem(`${KEY}.${userId}`) === '1';
  } catch {
    /* storage unavailable (private mode) */
  }
  cache.set(userId, value);
  return value;
}

export function setSidebarCollapsed(userId: string, collapsed: boolean): void {
  cache.set(userId, collapsed);
  try {
    if (collapsed) localStorage.setItem(`${KEY}.${userId}`, '1');
    else localStorage.removeItem(`${KEY}.${userId}`);
  } catch {
    /* storage unavailable (private mode) */
  }
  listeners.forEach((l) => l());
}

export function toggleSidebarCollapsed(userId: string): void {
  setSidebarCollapsed(userId, !read(userId));
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

/** `[collapsed, toggle]` — the section sidebar's hidden state (⌘\ / the top-bar button). */
export function useSidebarCollapsed(): [boolean, () => void] {
  const { user } = useSession();
  const collapsed = useSyncExternalStore(
    subscribe,
    () => read(user.id),
    () => false,
  );
  const toggle = useCallback(() => toggleSidebarCollapsed(user.id), [user.id]);
  return [collapsed, toggle];
}

/**
 * Is the section sidebar showing on desktop (every section has one; false while collapsed with ⌘\)?
 * Pages use it to avoid doubling what the sidebar shows: in-page tabs / filters that moved into the
 * sidebar render with `md:hidden` while it is open (Knowledge's tree, Workflow's tabs, Settings …).
 * Phones never show it docked — pair it with `md:` classes.
 */
export const SectionSidebarContext = createContext(false);
export const useSectionSidebarOpen = (): boolean => useContext(SectionSidebarContext);

/** test helper */
export function resetSidebarCollapsedCache(): void {
  cache.clear();
}

const within = (pathname: string, prefix: string) => pathname === prefix || pathname.startsWith(`${prefix}/`);

/** The rail section a path belongs to: the item whose `to` / `match` prefix is the longest match. */
export function activeNavItem<T extends Pick<NavItem, 'to' | 'match'>>(pathname: string, items: readonly T[]): T | null {
  let best: T | null = null;
  let bestLength = -1;
  for (const item of items) {
    for (const prefix of [item.to, ...(item.match ?? [])]) {
      if (within(pathname, prefix) && prefix.length > bestLength) {
        best = item;
        bestLength = prefix.length;
      }
    }
  }
  return best;
}
