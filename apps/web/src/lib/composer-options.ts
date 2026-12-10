import { useSyncExternalStore } from 'react';

export interface ComposerOptions {
  planFirst: boolean;
  runnerTarget?: string;
  repoId?: string;
}

export function hasComposerOptions(o: ComposerOptions | null | undefined): o is ComposerOptions {
  return Boolean(o && (o.planFirst || o.runnerTarget || o.repoId));
}

const NONE: ComposerOptions = { planFirst: false };
const store = new Map<string, ComposerOptions>();
const planControls = new Map<string, number>();
const listeners = new Set<() => void>();

function emit(): void {
  for (const l of listeners) l();
}

export const composerOptions = {
  get(key: string): ComposerOptions {
    return store.get(key) ?? NONE;
  },
  set(key: string, patch: Partial<ComposerOptions>): void {
    const merged: ComposerOptions = { ...this.get(key), ...patch };
    const next: ComposerOptions = { planFirst: merged.planFirst, ...(merged.runnerTarget ? { runnerTarget: merged.runnerTarget } : {}), ...(merged.repoId ? { repoId: merged.repoId } : {}) };
    if (hasComposerOptions(next)) store.set(key, next);
    else store.delete(key);
    emit();
  },
  clear(key: string): void {
    if (this.get(key).planFirst) this.set(key, { planFirst: false });
  },
  offerPlan(key: string): () => void {
    planControls.set(key, (planControls.get(key) ?? 0) + 1);
    emit();
    return () => {
      const n = (planControls.get(key) ?? 1) - 1;
      if (n > 0) planControls.set(key, n);
      else planControls.delete(key);
      emit();
    };
  },
  planAvailable(key: string): boolean {
    return planControls.has(key);
  },
  togglePlan(key: string): boolean {
    if (!planControls.has(key)) return false;
    this.set(key, { planFirst: !this.get(key).planFirst });
    return true;
  },
  subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
};

export function useComposerOptions(key: string): ComposerOptions {
  return useSyncExternalStore(
    (l) => composerOptions.subscribe(l),
    () => composerOptions.get(key),
    () => NONE,
  );
}
