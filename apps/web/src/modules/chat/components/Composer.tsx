import { Fragment, useEffect, useImperativeHandle, useLayoutEffect, useRef, useState, type ClipboardEvent, type DragEvent, type KeyboardEvent, type Ref } from 'react';
import { AtSign, MessageSquareCode, Paperclip, SendHorizontal, Square, X } from 'lucide-react';
import type { Attachment, Id } from '@hive/contracts';
import { composerTokens, useComposerTokens, withTokens, ws, type ComposerToken } from '@/shell';
import { Avatar, Button, cn, Kbd, StatusMark } from '@/ui';
import { useMentionCandidates } from '../hooks';
import { filesFromDataTransfer, hasFiles } from '../attachments/files';
import { PendingAttachments } from '../attachments/PendingAttachments';
import { usePendingUploads } from '../attachments/usePendingUploads';
import { activeMentionQuery, filterCandidates, insertMention, MENTION_GROUP_LABEL, toMarkup, type MentionCandidate, type PickedMention } from '../mentions';
import { activeSlashQuery, filterCommands, parseSlash, type SlashCommand } from '../slash';
import { SlashMenu } from './SlashMenu';
import { chatComponentMessages } from './messages';

const { t: tr, rich } = chatComponentMessages;

export interface ComposerProps {
  channelId: Id;
  threadId?: Id | null;
  /** PLQ-407: tab of a DM — drafts are kept per tab */
  conversationId?: Id | null;
  placeholder?: string;
  disabled?: boolean;
  /** edit mode: start with this text/mentions, Esc cancels */
  initial?: { text: string; mentions: PickedMention[] };
  onCancel?: () => void;
  /**
   * receives the body with mention markup (and the tokens' text) and the uploaded files; return
   * false to keep the text (e.g. failed), `{ messageId }` to tell the tokens which message took them
   */
  onSubmit: (body: string, attachments: Attachment[]) => SubmitResult | Promise<SubmitResult>;
  autoFocus?: boolean;
  submitLabel?: string;
  compact?: boolean;
  /** imperative access (drop zone of the conversation adds files) */
  ref?: Ref<ComposerHandle>;
  /** "/" menu: actions and skills of the agents here (none = no menu) */
  commands?: SlashCommand[];
  /** an agent is working on a turn I may stop: with an empty composer Send becomes "Stop · Esc" */
  stop?: { title: string; onStop: () => void } | null;
}

export interface ComposerHandle {
  addFiles(files: File[]): void;
  focus(): void;
}

type SubmitResult = void | boolean | { messageId: Id };

const DRAFTS = new Map<string, { text: string; mentions: PickedMention[] }>();
const TYPING_EVERY_MS = 2500;

