import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { History, MessageSquareCode, Pencil, Trash2, X } from 'lucide-react';
import { commentLocation, diffCommentsMessage, type DiffComment, type DiffLineRange, type Id, type ResultFileDiff, type ReviewQuestion, errorMessage } from '@hive/contracts';
import { composerTokens, useSession, type ComposerTarget, type ComposerToken } from '@/shell';
import { Badge, Button, cn, Textarea, toast } from '@/ui';
import { relativeTime } from '../format';
import { fileAnchor, filesLabel } from './diff-rows';
import { markSentInChat, useCreateComment, useDeleteComment, useUpdateComment, type CommentScope } from './comments-api';
import { Fold } from '../run/Fold';
import { ResultDiffView, type DiffLineAt, type DiffMode, type SelectVia } from './ResultDiffView';
import { reviewMessages } from './messages';
import { usePhone } from './use-phone';

const { t, rich } = reviewMessages;

const lineLabel = (r: Pick<DiffLineRange, 'start' | 'end'>) => (r.start === r.end ? t('lineOne', { line: r.start }) : t('lineRange', { start: r.start, end: r.end }));
const baseName = (path: string) => path.split('/').at(-1) ?? path;
export const chipLabel = (c: Pick<DiffComment, 'path' | 'start' | 'end'>) => commentLocation({ ...c, path: baseName(c.path) });
export const commentDomId = (id: Id) => `diff-comment-${id}`;

export function chatToken(c: DiffComment, onRemove?: () => void): ComposerToken {
  return {
    id: `diff-comment:${c.id}`,
    label: chipLabel(c),
    title: `${commentLocation(c)}: ${c.body}`,
    text: diffCommentsMessage('', [c]),
    onSent: (messageId) => markSentInChat([c.id], messageId).catch(() => undefined),
    ...(onRemove ? { onRemove } : {}),
  };
}

export interface LineTalk {
  questions: readonly ReviewQuestion[];
  askLabel: string;
  askHint: string;
  canAsk: boolean;
  render: (question: ReviewQuestion) => ReactNode;
  ask: (range: DiffLineRange, body: string) => Promise<boolean>;
}

export interface CommentableDiffProps {
  files: readonly ResultFileDiff[];
  mode: DiffMode;
  scope: CommentScope;
  version?: number;
  comments: readonly DiffComment[];
  readOnly: string | null;
  quiet?: boolean;
  talk?: LineTalk;
  className?: string;
}

export function CommentableDiff({ files, mode, scope, version, comments, readOnly, quiet = false, talk, className }: CommentableDiffProps) {
  const [selection, setSelection] = useState<DiffLineRange | null>(null);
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
    const asked = (talk?.questions ?? []).filter((q) => q.path === at.path && q.side === at.side && q.end === at.no);
    if (!here.length && !asked.length && !boxHere) return null;
    return (
      <div key={`${at.side}${at.no}`} className="space-y-2">
        {here.map((c) => (
          <CommentCard key={c.id} comment={c} scope={scope} />
        ))}
        {talk && asked.map(talk.render)}
        {boxHere && (
          <InlineCommentBox
            key={`${selection.path}${selection.side}${selection.start}`}
            range={selection}
            scope={scope}
            version={version}
            autoFocus={focusBox}
            talk={talk?.canAsk ? talk : undefined}
            onCancel={() => setSelection(null)}
            onDrafted={() => setSelection(null)}
          />
        )}
      </div>
    );
  };
  return (
    <div className={cn('min-w-0 space-y-2', className)}>
      {!quiet && readOnly && <p className="text-xs text-muted">{readOnly}</p>}
      {!quiet && !readOnly && (
        <p className="hidden text-xs text-muted sm:block" title={t('comments.howTo')}>
          {t('comments.howToShort')}
          <span className="sr-only"> {t('comments.howTo')}</span>
        </p>
      )}
      {elsewhere.length > 0 && (
        <div className="space-y-2" aria-label={t('comments.gone')}>
          <p className="text-xs text-muted">{t('comments.goneTitle')}</p>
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
  talk,
  onCancel,
  onDrafted,
}: {
  range: DiffLineRange;
  scope: CommentScope;
  version: number | undefined;
  autoFocus: boolean;
  talk: LineTalk | undefined;
  onCancel: () => void;
  onDrafted: () => void;
}) {
  const [body, setBody] = useState('');
  const [asking, setAsking] = useState(false);
  const create = useCreateComment(scope);
  const id = useId();
  const ref = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (autoFocus) ref.current?.focus({ preventScroll: true });
  }, [autoFocus, range.start, range.end]);
  const askNow = async () => {
    setAsking(true);
    if (await talk?.ask(range, body.trim())) onDrafted();
    else setAsking(false);
  };
  const submit = () => {
    if (!body.trim() || create.isPending) return;
    create.mutate(
      { ...range, body: body.trim(), ...(version !== undefined ? { version } : {}) },
      { onSuccess: onDrafted, onError: (err) => toast.error(t('comments.addFailed'), { description: errorMessage(err) }) },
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
        {rich('comments.on', { path: <span className="font-mono">{range.path}</span>, lines: lineLabel(range) })}
        {range.side === 'old' ? t('comments.removedLines') : ''}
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
        placeholder={t('comments.placeholder')}
      />
      <div className="flex flex-wrap items-center gap-2">
        <Button type="submit" variant="primary" size="sm" icon={<MessageSquareCode className="size-4" />} loading={create.isPending} disabled={!body.trim()}>
          {t('comments.send')}
        </Button>
        {talk && (
          <Button variant="outline" size="sm" loading={asking} disabled={!body.trim()} title={talk.askHint} onClick={() => void askNow()}>
            {talk.askLabel}
          </Button>
        )}
        <Button variant="ghost" size="sm" onClick={onCancel}>
          {t('cancel')}
        </Button>
        <span className="text-xs text-muted">{t('comments.goesToMessage')}</span>
      </div>
    </form>
  );
}

