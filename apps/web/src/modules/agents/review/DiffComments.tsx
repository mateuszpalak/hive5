import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { History, MessageSquareCode, Pencil, SendHorizontal, Trash2, X } from 'lucide-react';
import { commentLocation, DIFF_COMMENT_SENT_LABELS, diffCommentsMessage, type DiffComment, type DiffLineRange, type Id, type ResultFileDiff } from '@hive/contracts';
import { composerTokens, useSession, type ComposerTarget, type ComposerToken } from '@/shell';
import { Badge, Button, cn, Textarea, toast } from '@/ui';
import { relativeTime } from '../format';
import { fileAnchor, filesLabel } from './diff-rows';
import { markSentInChat, useCreateComment, useDeleteComment, useUpdateComment, type CommentScope } from './comments-api';
import { ResultDiffView, type DiffLineAt, type DiffMode, type SelectVia } from './ResultDiffView';

/**
 * PLQ-431 — line comments in a diff and the composer that sends them.
 *
 * Select lines (click, Shift+click, drag over the line numbers, ↑/↓ with Shift), write a comment,
 * "Send to the agent": the comment becomes a token (a chip) in the composer: the agent composer on
 * the run page or, for a chat turn, the chat composer of that conversation. The composer sends all
 * its tokens together with the person's text as one message.
 */

const lineLabel = (r: Pick<DiffLineRange, 'start' | 'end'>) => (r.start === r.end ? `linia ${r.start}` : `linie ${r.start}–${r.end}`);
const baseName = (path: string) => path.split('/').at(-1) ?? path;
/** the chip: `pay.ts:10–12` */
export const chipLabel = (c: Pick<DiffComment, 'path' | 'start' | 'end'>) => commentLocation({ ...c, path: baseName(c.path) });
export const commentDomId = (id: Id) => `diff-comment-${id}`;

/** The chat composer token of a comment (its text is what the agent reads). */
export function chatToken(c: DiffComment, onRemove?: () => void): ComposerToken {
  return {
    id: `diff-comment:${c.id}`,
    label: chipLabel(c),
    title: `${commentLocation(c)} — ${c.body}`,
    text: diffCommentsMessage('', [c]),
    onSent: (messageId) => markSentInChat([c.id], messageId).catch(() => undefined),
    ...(onRemove ? { onRemove } : {}),
  };
}

// ---- the diff with comments ----------------------------------------------------------------------

export interface CommentableDiffProps {
  files: readonly ResultFileDiff[];
  mode: DiffMode;
  scope: CommentScope;
  /** the review version the diff shows (comments on a version); absent for the live worktree */
  version?: number;
  /** comments written on what this diff shows */
  comments: readonly DiffComment[];
  /** null: comments can be written; else why not (shown instead of the line buttons) */
  readOnly: string | null;
  /** a draft was made: put its token into the composer */
  onDrafted: (comment: DiffComment) => void;
  className?: string;
}

