import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { Link } from '@tanstack/react-router';
import { BookOpenCheck, CircleAlert, Columns2, Eye, FileText, History, Pencil, Save, TriangleAlert, X } from 'lucide-react';
import { CANVAS_CONFLICT_CODE, CANVAS_MAX_BYTES, type CanvasConflictDetails, type CanvasDocument, type Id } from '@hive/contracts';
import { ApiError, useWsTopic } from '@/shell';
import { Badge, Button, ConfirmDialog, EmptyState, Input, Markdown, shortcutTooltip, Spinner, Tabs, Textarea, cn, toast } from '@/ui';
import { canvasApi, useActorName, useCanvas, useStoreCanvas } from './api';
import { ConflictDialog, type ConflictChoice } from './ConflictDialog';
import { DiffView } from './DiffView';
import { formatDateTime, pluralConflicts, timeAgo } from './format';
import { HistoryView } from './HistoryView';
import { hasConflictMarkers, threeWayMerge } from './merge';
import { PublishDialog } from './PublishDialog';
import { canvasMessages } from './messages';

const { t } = canvasMessages;

type Mode = 'view' | 'edit' | 'history';
type EditorView = 'write' | 'preview' | 'split';

/** What the person edits: their text plus the revision (and its content) the edit started from. */
export interface Draft {
  title: string;
  body: string;
  baseRevision: number;
  baseTitle: string;
  baseBody: string;
}

export function draftFrom(canvas: CanvasDocument): Draft {
  return { title: canvas.title, body: canvas.body, baseRevision: canvas.revision, baseTitle: canvas.title, baseBody: canvas.body };
}

export function isDirty(d: Draft): boolean {
  return d.title !== d.baseTitle || d.body.replace(/\s+$/, '') !== d.baseBody.replace(/\s+$/, '');
}

/** "Merge": rebase the draft on a newer document with a three-way merge. */
export function mergeDraft(d: Draft, current: CanvasDocument): { draft: Draft; conflicts: number } {
  const merged = threeWayMerge(d.baseBody, d.body, current.body, { mine: t('merge.yours'), theirs: t('merge.revision', { revision: current.revision }) });
  const title = d.title !== d.baseTitle ? d.title : current.title;
  return { draft: { title, body: merged.text, baseRevision: current.revision, baseTitle: current.title, baseBody: current.body }, conflicts: merged.conflicts };
}

const byteLength = (s: string) => new TextEncoder().encode(s).length;

/**
 * Channel document (PLAN §15.1 p.11): preview, editor with live preview, revision history with
 * diff and restore, conflict handling and "Publish to knowledge". Used as the side panel of the
 * channel view and as the full page /canvas/$channelId.
 */
