import { useSyncExternalStore } from 'react';
import type { Id } from '@hive/contracts';

/** Tiny external store (no extra dependency). */
function createStore<T>(initial: T) {
  let value = initial;
  const listeners = new Set<() => void>();
  return {
    get: () => value,
    set(next: T) {
      if (Object.is(next, value)) return;
      value = next;
      listeners.forEach((l) => l());
    },
    subscribe(l: () => void) {
      listeners.add(l);
      return () => listeners.delete(l);
    },
  };
}

/** Channel currently on screen (unread counters are not bumped for it while the window is focused). */
export const activeChannel = createStore<Id | null>(null);

/** PLQ-407: tab of the channel on screen (null = the main tab) — read marks go to that tab only. */
export const activeConversation = createStore<Id | null>(null);

/** What a streaming agent is doing (tool name) per placeholder message id. */
export const agentActivity = createStore<ReadonlyMap<Id, string>>(new Map());

export function setAgentActivity(messageId: Id, activity: string | null): void {
  const next = new Map(agentActivity.get());
  if (activity) next.set(messageId, activity);
  else next.delete(messageId);
  agentActivity.set(next);
}

export function useAgentActivity(messageId: Id): string | null {
  return useSyncExternalStore(
    agentActivity.subscribe,
    () => agentActivity.get().get(messageId) ?? null,
    () => null,
  );
}

/**
 * idea F4: agents waiting a moment for the rest of a person's burst of messages, per conversation
 * (channel main view / DM tab / thread). The entry clears on the server's `until: null`, or on its
 * own shortly after `until` in case that event was missed.
 */
export interface AgentBatching {
  agentId: Id;
  userId: Id;
  until: number;
}

export const agentBatching = createStore<ReadonlyMap<string, readonly AgentBatching[]>>(new Map());

export function batchingKey(channelId: Id, threadId: Id | null, conversationId: Id | null): string {
  return threadId ? `${channelId}|t:${threadId}` : `${channelId}|c:${conversationId ?? 'main'}`;
}

const batchingTimers = new Map<string, ReturnType<typeof setTimeout>>();
const BATCHING_GRACE_MS = 3000;

export function setAgentBatching(e: { channelId: Id; threadId: Id | null; conversationId: Id | null; agentId: Id; userId: Id; until: string | null }): void {
  const key = batchingKey(e.channelId, e.threadId, e.conversationId);
  const entryKey = `${key}|${e.agentId}|${e.userId}`;
  const next = new Map(agentBatching.get());
  const rest = (next.get(key) ?? []).filter((b) => !(b.agentId === e.agentId && b.userId === e.userId));
  clearTimeout(batchingTimers.get(entryKey));
  batchingTimers.delete(entryKey);
  if (e.until) {
    const until = Date.parse(e.until);
    rest.push({ agentId: e.agentId, userId: e.userId, until });
    batchingTimers.set(
      entryKey,
      setTimeout(() => setAgentBatching({ ...e, until: null }), Math.max(0, until - Date.now()) + BATCHING_GRACE_MS),
    );
  }
  if (rest.length) next.set(key, rest);
  else next.delete(key);
  agentBatching.set(next);
}

const NO_BATCHING: readonly AgentBatching[] = [];

export function useAgentBatching(channelId: Id, threadId: Id | null, conversationId: Id | null): readonly AgentBatching[] {
  const key = batchingKey(channelId, threadId, conversationId);
  return useSyncExternalStore(
    agentBatching.subscribe,
    () => agentBatching.get().get(key) ?? NO_BATCHING,
    () => NO_BATCHING,
  );
}

const LAST_KEY = 'hive.chat.lastChannel';

export function rememberChannel(orgId: Id, channelId: Id): void {
  try {
    localStorage.setItem(`${LAST_KEY}.${orgId}`, channelId);
  } catch {
    /* storage unavailable */
  }
}

export function lastChannel(orgId: Id): Id | null {
  try {
    return localStorage.getItem(`${LAST_KEY}.${orgId}`);
  } catch {
    return null;
  }
}

const TAB_KEY = 'hive.chat.lastTab';

/** PLQ-407: the tab I had open in a DM (reopened when I come back to it). */
export function rememberTab(channelId: Id, conversationId: Id | null): void {
  try {
    if (conversationId) localStorage.setItem(`${TAB_KEY}.${channelId}`, conversationId);
    else localStorage.removeItem(`${TAB_KEY}.${channelId}`);
  } catch {
    /* storage unavailable */
  }
}

export function lastTab(channelId: Id): Id | null {
  try {
    return localStorage.getItem(`${TAB_KEY}.${channelId}`);
  } catch {
    return null;
  }
}

export type GlobalDialog = 'create-channel' | 'browse-channels' | 'new-dm' | null;

/** Dialogs opened from the sidebar / empty states (rendered once by ChatDialogs). */
export const globalDialog = createStore<GlobalDialog>(null);

export function useGlobalDialog(): GlobalDialog {
  return useSyncExternalStore(globalDialog.subscribe, globalDialog.get, () => null);
}

export const openChatDialog = (d: GlobalDialog) => globalDialog.set(d);
