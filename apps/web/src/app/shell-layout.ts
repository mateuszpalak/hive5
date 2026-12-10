import { useCallback, useSyncExternalStore } from 'react';
import type { NavItem } from '@/module-api';
import { useSession } from './session';

const KEY = 'hive.sidebar.collapsed';
const cache = new Map<string, boolean>();
const listeners = new Set<() => void>();

function read(userId: string): boolean {
  const hit = cache.get(userId);
  if (hit !== undefined) return hit;
  let value = false;
  try {
    value = localStorage.getItem(`${KEY}.${userId}`) === '1';
  } catch {}
  cache.set(userId, value);
  return value;
}

export function setSidebarCollapsed(userId: string, collapsed: boolean): void {
  cache.set(userId, collapsed);
  try {
    if (collapsed) localStorage.setItem(`${KEY}.${userId}`, '1');
    else localStorage.removeItem(`${KEY}.${userId}`);
  } catch {}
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

export function resetSidebarCollapsedCache(): void {
  cache.clear();
}

const within = (pathname: string, prefix: string) => pathname === prefix || pathname.startsWith(`${prefix}/`);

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
