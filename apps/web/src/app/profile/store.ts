import { useSyncExternalStore } from 'react';
import type { Id } from '@hive/contracts';

/** whose profile card to show: a person or an agent of the current org */
export interface ProfileTarget {
  kind: 'user' | 'agent';
  id: Id;
}

export interface ProfileCardState {
  target: ProfileTarget;
  /** the element that opened the card: the card is placed next to it and focus returns to it */
  anchor: HTMLElement;
}

let state: ProfileCardState | null = null;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

/** Open the profile card next to `anchor` (opening it again from the same element closes it). */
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
