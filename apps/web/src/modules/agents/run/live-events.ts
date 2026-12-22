import type { AgentRunEvent } from '@hive/contracts';

export const LIVE_EVENTS_FLUSH_MS = 80;

export interface LiveEvents {
  push: (event: AgentRunEvent) => void;
  flush: () => void;
  markRefetchStart: () => void;
  dropRefetched: () => void;
  dispose: () => void;
  subscribe: (listener: () => void) => () => void;
  snapshot: () => readonly AgentRunEvent[];
}

export function createLiveEvents(): LiveEvents {
  let applied: readonly AgentRunEvent[] = [];
  let buffered: AgentRunEvent[] = [];
  let coveredByRefetch = 0;
  let timer: ReturnType<typeof setTimeout> | null = null;
  const listeners = new Set<() => void>();

  const publish = (next: readonly AgentRunEvent[]) => {
    applied = next;
    for (const listener of listeners) listener();
  };
  const stopTimer = () => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
  };
  const flush = () => {
    stopTimer();
    if (buffered.length === 0) return;
    const next = [...applied];
    for (const event of buffered) {
      const last = next.length > coveredByRefetch ? next.at(-1) : undefined;
      if (event.type === 'text_delta' && last?.type === 'text_delta') next[next.length - 1] = { type: 'text_delta', text: last.text + event.text };
      else next.push(event);
    }
    buffered = [];
    publish(next);
  };

  return {
    push: (event) => {
      buffered.push(event);
      timer ??= setTimeout(flush, LIVE_EVENTS_FLUSH_MS);
    },
    flush,
    markRefetchStart: () => {
      flush();
      coveredByRefetch = applied.length;
    },
    dropRefetched: () => {
      const covered = coveredByRefetch;
      coveredByRefetch = 0;
      if (covered > 0) publish(applied.slice(covered));
    },
    dispose: () => {
      stopTimer();
      buffered = [];
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    snapshot: () => applied,
  };
}
