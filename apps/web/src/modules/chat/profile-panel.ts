import { useSyncExternalStore } from 'react';
import type { ProfileTarget } from '@/shell';

/**
 * PLQ-463: the profile the chat's right sidebar shows on top of the conversation's own content.
 * A name, avatar or @mention in chat selects it (`ChatProfileLink`); "Back", Esc inside the panel, a
 * channel change or closing the sidebar clears it.
 */
export interface ChatProfileState {
  target: ProfileTarget;
  /** what opened it: focus goes back there on "Back" / Esc */
  opener: HTMLElement | null;
}

let state: ChatProfileState | null = null;
const listeners = new Set<() => void>();
const emit = () => listeners.forEach((l) => l());

export function showChatProfile(target: ProfileTarget, opener: HTMLElement | null = null): void {
  state = { target, opener };
  emit();
}

/** back to the conversation's own right-sidebar content; `restoreFocus` returns focus to the name that opened it */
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

/** the full profile page of a person or an agent (Cmd/Ctrl-click, middle click, "Open the full profile") */
export function profileHref(target: ProfileTarget): string {
  return target.kind === 'agent' ? `/agents/${encodeURIComponent(target.id)}` : `/people/${encodeURIComponent(target.id)}`;
}

/** a plain left click without modifiers — the one that opens the profile in the sidebar; anything else keeps the link's native behaviour */
export function isPlainClick(e: Pick<MouseEvent, 'button' | 'metaKey' | 'ctrlKey' | 'shiftKey' | 'altKey'>): boolean {
  return e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey;
}
