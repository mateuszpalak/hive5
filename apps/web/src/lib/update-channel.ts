import { useSyncExternalStore } from 'react';
import { lazyRecord } from '@/lib/i18n';
import { libMessages } from './messages';

/**
 * "Update channel" of the desktop app (PLQ-436), a per-device preference: `stable` gets
 * releases, `preview` also gets preview builds (`latest-preview.json` on the server's updater
 * proxy, the newer of the two wins).
 */
export const UPDATE_CHANNELS = ['stable', 'preview'] as const;
export type UpdateChannel = (typeof UPDATE_CHANNELS)[number];

export const UPDATE_CHANNEL_LABEL: Readonly<Record<UpdateChannel, string>> = lazyRecord(UPDATE_CHANNELS, (c) => libMessages.t(`update.${c}`));

const KEY = 'hive.update.channel';
const listeners = new Set<() => void>();

const isChannel = (v: unknown): v is UpdateChannel => typeof v === 'string' && (UPDATE_CHANNELS as readonly string[]).includes(v);

export function getUpdateChannel(): UpdateChannel {
  try {
    const v = localStorage.getItem(KEY);
    return isChannel(v) ? v : 'stable';
  } catch {
    return 'stable';
  }
}

export function setUpdateChannel(channel: UpdateChannel): void {
  try {
    if (channel === 'stable') localStorage.removeItem(KEY);
    else localStorage.setItem(KEY, channel);
  } catch {
    /* ignore */
  }
  listeners.forEach((l) => l());
}

export function useUpdateChannel(): [UpdateChannel, (channel: UpdateChannel) => void] {
  const channel = useSyncExternalStore(
    (cb) => {
      listeners.add(cb);
      return () => listeners.delete(cb);
    },
    getUpdateChannel,
    () => 'stable' as const,
  );
  return [channel, setUpdateChannel];
}

export function parseUpdateChannel(v: string): UpdateChannel {
  return isChannel(v) ? v : 'stable';
}
