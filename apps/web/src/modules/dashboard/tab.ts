import { useSyncExternalStore } from 'react';

/**
 * The Dashboard's view (Overview / Inbox), shared by the page and its section sidebar (PLQ-445).
 * Remembered in this browser; `?tab=inbox|overview` (links from reminders / notifications) wins.
 */
export type DashboardTab = 'overview' | 'inbox';
const TAB_KEY = 'hive.dashboard.tab';

const listeners = new Set<() => void>();
let current: DashboardTab | null = null;

function fromUrl(): DashboardTab | null {
  try {
    const tab = new URLSearchParams(window.location.search).get('tab');
    return tab === 'inbox' || tab === 'overview' ? tab : null;
  } catch {
    return null;
  }
}

function read(): DashboardTab {
  if (current) return current;
  let stored: DashboardTab = 'overview';
  try {
    stored = localStorage.getItem(TAB_KEY) === 'inbox' ? 'inbox' : 'overview';
  } catch {
    /* storage unavailable (private mode) */
  }
  current = fromUrl() ?? stored;
  return current;
}

export function setDashboardTab(tab: DashboardTab): void {
  current = tab;
  try {
    localStorage.setItem(TAB_KEY, tab);
  } catch {
    /* storage unavailable (private mode) */
  }
  listeners.forEach((l) => l());
}

/** a link with `?tab=` opened the page: it wins over the remembered view */
export function syncDashboardTabFromUrl(): void {
  const tab = fromUrl();
  if (tab && tab !== current) setDashboardTab(tab);
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useDashboardTab(): DashboardTab {
  return useSyncExternalStore(subscribe, read, () => 'overview');
}

/** test helper */
export function resetDashboardTab(): void {
  current = null;
}