/** Message composer: autosizing textarea, Enter to send, @mention autocomplete, typing signal, drafts per conversation, file attachments (button, paste, drag & drop). */
export function Composer({
  channelId,
  threadId = null,
  conversationId = null,
  placeholder,
  disabled,
  initial,
  onCancel,
  onSubmit,
  autoFocus,
  submitLabel,
  compact,
  ref: handleRef,
  commands,
  stop,
}: ComposerProps) {
  const draftKey = initial ? null : `${channelId}:${threadId ?? ''}${conversationId && !threadId ? `:${conversationId}` : ''}`;
  const draft = draftKey ? DRAFTS.get(draftKey) : undefined;
  // PLQ-431: chips another module put here (line comments for the agent …)
  const tokens = useComposerTokens(draftKey);
  const [text, setText] = useState(initial?.text ?? draft?.text ?? '');
  const [picked, setPicked] = useState<PickedMention[]>(initial?.mentions ?? draft?.mentions ?? []);
  const [caret, setCaret] = useState(0);
  const [activeIdx, setActiveIdx] = useState(0);
  const [dismissedAt, setDismissedAt] = useState<number | null>(null);
  const [sending, setSending] = useState(false);
  const ref = useRef<HTMLTextAreaElement>(null);
  const lastTyping = useRef(0);
  const candidates = useMentionCandidates();
  const withFiles = !initial;
  const uploads = usePendingUploads(channelId, draftKey);
  const fileInput = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);

  // eslint-disable-next-line react-hooks/exhaustive-deps -- uploads.add is the stable part of the uploads object
  useImperativeHandle(handleRef, () => ({ addFiles: (files) => withFiles && !disabled && uploads.add(files), focus: () => ref.current?.focus() }), [withFiles, disabled, uploads.add]);

  const slashQuery = commands?.length && !initial ? activeSlashQuery(text, caret) : null;
  const slashOpen = slashQuery !== null && dismissedAt !== -1 && !disabled;
  const slashOptions: SlashCommand[] = slashOpen ? filterCommands(commands!, slashQuery) : [];
  const query = slashQuery !== null ? null : activeMentionQuery(text, caret);
  const open = !!query && dismissedAt !== query.start && !disabled;
  const options: MentionCandidate[] = open ? filterCandidates(candidates, query.query) : [];

  useEffect(() => setActiveIdx(0), [query?.query, slashQuery]);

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
  }, [autoFocus, channelId, threadId, conversationId]);

  const choose = (c: MentionCandidate) => {
    const el = ref.current;
    const res = insertMention(text, el?.selectionStart ?? caret, c);
    if (!res) return;
    setText(res.text);
    // remote A2A agents stay plain `@slug` text (no markup)
    const kind = c.kind;
    if (kind !== 'remote') setPicked((p) => (p.some((x) => x.id === c.id && x.kind === kind) ? p : [...p, { kind, id: c.id, name: c.name }]));
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(res.caret, res.caret);
      setCaret(res.caret);
    });
  };

  const placeCaret = (el: HTMLTextAreaElement | null, at: number) => {
    setCaret(at);
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(at, at);
    });
  };

  const chooseCommand = (c: SlashCommand) => {
    const el = ref.current;
    // the first word (`/za…`) is replaced, the text after it stays
    const rest = text.replace(/^\/\S*\s?/, '');
    if (c.insert) {
      const next = `${c.insert.text}${rest}`;
      setText(next);
      const m = c.insert.mention;
      if (m) setPicked((p) => (p.some((x) => x.id === m.id && x.kind === m.kind) ? p : [...p, m]));
      placeCaret(el, c.insert.text.length);
      return;
    }
    if (c.instant) {
      setText(rest);
      void runCommand(c, rest);
      placeCaret(el, 0);
      return;
    }
    const head = `/${c.name} `;
    setText(`${head}${rest}`);
    placeCaret(el, head.length + rest.length);
  };

  const runCommand = async (c: SlashCommand, rest: string) => {
    const body = toMarkup(rest, picked);
    const keep = (await c.run?.({ text: rest, body, mentions: picked.filter((m) => body.includes(`(${m.kind}:${m.id})`)) })) === false;
    if (!keep) {
      setText('');
      setPicked([]);
      if (draftKey) DRAFTS.delete(draftKey);
    }
  };

  const files = withFiles ? uploads.ready : [];
  const canSend = (!!text.trim() || files.length > 0 || tokens.length > 0) && !(withFiles && uploads.uploading) && !disabled;
  // typing a new message while the agent works still sends normally
  const stopping = !!stop && !initial && !disabled && !text.trim() && files.length === 0 && tokens.length === 0 && !(withFiles && uploads.uploading);

  const submit = async () => {
    const trimmed = text.trim();
    if (!canSend || sending) return;
    const slash = commands?.length && !initial && files.length === 0 && tokens.length === 0 ? parseSlash(trimmed, commands) : null;
    if (slash) {
      setSending(true);
      try {
        await runCommand(slash.command, slash.rest);
      } finally {
        setSending(false);
      }
      return;
    }
    const sent = [...tokens];
    const body = withTokens(toMarkup(trimmed, picked), sent);
    setSending(true);
    try {
      const result = await onSubmit(body, files);
      const keep = result === false;
      if (!keep && !initial) {
        setText('');
        setPicked([]);
        if (draftKey) {
          DRAFTS.delete(draftKey);
          for (const t of sent) composerTokens.remove(draftKey, t.id);
        }
        uploads.clear();
        if (result && typeof result === 'object') for (const t of sent) void t.onSent?.(result.messageId);
      }
    } finally {
      setSending(false);
    }
  };

  const onKeyDown = (e: KeyboardEvent<HTMLTextAreaElement>) => {
    if (e.nativeEvent.isComposing) return;
    if (slashOpen && slashOptions.length) {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        e.preventDefault();
        setActiveIdx((i) => (i + (e.key === 'ArrowDown' ? 1 : slashOptions.length - 1)) % slashOptions.length);
        return;
      }
      if (e.key === 'Enter' || e.key === 'Tab') {
        e.preventDefault();
        chooseCommand(slashOptions[activeIdx] ?? slashOptions[0]!);
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        setDismissedAt(-1);
        return;
      }
    }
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
    // U1: Esc in an empty composer stops the agent working on my turn
    if (e.key === 'Escape' && stopping) {
      e.preventDefault();
      stop!.onStop();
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

  const onPaste = (e: ClipboardEvent<HTMLTextAreaElement>) => {
    if (!withFiles || disabled) return;
    const pasted = filesFromDataTransfer(e.clipboardData);
    // copied text that also carries an image (rich text from Office …) pastes as text
    if (!pasted.length || e.clipboardData.getData('text/plain').trim()) return;
    e.preventDefault();
    uploads.add(pasted);
  };
  const onDragOver = (e: DragEvent) => {
    if (!withFiles || disabled || !hasFiles(e.dataTransfer)) return;
    e.preventDefault();
    e.stopPropagation();
    e.dataTransfer.dropEffect = 'copy';
    setDragging(true);
  };
  const onDrop = (e: DragEvent) => {
    if (!withFiles || disabled || !hasFiles(e.dataTransfer)) return;
    e.preventDefault();
    e.stopPropagation();
    setDragging(false);
    uploads.add(filesFromDataTransfer(e.dataTransfer));
    ref.current?.focus();
  };

  return (
    <div className="relative" onDragOver={onDragOver} onDragEnter={onDragOver} onDragLeave={(e) => !e.currentTarget.contains(e.relatedTarget as Node | null) && setDragging(false)} onDrop={onDrop}>
      {slashOpen && slashOptions.length > 0 && <SlashMenu options={slashOptions} activeIdx={activeIdx} onHover={setActiveIdx} onChoose={chooseCommand} />}
      {open && options.length > 0 && (
        <div
          role="listbox"
          aria-label={tr('composer.mentionList')}
          className="absolute bottom-full left-0 z-20 mb-2 w-full max-w-sm animate-pop-in rounded-xl border border-border bg-surface p-1 shadow-pop"
        >
          {options.map((c, i) => (
            <Fragment key={`${c.kind}:${c.id}`}>
              {c.kind !== options[i - 1]?.kind && (
                <div role="presentation" className={cn('px-2.5 pb-1 text-xs font-medium text-subtle', i === 0 ? 'pt-1.5' : 'mt-1 border-t border-border pt-2')}>
                  {MENTION_GROUP_LABEL[c.kind]}
                </div>
              )}
              <button
                type="button"
                role="option"
                aria-selected={i === activeIdx}
                onMouseDown={(e) => e.preventDefault()}
                onMouseEnter={() => setActiveIdx(i)}
                onClick={() => choose(c)}
                className={cn('flex w-full items-center gap-2 rounded-lg px-2.5 py-1.5 text-left text-sm', i === activeIdx && 'bg-surface-2')}
              >
                <Avatar name={c.name} src={c.avatar} slug={c.kind === 'agent' ? c.hint : null} size="xs" kind={c.kind === 'user' ? 'user' : 'agent'} />
                <span className="flex min-w-0 flex-1 items-center gap-1.5">
                  <span className="min-w-0 truncate font-medium">{c.name}</span>
                  <StatusMark status={c.status} />
                </span>
                <span className="truncate text-xs text-subtle">{c.kind === 'user' ? c.hint : `@${c.hint}`}</span>
              </button>
            </Fragment>
          ))}
        </div>
      )}
      <div
        className={cn(
          'min-h-control-lg rounded-xl border border-border bg-surface px-2 py-[7px] shadow-sm transition-colors focus-within:border-accent focus-within:ring-2 focus-within:ring-ring/25',
          disabled && 'opacity-60',
          dragging && 'border-accent bg-accent-soft/40 ring-2 ring-ring/25',
        )}
      >
        {withFiles && <PendingAttachments items={uploads.items} onRemove={uploads.remove} />}
        {draftKey && tokens.length > 0 && (
          <TokenChips
            tokens={tokens}
            onRemove={(t) => {
              composerTokens.remove(draftKey, t.id);
              t.onRemove?.();
              ref.current?.focus();
            }}
          />
        )}
        <div className="flex items-end gap-1">
          {withFiles && (
            <>
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label={tr('composer.addFiles')}
                title={tr('composer.addFilesTitle')}
                onClick={() => fileInput.current?.click()}
                disabled={disabled}
                className="shrink-0"
              >
                <Paperclip className="size-4" />
              </Button>
              <input
                ref={fileInput}
                type="file"
                multiple
                hidden
                tabIndex={-1}
                aria-hidden
                data-testid="composer-file-input"
                onChange={(e) => {
                  uploads.add(Array.from(e.target.files ?? []));
                  e.target.value = '';
                }}
              />
            </>
          )}
          <Button variant="ghost" size="icon-sm" aria-label={tr('composer.mention')} title={tr('composer.mentionTitle')} onClick={startMention} disabled={disabled} className="shrink-0">
            <AtSign className="size-4" />
          </Button>
          <textarea
            ref={ref}
            value={text}
            rows={1}
            disabled={disabled}
            placeholder={placeholder ?? tr('composer.placeholder')}
            aria-label={placeholder ?? tr('composer.field')}
            {...(slashOpen && slashOptions.length ? { 'aria-controls': 'composer-slash-menu', 'aria-activedescendant': `composer-slash-${activeIdx}` } : {})}
            onChange={(e) => {
              setText(e.target.value);
              setCaret(e.target.selectionStart ?? e.target.value.length);
              setDismissedAt((d) => (d === -1 ? (e.target.value.startsWith('/') ? d : null) : d !== null && activeMentionQuery(e.target.value, e.target.selectionStart ?? 0)?.start === d ? d : null));
              signalTyping();
            }}
            onSelect={(e) => setCaret((e.target as HTMLTextAreaElement).selectionStart ?? 0)}
            onKeyDown={onKeyDown}
            onPaste={onPaste}
            className="max-h-60 min-h-control-sm flex-1 resize-none bg-transparent px-1 py-1 text-[15px] leading-6 text-fg outline-none placeholder:text-subtle pointer-coarse:min-h-control-md pointer-coarse:py-2"
          />
          {initial ? (
            <div className="flex shrink-0 gap-1">
              <Button variant="ghost" size="sm" onClick={onCancel}>
                {tr('cancel')}
              </Button>
              <Button variant="primary" size="sm" loading={sending} disabled={!text.trim()} onClick={() => void submit()}>
                {submitLabel ?? tr('save')}
              </Button>
            </div>
          ) : stopping ? (
            <Button
              variant="outline"
              size="sm"
              aria-label={tr('composer.stop')}
              title={stop!.title}
              onClick={stop!.onStop}
              data-testid="composer-stop"
              className="mb-0.5 h-7 shrink-0 gap-1.5 rounded-md px-2 text-[13px]"
            >
              <Square className="size-3 fill-current" aria-hidden />
              {tr('composer.stopShort')}
              <kbd className="hidden rounded border border-border bg-surface-2 px-1 font-mono text-[10px] leading-4 text-muted sm:inline">Esc</kbd>
            </Button>
          ) : (
            <Button
              variant={canSend ? 'primary' : 'ghost'}
              size="icon-sm"
              aria-label={tr('composer.send')}
              title={withFiles && uploads.uploading ? tr('composer.waitForFiles') : tr('composer.sendTitle')}
              loading={sending}
              disabled={!canSend}
              onClick={() => void submit()}
              className="shrink-0"
            >
              <SendHorizontal className="size-4" />
            </Button>
          )}
        </div>
      </div>
      {dragging && (
        <div className="pointer-events-none absolute inset-0 z-10 grid place-items-center rounded-xl border-2 border-dashed border-accent bg-surface/80 text-sm font-medium text-fg">
          {tr('composer.drop')}
        </div>
      )}
      {!compact && (
        <p className="mt-1 hidden px-1 text-[11px] text-subtle md:block">
          {rich('composer.hint', { enter: <Kbd>Enter</Kbd>, shift: <Kbd>Shift</Kbd>, enter2: <Kbd>Enter</Kbd>, at: <Kbd>@</Kbd> })}
          {commands?.length ? rich('composer.hintCommands', { slash: <Kbd>/</Kbd> }) : null}
          {tr('composer.hintMarkdown')}
          {withFiles ? tr('composer.hintFiles') : ''}
        </p>
      )}
    </div>
  );
}

/** PLQ-431: the tokens waiting in the composer: each is sent with the message, × removes it. */
function TokenChips({ tokens, onRemove }: { tokens: readonly ComposerToken[]; onRemove: (t: ComposerToken) => void }) {
  return (
    <ul aria-label={tr('composer.tokens')} className="mb-1.5 flex flex-wrap gap-1.5 px-1" data-testid="composer-tokens">
      {tokens.map((t) => (
        <li key={t.id} className="flex max-w-full min-w-0 items-center gap-1 rounded-md border border-border bg-surface-2 py-0.5 pr-0.5 pl-2 text-xs" title={t.title}>
          <MessageSquareCode className="size-3.5 shrink-0 text-muted" aria-hidden />
          <span className="min-w-0 truncate font-mono text-[12px]">{t.label}</span>
          <button
            type="button"
            onClick={() => onRemove(t)}
            aria-label={tr('composer.removeToken', { label: t.label })}
            className="grid size-6 shrink-0 place-items-center rounded text-muted hover:bg-surface hover:text-fg focus-visible:outline-2 focus-visible:outline-accent pointer-coarse:size-10"
          >
            <X className="size-3.5" aria-hidden />
          </button>
        </li>
      ))}
    </ul>
  );
}
