import { useEffect, useSyncExternalStore } from 'react';
import type { ThemePreference } from '@hive/contracts';

const KEY = 'hive.theme';
/** dispatched on `window` after every applyTheme() (the macOS desktop window follows it natively) */
export const THEME_EVENT = 'hive:theme';
const listeners = new Set<() => void>();
const media = typeof window !== 'undefined' ? window.matchMedia('(prefers-color-scheme: dark)') : null;

export function getTheme(): ThemePreference {
  try {
    const v = localStorage.getItem(KEY);
    return v === 'light' || v === 'dark' ? v : 'system';
  } catch {
    return 'system';
  }
}

export function applyTheme(pref: ThemePreference = getTheme()): void {
  const dark = pref === 'dark' || (pref === 'system' && !!media?.matches);
  document.documentElement.classList.toggle('dark', dark);
  window.dispatchEvent(new Event(THEME_EVENT));
}

export function setTheme(pref: ThemePreference): void {
  try {
    localStorage.setItem(KEY, pref);
  } catch {
    /* ignore */
  }
  applyTheme(pref);
  listeners.forEach((l) => l());
}

media?.addEventListener('change', () => applyTheme());

export function useTheme(): [ThemePreference, (t: ThemePreference) => void] {
  const theme = useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    getTheme,
    () => 'system' as ThemePreference,
  );
  return [theme, setTheme];
}

/** Keep the theme in sync with the server-side user setting when it changes. */
export function useSyncedTheme(serverTheme: ThemePreference | undefined): void {
  useEffect(() => {
    if (serverTheme && serverTheme !== getTheme()) setTheme(serverTheme);
  }, [serverTheme]);
}
