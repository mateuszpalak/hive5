import { useCallback, useSyncExternalStore } from 'react';
import type { Id } from '@hive/contracts';

/**
 * PLQ-431: tokens another module puts into a chat composer (e.g. line comments on an agent's
 * diff, "Send to the agent"). The composer of that conversation shows them as removable chips above
 * its text and, on send, appends each token's `text` to the message body — the person can add
 * words, remove a chip or send it as it is. `onSent` gets the id of the posted message.
 * Tokens live in memory for the session (the module that made them keeps its own durable copy).
 */

export interface ComposerTarget {
  channelId: Id;
  threadId?: Id | null;
  /** PLQ-407: tab of a DM */
  conversationId?: Id | null;
}

export interface ComposerToken {
  /** unique per target; adding a token with the same id replaces it */
  id: string;
  /** the chip: short, e.g. `pay.ts:10–12` */
  label: string;
  /** tooltip / accessible description, e.g. the comment */
  title?: string;
  /** markdown appended to the message */
  text: string;
  onSent?: (messageId: Id) => void | Promise<void>;
  /** the person removed the chip */
  onRemove?: () => void;
}

const MAX_TOKENS = 50;
const EMPTY: readonly ComposerToken[] = [];
const store = new Map<string, readonly ComposerToken[]>();
const listeners = new Set<() => void>();

/** same key as the composer's drafts: a thread, else a DM tab, else the channel */
export function composerTargetKey(t: ComposerTarget): string {
  const threadId = t.threadId ?? null;
  return `${t.channelId}:${threadId ?? ''}${t.conversationId && !threadId ? `:${t.conversationId}` : ''}`;
}

function emit(): void {
  for (const l of listeners) l();
}

export const composerTokens = {
  add(target: ComposerTarget, tokens: readonly ComposerToken[]): void {
    if (!tokens.length) return;
    const key = composerTargetKey(target);
    const ids = new Set(tokens.map((t) => t.id));
    const next = [...(store.get(key) ?? EMPTY).filter((t) => !ids.has(t.id)), ...tokens].slice(-MAX_TOKENS);
    store.set(key, next);
    emit();
  },
  remove(target: ComposerTarget | string, id: string): void {
    const key = typeof target === 'string' ? target : composerTargetKey(target);
    const current = store.get(key);
    if (!current?.some((t) => t.id === id)) return;
    const next = current.filter((t) => t.id !== id);
    if (next.length) store.set(key, next);
    else store.delete(key);
    emit();
  },
  clear(target: ComposerTarget | string): void {
    const key = typeof target === 'string' ? target : composerTargetKey(target);
    if (store.delete(key)) emit();
  },
  get(target: ComposerTarget | string): readonly ComposerToken[] {
    return store.get(typeof target === 'string' ? target : composerTargetKey(target)) ?? EMPTY;
  },
  subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => listeners.delete(listener);
  },
};

/** The tokens waiting in one composer (`key` from `composerTargetKey`; null = none). */
export function useComposerTokens(key: string | null): readonly ComposerToken[] {
  const get = useCallback(() => (key ? composerTokens.get(key) : EMPTY), [key]);
  return useSyncExternalStore(composerTokens.subscribe, get, get);
}

/** The message body with the tokens' text after the person's words. */
export function withTokens(body: string, tokens: readonly Pick<ComposerToken, 'text'>[]): string {
  return [body.trim(), ...tokens.map((t) => t.text.trim())].filter(Boolean).join('\n\n');
}
