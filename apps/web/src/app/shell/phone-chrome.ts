import { useLayoutEffect, useSyncExternalStore } from 'react';

let owners = 0;
const listeners = new Set<() => void>();

function emit() {
  listeners.forEach((l) => l());
}

function subscribe(listener: () => void) {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useOwnPhoneHeader(enabled = true): void {
  useLayoutEffect(() => {
    if (!enabled) return;
    owners += 1;
    emit();
    return () => {
      owners -= 1;
      emit();
    };
  }, [enabled]);
}

export function usePhoneChromeHidden(): boolean {
  return useSyncExternalStore(
    subscribe,
    () => owners > 0,
    () => false,
  );
}