export function CommentableDiff({ files, mode, scope, version, comments, readOnly, onDrafted, className }: CommentableDiffProps) {
  const [selection, setSelection] = useState<DiffLineRange | null>(null);
  // a pointer pick moves to the comment box; a keyboard pick stays on the line numbers (Tab goes to the box)
  const [focusBox, setFocusBox] = useState(true);
  const shown = lineKeys(files);
  const anchored = new Map<string, DiffComment[]>();
  const elsewhere: DiffComment[] = [];
  for (const c of comments) {
    const key = `${c.path}\0${c.side}\0${c.end}`;
    if (shown.has(key)) anchored.set(key, [...(anchored.get(key) ?? []), c]);
    else elsewhere.push(c);
  }
  const renderAfter = (at: DiffLineAt): ReactNode => {
    const here = anchored.get(`${at.path}\0${at.side}\0${at.no}`) ?? [];
    const boxHere = selection && selection.path === at.path && selection.side === at.side && selection.end === at.no;
    if (!here.length && !boxHere) return null;
    return (
      <div key={`${at.side}${at.no}`} className="space-y-2">
        {here.map((c) => (
          <CommentCard key={c.id} comment={c} scope={scope} />
        ))}
        {boxHere && (
          <InlineCommentBox
            key={`${selection.path}${selection.side}${selection.start}`}
            range={selection}
            scope={scope}
            version={version}
            autoFocus={focusBox}
            onCancel={() => setSelection(null)}
            onDrafted={(c) => {
              setSelection(null);
              onDrafted(c);
            }}
          />
        )}
      </div>
    );
  };
  return (
    <div className={cn('min-w-0 space-y-2', className)}>
      {readOnly ? (
        <p className="text-xs text-muted">{readOnly}</p>
      ) : (
        <p className="hidden text-xs text-muted sm:block">
          Kliknij numer linii (Shift+klik albo przeciągnięcie zaznacza zakres), żeby napisać komentarz dla agenta. Z klawiatury: Enter na numerze linii, Shift+↓/↑ rozszerza, Tab przechodzi do
          komentarza.
        </p>
      )}
      {elsewhere.length > 0 && (
        <div className="space-y-2" aria-label="Komentarze do linii, których nie ma już w zmianach">
          <p className="text-xs text-muted">Tych linii nie ma już w zmianach:</p>
          {elsewhere.map((c) => (
            <CommentCard key={c.id} comment={c} scope={scope} showVersion />
          ))}
        </div>
      )}
      <ResultDiffView
        files={files}
        mode={mode}
        selection={selection}
        {...(readOnly
          ? {}
          : {
              onSelectLines: (range: DiffLineRange | null, via: SelectVia) => {
                setSelection(range);
                setFocusBox(via === 'pointer');
              },
            })}
        renderAfter={renderAfter}
      />
    </div>
  );
}

/** every `path side line` the diff shows (where a comment can be placed) */
function lineKeys(files: readonly ResultFileDiff[]): Set<string> {
  const keys = new Set<string>();
  for (const f of files)
    for (const h of f.hunks)
      for (const l of h.lines) {
        if (l.oldNo !== null) keys.add(`${f.path}\0old\0${l.oldNo}`);
        if (l.newNo !== null) keys.add(`${f.path}\0new\0${l.newNo}`);
      }
  return keys;
}

function InlineCommentBox({
  range,
  scope,
  version,
  autoFocus,
  onCancel,
  onDrafted,
}: {
  range: DiffLineRange;
  scope: CommentScope;
  version: number | undefined;
  autoFocus: boolean;
  onCancel: () => void;
  onDrafted: (c: DiffComment) => void;
}) {
  const [body, setBody] = useState('');
  const create = useCreateComment(scope);
  const id = useId();
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (autoFocus) ref.current?.focus({ preventScroll: true });
  }, [autoFocus, range.start, range.end]);
  const submit = () => {
    if (!body.trim() || create.isPending) return;
    create.mutate(
      { ...range, body: body.trim(), ...(version !== undefined ? { version } : {}) },
      { onSuccess: onDrafted, onError: (err) => toast.error('Nie udało się dodać komentarza', { description: (err as Error).message }) },
    );
  };
  return (
    <form
      className="space-y-2 rounded-lg border border-border bg-surface p-2.5 shadow-sm"
      data-testid="line-comment-box"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
    >
      <label htmlFor={id} className="block text-xs font-medium">
        Komentarz do: <span className="font-mono">{range.path}</span>, {lineLabel(range)}
        {range.side === 'old' ? ' (usunięte)' : ''}
      </label>
      <Textarea
        ref={ref}
        id={id}
        rows={2}
        maxLength={10_000}
        value={body}
        onChange={(e) => setBody(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
            e.preventDefault();
            submit();
          }
          if (e.key === 'Escape') {
            e.preventDefault();
            onCancel();
          }
        }}
        placeholder="Co agent ma tu zmienić?"
      />
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" variant="primary" size="sm" icon={<MessageSquareCode className="size-4" />} loading={create.isPending} disabled={!body.trim()}>
          Wyślij agentowi
        </Button>
        <Button variant="ghost" size="sm" onClick={onCancel}>
          Anuluj
        </Button>
        <span className="text-xs text-muted">Trafi do wiadomości — wyślesz ją razem z innymi komentarzami.</span>
      </div>
    </form>
  );
}

