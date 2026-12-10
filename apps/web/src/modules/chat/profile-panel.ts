import { useSyncExternalStore } from 'react';
import type { ProfileTarget } from '@/shell';

export interface ChatProfileState {
  target: ProfileTarget;
  opener: HTMLElement | null;
}

let state: ChatProfileState | null = null;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

export function showChatProfile(target: ProfileTarget, opener: HTMLElement | null = null): void {
  state = { target, opener };
  emit();
}

export function closeChatProfile(restoreFocus = false): void {
  if (!state) return;
  const { opener } = state;
  state = null;
  emit();
  if (restoreFocus && opener?.isConnected) opener.focus({ preventScroll: true });
}

export function useChatProfile(): ChatProfileState | null {
  return useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => void listeners.delete(cb);
    },
    () => state,
    () => null,
  );
}

export function profileHref(target: ProfileTarget): string {
  return target.kind === 'agent' ? `/agents/${encodeURIComponent(target.id)}` : `/people/${encodeURIComponent(target.id)}`;
}

export function isPlainClick(e: Pick<MouseEvent, 'button' | 'metaKey' | 'ctrlKey' | 'shiftKey' | 'altKey'>): boolean {
  return e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey;
}
