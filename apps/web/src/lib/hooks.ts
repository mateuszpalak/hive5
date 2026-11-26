import { useEffect, useRef, useSyncExternalStore, useCallback } from 'react';
import type { HiveEventMap, HiveEventType, Id, PresenceStatus } from '@hive/contracts';
import { ws, type TypingEntry, type WsStatus } from './ws';

/**
 * Run `handler` for every WS event of `type`. The latest handler is always used (no need to
 * memoize it).
 *
 *   useWsEvent('chat.message.created', ({ message }) => queryClient.invalidateQueries(...))
 */
export function useWsEvent<K extends HiveEventType>(type: K, handler: (payload: HiveEventMap[K], ts: string) => void, enabled = true): void {
  const ref = useRef(handler);
  ref.current = handler;
  useEffect(() => {
    if (!enabled) return;
    return ws.on(type, (payload, ts) => ref.current(payload, ts));
  }, [type, enabled]);
}

/** Subscribe to a server topic (e.g. `workflow.run:<id>`) while mounted. */
export function useWsTopic(topic: string | null | undefined): void {
  useEffect(() => {
    if (!topic) return;
    return ws.subscribe(topic);
  }, [topic]);
}

export function useWsStatus(): WsStatus {
  return useSyncExternalStore(
    (cb) => ws.onStatus(cb),
    () => ws.status,
    () => 'idle',
  );
}

export function usePresence(userId: Id | null | undefined): PresenceStatus {
  return useSyncExternalStore(
    (cb) => ws.onPresence(cb),
    () => (userId ? ws.presence(userId) : 'offline'),
    () => 'offline',
  );
}

export function useOnlineUsers(): ReadonlyMap<Id, PresenceStatus> {
  return useSyncExternalStore(
    (cb) => ws.onPresence(cb),
    () => ws.presenceSnapshot(),
    () => ws.presenceSnapshot(),
  );
}

/** Users currently typing in a channel/thread (excluding me). */
export function useTyping(channelId: Id | null | undefined, threadId: Id | null = null): TypingEntry[] {
  const cache = useRef<{ key: string; value: TypingEntry[] }>({ key: '', value: [] });
  const getSnapshot = useCallback(() => {
    if (!channelId) return cache.current.value;
    const value = ws.typing(channelId, threadId);
    const key = value.map((v) => v.userId).join(',');
    if (key !== cache.current.key) cache.current = { key, value };
    return cache.current.value;
  }, [channelId, threadId]);
  return useSyncExternalStore((cb) => ws.onTyping(cb), getSnapshot, getSnapshot);
}