function CommentState({ comment: c }: { comment: DiffComment }) {
  return (
    <>
      {c.state === 'draft' ? <Badge>w wiadomości</Badge> : <Badge tone="success">{c.sentVia ? DIFF_COMMENT_SENT_LABELS[c.sentVia] : 'wysłany'}</Badge>}
      {c.outdated && <Badge tone="warning">nieaktualny</Badge>}
    </>
  );
}

export function CommentCard({ comment: c, scope, showVersion = false }: { comment: DiffComment; scope: CommentScope; showVersion?: boolean }) {
  const { user } = useSession();
  const [editing, setEditing] = useState(false);
  const [body, setBody] = useState(c.body);
  const update = useUpdateComment(scope);
  const remove = useDeleteComment(scope);
  const mine = c.author.id === user.id && c.state === 'draft';
  const fail = (title: string) => (err: unknown) => toast.error(title, { description: (err as Error).message });
  return (
    <article id={commentDomId(c.id)} className="scroll-mt-24 rounded-lg border border-border bg-surface px-3 py-2 text-sm" data-testid="line-comment" aria-label={`Komentarz: ${commentLocation(c)}`}>
      <header className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted">
        <span className="font-medium text-fg">{c.author.name ?? 'ktoś z zespołu'}</span>
        <span className="font-mono">
          {showVersion && c.version !== null ? `v${c.version} · ` : ''}
          {commentLocation(c)}
        </span>
        <span>{relativeTime(c.createdAt)}</span>
        <CommentState comment={c} />
        {mine && !editing && (
          <span className="ml-auto flex gap-1">
            <Button variant="ghost" size="icon-sm" aria-label="Edytuj komentarz" onClick={() => setEditing(true)}>
              <Pencil className="size-3.5" />
            </Button>
            <Button variant="ghost" size="icon-sm" aria-label="Usuń komentarz" loading={remove.isPending} onClick={() => remove.mutate(c.id, { onError: fail('Nie udało się usunąć komentarza') })}>
              <Trash2 className="size-3.5" />
            </Button>
          </span>
        )}
      </header>
      {showVersion && <pre className="mt-1.5 max-h-24 overflow-auto rounded bg-surface-2 px-2 py-1 font-mono text-xs scrollbar-thin">{c.quote}</pre>}
      {editing ? (
        <form
          className="mt-1.5 space-y-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (!body.trim()) return;
            update.mutate({ id: c.id, body: body.trim() }, { onSuccess: () => setEditing(false), onError: fail('Nie udało się zapisać komentarza') });
          }}
        >
          <Textarea aria-label="Treść komentarza" rows={2} value={body} maxLength={10_000} onChange={(e) => setBody(e.target.value)} />
          <div className="flex gap-2">
            <Button type="submit" size="sm" variant="primary" loading={update.isPending} disabled={!body.trim()}>
              Zapisz
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setEditing(false)}>
              Anuluj
            </Button>
          </div>
        </form>
      ) : (
        <p className="mt-1 whitespace-pre-wrap">{c.body}</p>
      )}
    </article>
  );
}