function CommentState({ comment: c }: { comment: DiffComment }) {
  return (
    <>
      {c.state === 'draft' ? <Badge>{t('comments.inMessage')}</Badge> : <Badge tone="success">{c.sentVia ? t(`sent.${c.sentVia}`) : t('comments.sent')}</Badge>}
      {c.outdated && <Badge tone="warning">{t('comments.outdated')}</Badge>}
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
  const fail = (title: string) => (err: unknown) => toast.error(title, { description: errorMessage(err) });
  return (
    <article
      id={commentDomId(c.id)}
      className="scroll-mt-24 rounded-lg border border-border bg-surface px-3 py-2 text-sm"
      data-testid="line-comment"
      aria-label={t('comments.label', { location: commentLocation(c) })}
    >
      <header className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted">
        <span className="font-medium text-fg">{c.author.name ?? t('someone')}</span>
        <span className="font-mono">
          {showVersion && c.version !== null ? `v${c.version} · ` : ''}
          {commentLocation(c)}
        </span>
        <span>{relativeTime(c.createdAt)}</span>
        <CommentState comment={c} />
        {mine && !editing && (
          <span className="ml-auto flex gap-1">
            <Button variant="ghost" size="icon-sm" aria-label={t('comments.edit')} onClick={() => setEditing(true)}>
              <Pencil className="size-3.5" />
            </Button>
            <Button variant="ghost" size="icon-sm" aria-label={t('comments.delete')} loading={remove.isPending} onClick={() => remove.mutate(c.id, { onError: fail(t('comments.deleteFailed')) })}>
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
            update.mutate({ id: c.id, body: body.trim() }, { onSuccess: () => setEditing(false), onError: fail(t('comments.saveFailed')) });
          }}
        >
          <Textarea aria-label={t('comments.body')} rows={2} value={body} maxLength={10_000} onChange={(e) => setBody(e.target.value)} />
          <div className="flex gap-2">
            <Button type="submit" size="sm" variant="primary" loading={update.isPending} disabled={!body.trim()}>
              {t('save')}
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setEditing(false)}>
              {t('cancel')}
            </Button>
          </div>
        </form>
      ) : (
        <p className="mt-1 whitespace-pre-wrap">{c.body}</p>
      )}
    </article>
  );
}

export function EarlierComments({ comments, scope }: { comments: readonly DiffComment[]; scope: CommentScope }) {
  if (!comments.length) return null;
  return (
    <details className="rounded-lg border border-border bg-surface px-3 py-2 text-sm" open={comments.some((c) => !c.outdated)}>
      <summary className="flex min-h-control-sm cursor-pointer items-center gap-2 text-sm font-medium pointer-coarse:min-h-control-md">
        <History className="size-4 text-muted" aria-hidden /> {t('comments.earlier', { count: comments.length })}
      </summary>
      <div className="mt-2 space-y-2">
        {comments.map((c) => (
          <CommentCard key={c.id} comment={c} scope={scope} showVersion />
        ))}
      </div>
    </details>
  );
}

export interface MessageDraft {
  comment: DiffComment;
  scope: CommentScope;
}

export function DraftChips({ drafts, onShow }: { drafts: readonly MessageDraft[]; onShow: (commentId: Id) => void }) {
  if (!drafts.length) return null;
  return (
    <ul aria-label={t('comments.inMessageList')} className="flex flex-wrap gap-1.5">
      {drafts.map((d) => (
        <DraftChip key={d.comment.id} draft={d} onShow={onShow} />
      ))}
    </ul>
  );
}

