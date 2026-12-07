import { useSyncExternalStore } from 'react';

/**
 * D82: options of the next message in one composer, set by controls other modules put in the
 * composer bar (slot `chat.composer.tools`) and sent with that message only. Keyed like the
 * composer's drafts and tokens (`composerTargetKey`).
 *
 * - `planFirst`: the agents this message starts plan first ("Plan", ⇧Tab); off again after sending.
 * - `runnerTarget`, `repoId` (D83): where they work, from the context row above the field; they stay
 *   for the next messages (the row keeps them per conversation).
 *
 * `planAvailable` says a "Plan" control is on screen for the key (the provider can plan, the person
 * may write), so ⇧Tab in the field toggles it instead of moving the focus.
 */
export interface ComposerOptions {
  planFirst: boolean;
  /** `device:<id>` of one of my devices; absent = my preferred device (D65) */
  runnerTarget?: string;
  repoId?: string;
}

/** anything to send with the message */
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
  /** after the message went out: the next one starts without "Plan" (the place stays, D83) */
  clear(key: string): void {
    if (this.get(key).planFirst) this.set(key, { planFirst: false });
  },
  /** a "Plan" control mounted for `key`; returns its unmount */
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
  /** ⇧Tab: true when there was a "Plan" control to toggle */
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

/** The options of the next message in one composer (`key` from `composerTargetKey`). */
export function useComposerOptions(key: string): ComposerOptions {
  return useSyncExternalStore(
    (l) => composerOptions.subscribe(l),
    () => composerOptions.get(key),
    () => NONE,
  );
}
