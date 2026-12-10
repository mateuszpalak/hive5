import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Id } from '@hive/contracts';
import { ws } from '@/shell';
import type { PickedMention } from '../../mentions';

export type ComposerDraft = { text: string; mentions: PickedMention[] };

export const DRAFTS = new Map<string, ComposerDraft>();
const TYPING_EVERY_MS = 2500;

export function composerDraftKey(channelId: Id, threadId: Id | null, conversationId: Id | null, initial: ComposerDraft | undefined): string | null {
  return initial ? null : `${channelId}:${threadId ?? ''}${conversationId && !threadId ? `:${conversationId}` : ''}`;
}

export function useComposerText(draftKey: string | null, initial: ComposerDraft | undefined) {
  const draft = draftKey ? DRAFTS.get(draftKey) : undefined;
  const [text, setText] = useState(initial?.text ?? draft?.text ?? '');
  const [picked, setPicked] = useState<PickedMention[]>(initial?.mentions ?? draft?.mentions ?? []);
  const [caret, setCaret] = useState(0);
  const ref = useRef<HTMLTextAreaElement>(null);

  useEffect(() => {
    if (!draftKey) return;
    if (text) DRAFTS.set(draftKey, { text, mentions: picked });
    else DRAFTS.delete(draftKey);
  }, [draftKey, text, picked]);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = 'auto';
    const max = parseFloat(getComputedStyle(el).maxHeight) || 240;
    el.style.height = `${Math.min(el.scrollHeight, max)}px`;
    el.style.overflowY = el.scrollHeight > max ? 'auto' : 'hidden';
  }, [text]);

  return { text, setText, picked, setPicked, caret, setCaret, ref };
}

export function useComposerAutoFocus(ref: { current: HTMLTextAreaElement | null }, autoFocus: boolean | undefined, channelId: Id, threadId: Id | null, conversationId: Id | null) {
  useEffect(() => {
    if (!autoFocus || !ref.current) return;
    const el = ref.current;
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
  }, [autoFocus, channelId, threadId, conversationId, ref]);
}

export function useTypingSignal(channelId: Id, threadId: Id | null, editing: boolean) {
  const lastTyping = useRef(0);
  return () => {
    if (editing) return;
    const now = Date.now();
    if (now - lastTyping.current < TYPING_EVERY_MS) return;
    lastTyping.current = now;
    ws.sendTyping(channelId, threadId);
  };
}