/** Comments written on earlier versions, carried to the one on screen (outdated when their lines changed). */
export function EarlierComments({ comments, scope }: { comments: readonly DiffComment[]; scope: CommentScope }) {
  if (!comments.length) return null;
  return (
    <details className="rounded-lg border border-border bg-surface px-3 py-2 text-sm" open={comments.some((c) => !c.outdated)}>
      <summary className="flex min-h-control-sm cursor-pointer items-center gap-2 text-sm font-medium pointer-coarse:min-h-control-md">
        <History className="size-4 text-muted" aria-hidden /> Komentarze z wcześniejszych wersji ({comments.length})
      </summary>
      <div className="mt-2 space-y-2">
        {comments.map((c) => (
          <CommentCard key={c.id} comment={c} scope={scope} showVersion />
        ))}
      </div>
    </details>
  );
}

// ---- the composer ----------------------------------------------------------------------------------

export interface AgentComposerProps {
  /** my drafts — the composer's tokens */
  drafts: readonly DiffComment[];
  scope: CommentScope;
  label: string;
  placeholder: string;
  /** under the composer: where the message goes and who pays */
  hint: ReactNode;
  /** why sending is not possible now (the tokens stay) */
  blocked?: string | null;
  sendLabel: string;
  sending: boolean;
  /** `text` may be empty when there are tokens */
  onSend: (text: string, commentIds: Id[]) => Promise<unknown>;
  /** start with the text area open (the "Revise" button) */
  autoFocus?: boolean;
  onCancel?: () => void;
  className?: string;
}

/** The agent composer: chips of the comment tokens, the person's text, one send. */
export function AgentComposer({ drafts, scope, label, placeholder, hint, blocked, sendLabel, sending, onSend, autoFocus, onCancel, className }: AgentComposerProps) {
  const [text, setText] = useState('');
  const remove = useDeleteComment(scope);
  const id = useId();
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (autoFocus) ref.current?.focus();
  }, [autoFocus]);
  const canSend = !blocked && !sending && (text.trim().length > 0 || drafts.length > 0);
  const send = async () => {
    if (!canSend) return;
    try {
      await onSend(
        text.trim(),
        drafts.map((d) => d.id),
      );
      setText('');
    } catch {
      /* the caller reported it; the text and the tokens stay */
    }
  };
  return (
    <form
      className={cn('space-y-2 rounded-xl border border-border bg-surface px-3 py-2.5 shadow-sm focus-within:border-accent', className)}
      data-testid="agent-composer"
      onSubmit={(e) => {
        e.preventDefault();
        void send();
      }}
    >
      <label htmlFor={id} className="block text-sm font-medium">
        {label}
      </label>
      {drafts.length > 0 && (
        <ul aria-label="Komentarze w wiadomości" className="flex flex-wrap gap-1.5">
          {drafts.map((d) => (
            <li key={d.id} className="flex max-w-full min-w-0 items-center rounded-md border border-border bg-surface-2 text-xs">
              <button
                type="button"
                className="flex min-h-control-sm min-w-0 items-center gap-1.5 rounded-l-md py-0.5 pl-2 pr-1 hover:bg-surface pointer-coarse:min-h-control-md"
                title={`${commentLocation(d)} — ${d.body}`}
                onClick={() => document.getElementById(commentDomId(d.id))?.scrollIntoView({ block: 'center', behavior: 'smooth' })}
              >
                <MessageSquareCode className="size-3.5 shrink-0 text-muted" aria-hidden />
                <span className="min-w-0 truncate font-mono text-[12px]">{chipLabel(d)}</span>
                {d.outdated && <span className="sr-only"> (nieaktualny)</span>}
              </button>
              <button
                type="button"
                aria-label={`Usuń z wiadomości: ${commentLocation(d)}`}
                onClick={() => remove.mutate(d.id, { onError: (err) => toast.error('Nie udało się usunąć komentarza', { description: (err as Error).message }) })}
                className="grid size-8 shrink-0 place-items-center rounded-r-md text-muted hover:bg-surface hover:text-fg pointer-coarse:size-10"
              >
                <X className="size-3.5" aria-hidden />
              </button>
            </li>
          ))}
        </ul>
      )}
      <Textarea
        ref={ref}
        id={id}
        rows={2}
        value={text}
        maxLength={20_000}
        onChange={(e) => setText(e.target.value)}
        onKeyDown={(e) => {
          if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) {
            e.preventDefault();
            void send();
          }
        }}
        placeholder={placeholder}
      />
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" variant="primary" size="sm" icon={<SendHorizontal className="size-4" />} loading={sending} disabled={!canSend}>
          {sendLabel}
        </Button>
        {onCancel && (
          <Button variant="ghost" size="sm" onClick={onCancel}>
            Anuluj
          </Button>
        )}
        <span className="min-w-0 flex-1 text-xs text-muted">{blocked ?? hint}</span>
      </div>
    </form>
  );
}

