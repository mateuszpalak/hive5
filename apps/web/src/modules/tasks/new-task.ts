import { useSyncExternalStore } from 'react';

let requested = false;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

export function openNewTask(): void {
  requested = true;
  emit();
}

export function clearNewTaskRequest(): void {
  requested = false;
  emit();
}

export function useNewTaskRequest(): boolean {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => requested,
    () => false,
  );
}
