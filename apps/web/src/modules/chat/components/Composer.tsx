import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { AtSign, SendHorizontal } from 'lucide-react';
import type { Id } from '@hive/contracts';
import { ws } from '@/shell';
import { Avatar, Button, cn, Kbd } from '@/ui';
import { useMentionCandidates } from '../hooks';
import { activeMentionQuery, filterCandidates, insertMention, toMarkup, type MentionCandidate, type PickedMention } from '../mentions';

export interface ComposerProps {
  channelId: Id;
  threadId?: Id | null;
  placeholder?: string;
  disabled?: boolean;
  /** edit mode: start with this text/mentions, Esc cancels */
  initial?: { text: string; mentions: PickedMention[] };
  onCancel?: () => void;
  /** receives the body with mention markup; return false to keep the text (e.g. failed) */
  onSubmit: (body: string) => void | boolean | Promise<void | boolean>;
  autoFocus?: boolean;
  submitLabel?: string;
  compact?: boolean;
}

const DRAFTS = new Map<string, { text: string; mentions: PickedMention[] }>();
const TYPING_EVERY_MS = 2500;

/** Message composer: autosizing textarea, Enter to send, @mention autocomplete, typing signal, drafts per conversation. */
export function Composer({ channelId, threadId = null, placeholder, disabled, initial, onCancel, onSubmit, autoFocus, submitLabel, compact }: ComposerProps) {
  const draftKey = initial ? null : `${channelId}:${threadId ?? ''}`;
  const draft = draftKey ? DRAFTS.get(draftKey) : undefined;
  const [text, setText] = useState(initial?.text ?? draft?.text ?? '');
  const [picked, setPicked] = useState<PickedMention[]>(initial?.mentions ?? draft?.mentions ?? []);
  const [caret, setCaret] = useState(0);
  const [activeIdx, setActiveIdx] = useState(0);
  const [dismissedAt, setDismissedAt] = useState<number | null>(null);
  const [sending, setSending] = useState(false);
  const ref = useRef<HTMLTextAreaElement>(null);
  const lastTyping = useRef(0);
  const candidates = useMentionCandidates();

  const query = activeMentionQuery(text, caret);
  const open = !!query && dismissedAt !== query.start && !disabled;
  const options: MentionCandidate[] = open ? filterCandidates(candidates, query.query) : [];

  useEffect(() => setActiveIdx(0), [query?.query]);

  // keep the draft when switching conversations
  useEffect(() => {
    if (!draftKey) return;
    if (text) DRAFTS.set(draftKey, { text, mentions: picked });
    else DRAFTS.delete(draftKey);
  }, [draftKey, text, picked]);

  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = 'auto';
    el.style.height = `${Math.min(el.scrollHeight, 240)}px`;
  }, [text]);

  useEffect(() => {
    if (!autoFocus || !ref.current) return;
    const el = ref.current;
    el.focus();
    el.setSelectionRange(el.value.length, el.value.length);
  }, [autoFocus, channelId, threadId]);

  const choose = (c: MentionCandidate) => {
    const el = ref.current;
    const res = insertMention(text, el?.selectionStart ?? caret, c);
    if (!res) return;
    setText(res.text);
    setPicked((p) => (p.some((x) => x.id === c.id && x.kind === c.kind) ? p : [...p, { kind: c.kind, id: c.id, name: c.name }]));
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(res.caret, res.caret);
      setCaret(res.caret);
    });
  };

  const submit = async () => {
    const trimmed = text.trim();
    if (!trimmed || sending || disabled) return;
    const body = toMarkup(trimmed, picked);
    setSending(true);
    try {
      const keep = (await onSubmit(body)) === false;
      if (!keep && !initial) {
        setText('');
        setPicked([]);
        if (draftKey) DRAFTS.delete(draftKey);
      }
    } finally {
      setSending(false);
    }
  };

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing) return;
    if (open && options.length) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        setActiveIdx((i) => (i + (e.key === 'ArrowDown' ? 1 : options.length - 1)) % options.length);
        return;
      }
      if (e.key === 'Enter' || e.key === 'Tab') {
        e.preventDefault();
        choose(options[activeIdx] ?? options[0]!);
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        setDismissedAt(query!.start);
        return;
      }
    }
    if (e.key === 'Escape' && onCancel) {
      e.preventDefault();
      onCancel();
      return;
    }
    if (e.key === 'Enter' && !e.shiftKey) {
      e.preventDefault();
      void submit();
    }
  };

  const signalTyping = () => {
    if (initial) return;
    const now = Date.now();
    if (now - lastTyping.current < TYPING_EVERY_MS) return;
    lastTyping.current = now;
    ws.sendTyping(channelId, threadId);
  };

  const startMention = () => {
    const el = ref.current;
    if (!el) return;
    const pos = el.selectionStart ?? text.length;
    const needsSpace = pos > 0 && !/\s/.test(text[pos - 1] ?? '');
    const next = `${text.slice(0, pos)}${needsSpace ? ' ' : ''}@${text.slice(pos)}`;
    const c = pos + (needsSpace ? 2 : 1);
    setText(next);
    setDismissedAt(null);
    requestAnimationFrame(() => {
      el.focus();
      el.setSelectionRange(c, c);
      setCaret(c);
    });
  };

  return (
    <div className="relative">
      {open && options.length > 0 && (
        <div role="listbox" aria-label="Wzmianki" className="absolute bottom-full left-0 z-20 mb-2 w-full max-w-sm animate-pop-in rounded-xl border border-border bg-surface p-1 shadow-pop">
          <div className="px-2.5 pt-1.5 pb-1 text-xs font-medium text-subtle">Wspomnij osobę lub agenta</div>
          {options.map((c, i) => (
            <button
              key={`${c.kind}:${c.id}`}
              type="button"
              role="option"
              aria-selected={i === activeIdx}
              onMouseDown={(e) => e.preventDefault()}
              onMouseEnter={() => setActiveIdx(i)}
              onClick={() => choose(c)}
              className={cn('flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-sm', i === activeIdx && 'bg-surface-2')}
            >
              <Avatar name={c.name} src={c.avatar} size="xs" kind={c.kind} />
              <span className="min-w-0 flex-1 truncate font-medium">{c.name}</span>
              <span className="truncate text-xs text-subtle">{c.kind === 'agent' ? `agent · ${c.hint}` : c.hint}</span>
            </button>
          ))}
        </div>
      )}
      <div
        className={cn(
          'flex items-end gap-1 rounded-xl border border-border bg-surface px-2 py-1.5 shadow-sm transition-colors focus-within:border-accent focus-within:ring-2 focus-within:ring-ring/25',
          disabled && 'opacity-60',
        )}
      >
        <Button variant="ghost" size="icon-sm" aria-label="Wspomnij" title="Wspomnij (@)" onClick={startMention} disabled={disabled} className="mb-0.5 shrink-0">
          <AtSign className="size-4" />
        </Button>
        <textarea
          ref={ref}
          value={text}
          rows={1}
          disabled={disabled}
          placeholder={placeholder ?? 'Napisz wiadomość…'}
          aria-label={placeholder ?? 'Wiadomość'}
          onChange={(e) => {
            setText(e.target.value);
            setCaret(e.target.selectionStart ?? e.target.value.length);
            setDismissedAt((d) => (d !== null && activeMentionQuery(e.target.value, e.target.selectionStart ?? 0)?.start === d ? d : null));
            signalTyping();
          }}
          onSelect={(e) => setCaret((e.target as HTMLTextAreaElement).selectionStart ?? 0)}
          onKeyDown={onKeyDown}
          className={cn('max-h-60 min-h-[36px] flex-1 resize-none bg-transparent px-1 py-1.5 text-[15px] leading-6 text-fg outline-none placeholder:text-subtle', compact && 'min-h-[32px] py-1')}
        />
        {initial ? (
          <div className="mb-0.5 flex shrink-0 gap-1">
            <Button variant="ghost" size="sm" onClick={onCancel}>
              Anuluj
            </Button>
            <Button variant="primary" size="sm" loading={sending} disabled={!text.trim()} onClick={() => void submit()}>
              {submitLabel ?? 'Zapisz'}
            </Button>
          </div>
        ) : (
          <Button
            variant={text.trim() ? 'primary' : 'ghost'}
            size="icon-sm"
            aria-label="Wyślij"
            title="Wyślij (Enter)"
            loading={sending}
            disabled={!text.trim() || disabled}
            onClick={() => void submit()}
            className="mb-0.5 shrink-0"
          >
            <SendHorizontal className="size-4" />
          </Button>
        )}
      </div>
      {!compact && (
        <p className="mt-1 hidden px-1 text-[11px] text-subtle md:block">
          <Kbd>Enter</Kbd> wyślij · <Kbd>Shift</Kbd>+<Kbd>Enter</Kbd> nowa linia · <Kbd>@</Kbd> wzmianka · markdown
        </p>
      )}
    </div>
  );
}