/** Polish plural of "comment waiting": "1 komentarz czeka", "3 komentarze czekają", "5 komentarzy czeka" */
export function waitingLabel(n: number): string {
  if (n === 1) return '1 komentarz czeka';
  const last = n % 10;
  const teen = n % 100 >= 12 && n % 100 <= 14;
  return last >= 2 && last <= 4 && !teen ? `${n} komentarze czekają` : `${n} komentarzy czeka`;
}

/** For a chat turn: the drafts go to the chat composer of its conversation as tokens. */
export function ChatComposerBridge({ drafts, target, onOpen }: { drafts: readonly DiffComment[]; target: ComposerTarget; onOpen: () => void }) {
  const move = () => {
    composerTokens.add(
      target,
      drafts.map((d) => chatToken(d)),
    );
    onOpen();
  };
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-xl border border-border bg-surface px-3 py-2.5 text-sm" data-testid="chat-composer-bridge">
      <MessageSquareCode className="size-4 shrink-0 text-muted" aria-hidden />
      <span className="min-w-0 flex-1">
        {drafts.length ? `${waitingLabel(drafts.length)} na wysłanie.` : 'Komentarze trafiają do wiadomości w rozmowie z agentem.'}
        <span className="block text-xs text-muted">Ten przebieg to odpowiedź w czacie — dopiszesz tam swoje słowa i wyślesz agentowi jak zwykłą wiadomość.</span>
      </span>
      {drafts.length > 0 && (
        <Button variant="primary" size="sm" onClick={move}>
          Otwórz w rozmowie
        </Button>
      )}
    </div>
  );
}

/** The files of a diff with +/− and anchors (the list beside the diff). */
export function DiffFileList({ files, note, truncated }: { files: readonly ResultFileDiff[]; note: string; truncated: boolean }) {
  const additions = files.reduce((n, f) => n + f.additions, 0);
  const deletions = files.reduce((n, f) => n + f.deletions, 0);
  return (
    <nav aria-label="Zmienione pliki" className="lg:sticky lg:top-0 lg:self-start">
      <p className="mb-1 text-xs text-muted">
        {filesLabel(files.length)} · <span className="text-success">+{additions}</span> <span className="text-danger">−{deletions}</span>
        {note}
      </p>
      {files.length > 0 && (
        <ul className="divide-y divide-border overflow-hidden rounded-lg border border-border bg-surface text-xs">
          {files.map((f) => (
            <li key={f.path}>
              <a href={`#${fileAnchor(f.path)}`} className="flex min-h-control-sm items-center gap-2 px-2.5 py-1 hover:bg-surface-2 pointer-coarse:min-h-control-md">
                <span className="min-w-0 flex-1 truncate font-mono" title={f.path}>
                  {f.path}
                </span>
                <span className="shrink-0 tabular-nums">
                  <span className="text-success">+{f.additions}</span> <span className="text-danger">−{f.deletions}</span>
                </span>
              </a>
            </li>
          ))}
        </ul>
      )}
      {truncated && <p className="mt-1 text-xs text-muted">Nie wszystkie pliki się zmieściły — pełny diff jest na gałęzi zadania.</p>}
    </nav>
  );
}
