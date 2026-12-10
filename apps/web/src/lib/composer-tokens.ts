import { useCallback, useSyncExternalStore } from 'react';
import type { Id } from '@hive/contracts';

export interface ComposerTarget {
  channelId: Id;
  threadId?: Id | null;
  conversationId?: Id | null;
}

export interface ComposerToken {
  id: string;
  label: string;
  title?: string;
  text: string;
  onSent?: (messageId: Id) => void | Promise<void>;
  onRemove?: () => void;
}

const MAX_TOKENS = 50;
const EMPTY: readonly ComposerToken[] = [];
const store = new Map<string, readonly ComposerToken[]>();
const listeners = new Set<() => void>();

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

export function useComposerTokens(key: string | null): readonly ComposerToken[] {
  const get = useCallback(() => (key ? composerTokens.get(key) : EMPTY), [key]);
  return useSyncExternalStore(composerTokens.subscribe, get, get);
}

export function withTokens(body: string, tokens: readonly Pick<ComposerToken, 'text'>[]): string {
  return [body.trim(), ...tokens.map((t) => t.text.trim())].filter(Boolean).join('\n\n');
}