function DraftChip({ draft: { comment, scope }, onShow }: { draft: MessageDraft; onShow: (commentId: Id) => void }) {
  const remove = useDeleteComment(scope);
  return (
    <li className="flex max-w-full min-w-0 items-center rounded-md border border-line bg-panel text-xs">
      <button
        type="button"
        className="flex min-h-control-sm min-w-0 items-center gap-1.5 rounded-l-md py-0.5 pr-1 pl-2 hover:bg-selected pointer-coarse:min-h-touch"
        title={`${commentLocation(comment)}: ${comment.body}`}
        onClick={() => onShow(comment.id)}
      >
        <MessageSquareCode className="size-3.5 shrink-0 text-muted" aria-hidden />
        <span className="min-w-0 truncate font-mono text-small">{chipLabel(comment)}</span>
        {comment.outdated && <span className="sr-only">{t('comments.outdatedSr')}</span>}
      </button>
      <button
        type="button"
        aria-label={t('comments.removeFromMessage', { location: commentLocation(comment) })}
        onClick={() => remove.mutate(comment.id, { onError: (err) => toast.error(t('comments.deleteFailed'), { description: errorMessage(err) }) })}
        className="grid size-control-sm shrink-0 place-items-center rounded-r-md text-muted hover:bg-selected hover:text-ink pointer-coarse:size-touch"
      >
        <X className="size-3.5" aria-hidden />
      </button>
    </li>
  );
}

export function waitingLabel(n: number): string {
  return t('comments.waiting', { count: n });
}

export function ChatComposerBridge({ drafts, target, onOpen }: { drafts: readonly DiffComment[]; target: ComposerTarget; onOpen: () => void }) {
  const move = () => {
    composerTokens.add(
      target,
      drafts.map((d) => chatToken(d)),
    );
    onOpen();
  };
  return (
    <div className="flex flex-wrap items-center gap-2 text-sm" data-testid="chat-composer-bridge">
      <MessageSquareCode className="size-4 shrink-0 text-muted" aria-hidden />
      <span className="min-w-0 flex-1" title={t('comments.chatTurn')}>
        {t('comments.toSend', { waiting: waitingLabel(drafts.length) })}
      </span>
      <Button variant="outline" size="sm" onClick={move}>
        {t('comments.openChat')}
      </Button>
    </div>
  );
}

const MAX_STICKY_FILES = 15;

interface DiffFileListProps {
  files: readonly ResultFileDiff[];
  note: string;
  truncated: boolean;
}

export function PageFileList({ foldedExtra, ...list }: DiffFileListProps & { foldedExtra?: ReactNode }) {
  const phone = usePhone();
  return phone ? <FoldedFileList {...list} extra={foldedExtra} /> : <DiffFileList {...list} />;
}

function FoldedFileList({ files, note, truncated, extra }: DiffFileListProps & { extra: ReactNode }) {
  const [open, setOpen] = useState(false);
  return (
    <nav aria-label={t('files.changed')} className="min-w-0">
      <Fold
        title={filesLabel(files.length)}
        summary={
          <>
            <LineTotals files={files} />
            {note}
          </>
        }
        open={open}
        onToggle={() => setOpen(!open)}
      >
        <FileLinks files={files} />
        {extra}
      </Fold>
      {truncated && <TruncatedNote />}
    </nav>
  );
}

function LineTotals({ files }: { files: readonly ResultFileDiff[] }) {
  const additions = files.reduce((n, f) => n + f.additions, 0);
  const deletions = files.reduce((n, f) => n + f.deletions, 0);
  return (
    <>
      <span className="text-done">+{additions}</span> <span className="text-danger">−{deletions}</span>
    </>
  );
}

function TruncatedNote() {
  return <p className="mt-1 text-xs text-muted">{t('files.truncated')}</p>;
}

function FileLinks({ files }: { files: readonly ResultFileDiff[] }) {
  if (!files.length) return null;
  return (
    <ul className="divide-y divide-border overflow-hidden rounded-lg border border-border bg-surface text-xs">
      {files.map((f) => (
        <li key={f.path}>
          <a href={`#${fileAnchor(f.path)}`} className="flex min-h-control-sm items-center gap-2 px-2.5 py-1 hover:bg-surface-2 pointer-coarse:min-h-control-md">
            <span className="min-w-0 flex-1 truncate font-mono" title={f.path}>
              {f.path}
            </span>
            <span className="shrink-0 tabular-nums">
              <span className="text-done">+{f.additions}</span> <span className="text-danger">−{f.deletions}</span>
            </span>
          </a>
        </li>
      ))}
    </ul>
  );
}

export function DiffFileList({ files, note, truncated }: DiffFileListProps) {
  return (
    <nav aria-label={t('files.changed')} className={cn('min-w-0 lg:self-start', files.length <= MAX_STICKY_FILES && 'lg:sticky lg:top-4')}>
      <p className="mb-1 text-xs text-muted">
        {filesLabel(files.length)} · <LineTotals files={files} />
        {note}
      </p>
      <FileLinks files={files} />
      {truncated && <TruncatedNote />}
    </nav>
  );
}
