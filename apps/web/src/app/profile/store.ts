import { useSyncExternalStore } from 'react';
import type { Id } from '@hive/contracts';

export interface ProfileTarget {
  kind: 'user' | 'agent';
  id: Id;
}

export interface ProfileCardState {
  target: ProfileTarget;
  anchor: HTMLElement;
}

let state: ProfileCardState | null = null;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

export function openProfileCard(target: ProfileTarget, anchor: HTMLElement): void {
  state = state?.anchor === anchor && state.target.id === target.id ? null : { target, anchor };
  emit();
}

export function closeProfileCard(): void {
  if (!state) return;
  state = null;
  emit();
}

export function useProfileCard(): ProfileCardState | null {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => void listeners.delete(cb);
    },
    () => state,
    () => null,
  );
}
