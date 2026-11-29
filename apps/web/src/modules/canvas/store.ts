import { useSyncExternalStore } from 'react';
import type { Id } from '@hive/contracts';

/**
 * Which channel has its canvas panel open (one at a time, remembered per browser). The header
 * button and the dock read the same store, so the chat view only mounts the two components.
 */
const KEY = 'hive.canvas.open';
const listeners = new Set<() => void>();

function read(): Id | null {
  try {
    return localStorage.getItem(KEY);
  } catch {
    return null;
  }
}

let openChannel: Id | null = typeof window === 'undefined' ? null : read();

export const canvasPanel = {
  get: () => openChannel,
  isOpen: (channelId: Id) => openChannel === channelId,
  set(channelId: Id | null) {
    openChannel = channelId;
    try {
      if (channelId) localStorage.setItem(KEY, channelId);
      else localStorage.removeItem(KEY);
    } catch {
      /* private mode */
    }
    for (const l of listeners) l();
  },
  toggle(channelId: Id) {
    canvasPanel.set(openChannel === channelId ? null : channelId);
  },
  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
};

export function useCanvasPanelOpen(channelId: Id): boolean {
  return useSyncExternalStore(
    canvasPanel.subscribe,
    () => openChannel === channelId,
    () => false,
  );
}
