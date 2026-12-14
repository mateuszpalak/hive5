import { useEffect, useSyncExternalStore } from 'react';

interface Tail {
  owner: symbol;
  label: string;
}

let current: Tail | null = null;
const listeners = new Set<() => void>();

function publish(next: Tail | null): void {
  current = next;
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function useBreadcrumbTail(label: string | null | undefined): void {
  useEffect(() => {
    if (!label) return;
    const owner = Symbol('breadcrumb');
    publish({ owner, label });
    return () => {
      if (current?.owner === owner) publish(null);
    };
  }, [label]);
}

export function useBreadcrumbTailLabel(): string | null {
  return useSyncExternalStore(
    subscribe,
    () => current?.label ?? null,
    () => null,
  );
}
