import { useCallback, useSyncExternalStore } from 'react';
import { useSession } from '../session';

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

export function setPanelCollapsed(userId: string, collapsed: boolean): void {
  cache.set(userId, collapsed);
  try {
    if (collapsed) localStorage.setItem(`${KEY}.${userId}`, '1');
    else localStorage.removeItem(`${KEY}.${userId}`);
  } catch {}
  listeners.forEach((l) => l());
}

export function togglePanelCollapsed(userId: string): void {
  setPanelCollapsed(userId, !read(userId));
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function usePanelCollapsed(): [boolean, () => void] {
  const { user } = useSession();
  const collapsed = useSyncExternalStore(
    subscribe,
    () => read(user.id),
    () => false,
  );
  const toggle = useCallback(() => togglePanelCollapsed(user.id), [user.id]);
  return [collapsed, toggle];
}

export function resetPanelCollapsedCache(): void {
  cache.clear();
}

export const SECTION_PANEL_ID = 'section-panel';
export const PANEL_TOGGLE_SHORTCUT = 'mod+\\';