export function ChannelCanvas({ channelId, channelName, layout, onClose }: { channelId: Id; channelName?: string; layout: 'panel' | 'page'; onClose?: () => void }) {
  const q = useCanvas(channelId);
  const store = useStoreCanvas(channelId);
  const actorName = useActorName();
  const [mode, setMode] = useState<Mode>('view');
  const [draft, setDraft] = useState<Draft | null>(null);
  const [editorView, setEditorView] = useState<EditorView>(layout === 'page' ? 'split' : 'write');
  const [conflict, setConflict] = useState<CanvasDocument | null>(null);
  const [saving, setSaving] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  const [showRemote, setShowRemote] = useState(false);
  const textarea = useRef<HTMLTextAreaElement>(null);
  // public channels: viewers who did not join get updates through the channel topic
  useWsTopic(`channel:${channelId}`);

  const canvas = q.data?.canvas;
  const canWrite = q.data?.canWrite ?? false;

  useEffect(() => {
    if (mode === 'edit') textarea.current?.focus();
  }, [mode]);

  if (q.isLoading)
    return (
      <Shell layout={layout} onClose={onClose} title={t('channelDocument')}>
        <Spinner className="mx-auto my-10 size-5" />
      </Shell>
    );
  if (q.isError || !canvas) {
    const err = q.error;
    const disabled = err instanceof ApiError && (err.code === 'feature_disabled' || err.code === 'module_off');
    return (
      <Shell layout={layout} onClose={onClose} title={t('channelDocument')}>
        <EmptyState icon={<FileText />} title={disabled ? t('error.disabled') : t('error.load')} description={disabled ? t('error.disabledHint') : (err as Error | null)?.message} />
      </Shell>
    );
  }

  const title = canvas.title || (channelName ? t('documentOf', { channel: channelName }) : t('channelDocument'));
  const remoteNewer = draft !== null && canvas.revision > draft.baseRevision;
  const tooLarge = draft !== null && byteLength(draft.body) + byteLength(draft.title) > CANVAS_MAX_BYTES;
  const markers = draft !== null && hasConflictMarkers(draft.body);
  const publishedStale = canvas.publishedAt !== null && canvas.updatedAt > canvas.publishedAt;

  const startEdit = () => {
    setDraft(draftFrom(canvas));
    setMode('edit');
  };
  const stopEdit = () => {
    setDraft(null);
    setMode('view');
    setShowRemote(false);
  };
  const cancelEdit = () => (draft && isDirty(draft) ? setConfirmDiscard(true) : stopEdit());

  const save = async (d: Draft, expectedRevision = d.baseRevision) => {
    setSaving(true);
    try {
      const saved = await canvasApi.save(channelId, { body: d.body, title: d.title.trim(), expectedRevision });
      store(saved);
      setConflict(null);
      stopEdit();
      toast.success(saved.revision === canvas.revision ? t('unchanged') : t('savedRevision', { revision: saved.revision }));
    } catch (err) {
      if (err instanceof ApiError && err.code === CANVAS_CONFLICT_CODE) {
        const details = err.details as CanvasConflictDetails;
        store(details.current);
        setConflict(details.current);
      } else toast.error(t('saveFailed'), { description: (err as Error).message });
    } finally {
      setSaving(false);
    }
  };

  const merge = (current: CanvasDocument) => {
    if (!draft) return;
    const { draft: next, conflicts } = mergeDraft(draft, current);
    setDraft(next);
    setConflict(null);
    setShowRemote(false);
    setEditorView('write');
    if (conflicts) toast.warning(t('toResolve', { conflicts: pluralConflicts(conflicts) }), { description: t('toResolveHint') });
    else toast.success(t('mergedClean'), { description: t('mergedCleanHint') });
  };

  const onConflict = (choice: ConflictChoice) => {
    if (!draft || !conflict) return;
    if (choice === 'mine') void save(draft, conflict.revision);
    else if (choice === 'theirs') {
      setConflict(null);
      stopEdit();
      toast.info(t('loadedRevision', { revision: conflict.revision }));
    } else merge(conflict);
  };

  const onKeyDown = (e: KeyboardEvent) => {
    if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === 's') {
      e.preventDefault();
      if (draft && !saving && !markers && !tooLarge) void save(draft);
    } else if (e.key === 'Escape') {
      e.preventDefault();
      cancelEdit();
    }
  };

  const meta = (
    <p className="truncate text-xs text-muted" title={canvas.revision ? formatDateTime(canvas.updatedAt) : undefined}>
      {draft !== null
        ? // while editing: the version the edit is based on (a newer saved one is announced below)
          draft.baseRevision === 0
          ? t('editingNew')
          : `${t('editingRevision', { revision: draft.baseRevision })}${remoteNewer ? t('alreadySaved', { revision: canvas.revision }) : ''}`
        : canvas.revision === 0
          ? t('stillEmpty')
          : t('revisionMeta', { revision: canvas.revision, author: actorName(canvas.updatedBy), ago: timeAgo(canvas.updatedAt) })}
    </p>
  );

  const actions =
    mode === 'edit' && draft ? (
      <>
        <Button variant="ghost" size="sm" onClick={cancelEdit} disabled={saving}>
          {t('cancel')}
        </Button>
        <Button
          variant="primary"
          size="sm"
          icon={<Save className="size-4" />}
          loading={saving}
          disabled={markers || tooLarge}
          title={markers ? t('resolveFirst') : shortcutTooltip(t('save'), 'mod+s')}
          onClick={() => void save(draft)}
        >
          {t('save')}
        </Button>
      </>
    ) : (
      <>
        <Button
          variant={mode === 'history' ? 'secondary' : 'ghost'}
          size="sm"
          icon={<History className="size-4" />}
          aria-pressed={mode === 'history'}
          onClick={() => setMode(mode === 'history' ? 'view' : 'history')}
          disabled={canvas.revision === 0}
        >
          <span className={cn(layout === 'panel' && 'sr-only')}>{t('history')}</span>
        </Button>
        <Button variant="ghost" size="sm" icon={<BookOpenCheck className="size-4" />} onClick={() => setPublishing(true)} disabled={!canvas.body.trim()} title={t('publish')}>
          <span className={cn(layout === 'panel' && 'sr-only')}>{canvas.publishedDocId ? t('updatePublished') : t('publish')}</span>
        </Button>
        {canWrite && (
          <Button variant="primary" size="sm" icon={<Pencil className="size-4" />} onClick={startEdit}>
            {t('edit')}
          </Button>
        )}
      </>
    );

  return (
    <Shell layout={layout} onClose={mode === 'edit' ? undefined : onClose} title={mode === 'edit' ? t('editing') : title} meta={meta} actions={actions}>
      {canvas.publishedDocId && mode === 'view' && (
        <div className="mb-3 flex flex-wrap items-center gap-2 text-xs text-muted">
          <Badge>
            <BookOpenCheck className="size-3" />
            {t('inKnowledge')}
          </Badge>
          <Link to="/knowledge/doc/$docId" params={{ docId: canvas.publishedDocId }} className="text-link">
            {t('openPublished')}
          </Link>
          {publishedStale && <span>{t('changedSincePublish')}</span>}
        </div>
      )}

      {mode === 'history' && <HistoryView channelId={channelId} canvas={canvas} canWrite={canWrite} compact={layout === 'panel'} />}

      {mode === 'view' &&
        (canvas.body.trim() ? (
          <article className="min-w-0">
            {canvas.title && layout === 'page' && <h1 className="mb-2 text-2xl font-semibold">{canvas.title}</h1>}
            <Markdown>{canvas.body}</Markdown>
          </article>
        ) : (
          <EmptyState
            icon={<FileText />}
            title={t('emptyTitle')}
            description={t('emptyHint')}
            action={
              canWrite ? (
                <Button variant="primary" icon={<Pencil className="size-4" />} onClick={startEdit}>
                  {t('startWriting')}
                </Button>
              ) : undefined
            }
          />
        ))}

      {mode === 'edit' && draft && (
        <div className="flex min-h-0 flex-1 flex-col gap-3">
          {remoteNewer && (
            // a quiet card (docs/DESIGN.md "Chat appearance"): a caution icon and text, no tinted band
            <div role="status" className="card-quiet px-3 py-2.5 text-sm">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
                <span className="card-quiet-icon" aria-hidden>
                  <TriangleAlert className="text-warning" />
                </span>
                <span className="min-w-0 flex-1">{t('remoteNewer', { revision: canvas.revision, author: actorName(canvas.updatedBy), ago: timeAgo(canvas.updatedAt) })}</span>
                <div className="ml-auto flex shrink-0 items-center gap-2">
                  <Button size="sm" variant="ghost" onClick={() => setShowRemote((v) => !v)}>
                    {showRemote ? t('hideChanges') : t('showChanges')}
                  </Button>
                  <Button size="sm" variant="outline" onClick={() => merge(canvas)}>
                    {t('mergeNow')}
                  </Button>
                </div>
              </div>
              {showRemote && <DiffView className="mt-3" before={draft.baseBody} after={canvas.body} />}
            </div>
          )}
          {/* errors are text with a red icon (D15), never a tinted box */}
          {markers && (
            <p role="alert" className="flex items-start gap-2 text-sm text-danger">
              <CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
              {t('markers')}
            </p>
          )}
          {tooLarge && (
            <p role="alert" className="flex items-start gap-2 text-sm text-danger">
              <CircleAlert className="mt-0.5 size-4 shrink-0" aria-hidden />
              {t('tooLarge')}
            </p>
          )}
          <Input
            aria-label={t('titleLabel')}
            placeholder={t('titlePlaceholder')}
            value={draft.title}
            maxLength={200}
            onChange={(e) => setDraft({ ...draft, title: e.target.value })}
            onKeyDown={onKeyDown}
          />
          <div className="flex items-center gap-2">
            <Tabs
              variant="pill"
              items={[
                { id: 'write', label: t('view.write'), icon: <Pencil /> },
                { id: 'preview', label: t('view.preview'), icon: <Eye /> },
                ...(layout === 'page' ? [{ id: 'split' as const, label: t('view.split'), icon: <Columns2 /> }] : []),
              ]}
              value={editorView}
              onChange={setEditorView}
            />
          </div>
          <div className={cn('grid min-h-0 flex-1 gap-3', editorView === 'split' && 'md:grid-cols-2')}>
            {editorView !== 'preview' && (
              <Textarea
                ref={textarea}
                aria-label={t('bodyLabel')}
                className="min-h-[50vh] flex-1 resize-y font-mono text-sm leading-6"
                value={draft.body}
                onChange={(e) => setDraft({ ...draft, body: e.target.value })}
                onKeyDown={onKeyDown}
                spellCheck
              />
            )}
            {editorView !== 'write' && (
              <div className="min-h-[50vh] overflow-auto rounded-xl bg-fill p-4 scrollbar-thin" aria-label={t('preview')}>
                {draft.body.trim() ? <Markdown>{draft.body}</Markdown> : <p className="text-sm text-muted">{t('previewEmpty')}</p>}
              </div>
            )}
          </div>
        </div>
      )}

      <ConflictDialog open={conflict !== null} current={conflict} mine={draft ?? { title: '', body: '' }} saving={saving} onChoose={onConflict} onClose={() => setConflict(null)} />
      <PublishDialog open={publishing} onClose={() => setPublishing(false)} channelId={channelId} canvas={canvas} defaultTitle={title} />
      <ConfirmDialog
        open={confirmDiscard}
        onClose={() => setConfirmDiscard(false)}
        onConfirm={() => {
          setConfirmDiscard(false);
          stopEdit();
        }}
        danger
        title={t('discardTitle')}
        description={t('discardDescription')}
        confirmLabel={t('discard')}
      />
    </Shell>
  );
}

function Shell({
  layout,
  title,
  meta,
  actions,
  onClose,
  children,
}: {
  layout: 'panel' | 'page';
  title: string;
  meta?: React.ReactNode;
  actions?: React.ReactNode;
  onClose?: (() => void) | undefined;
  children: React.ReactNode;
}) {
  return (
    <div className={cn('flex min-h-0 flex-1 flex-col', layout === 'page' && 'mx-auto w-full max-w-6xl')}>
      <header className={cn('flex shrink-0 items-center gap-2 border-b border-border-faint', layout === 'panel' ? 'h-14 px-4' : 'px-4 py-3 sm:px-6')}>
        <FileText className="size-4 shrink-0 text-muted" />
        <div className="min-w-0 flex-1">
          <h2 className="truncate text-[15px] font-semibold">{title}</h2>
          {meta}
        </div>
        <div className="flex shrink-0 items-center gap-1">{actions}</div>
        {onClose && (
          <Button variant="ghost" size="icon-sm" aria-label={t('closeDocument')} onClick={onClose}>
            <X className="size-4" />
          </Button>
        )}
      </header>
      <div className="flex min-h-0 flex-1 flex-col overflow-y-auto p-4 scrollbar-thin sm:p-5">{children}</div>
    </div>
  );
}
