import type {} from '@tanstack/react-query';
import type { Router } from '@tanstack/react-router';

export interface NeedsReturn {
  key: string;
  queue: string[];
}

declare module '@tanstack/react-query' {
  interface Register {
    mutationMeta: { answersADecision?: boolean };
  }
}

declare module '@tanstack/history' {
  interface HistoryState {
    needsReturn?: NeedsReturn;
  }
}

export const needsPath = (item: string | null): string => `/dashboard?tab=needs${item ? `&item=${encodeURIComponent(item)}` : ''}`;

export function needsReturnOf(state: unknown): NeedsReturn | null {
  const value = typeof state === 'object' && state !== null && 'needsReturn' in state ? state.needsReturn : null;
  if (typeof value !== 'object' || value === null || !('key' in value) || !('queue' in value)) return null;
  const { key, queue } = value;
  return typeof key === 'string' && Array.isArray(queue) ? { key, queue: queue.filter((k) => typeof k === 'string') } : null;
}

export function queueAfter(keys: readonly string[], key: string): string[] {
  const at = keys.indexOf(key);
  return [...keys.slice(at + 1), ...keys.slice(0, Math.max(0, at))];
}

export function nextInQueue(queue: readonly string[], waiting: readonly string[]): string | null {
  return queue.find((k) => waiting.includes(k)) ?? waiting[0] ?? null;
}

export function openFromNeeds(router: Pick<Router<never>, 'history'>, link: string, from: NeedsReturn): void {
  router.history.push(link, { needsReturn: from });
}
