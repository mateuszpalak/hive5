import { useSyncExternalStore } from 'react';

/** Read by public/splash/splash.js at startup ('off' mutes the bees); a per-device preference. */
const KEY = 'hive.splash.sound';
const listeners = new Set<() => void>();

export function getSplashSound(): boolean {
  try {
    return localStorage.getItem(KEY) !== 'off';
  } catch {
    return true;
  }
}

export function setSplashSound(on: boolean): void {
  try {
    if (on) localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, 'off');
  } catch {
    /* ignore */
  }
  listeners.forEach((l) => l());
}

export function useSplashSound(): [boolean, (on: boolean) => void] {
  const on = useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    getSplashSound,
    () => true,
  );
  return [on, setSplashSound];
}
