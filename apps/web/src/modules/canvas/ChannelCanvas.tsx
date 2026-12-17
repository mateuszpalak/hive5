import { useState, type KeyboardEvent, type ReactNode } from 'react';
import { Link } from '@tanstack/react-router';
import { ArrowLeft, BookOpenCheck, FileText, History, Pencil, Save } from 'lucide-react';
import { CANVAS_CONFLICT_CODE, CANVAS_MAX_BYTES, type CanvasConflictDetails, type CanvasDocument, type Id, errorMessage, optionalErrorMessage } from '@hive/contracts';
import { ApiError, useWsTopic } from '@/shell';
import { Badge, Button, buttonClass, ConfirmDialog, EmptyState, Markdown, shortcutTooltip, Spinner, cn, toast } from '@/ui';
import { canvasApi, useActorName, useCanvas, useStoreCanvas } from './api';
import { CanvasEditor, type EditorView } from './CanvasEditor';
import { CanvasFrame } from './CanvasFrame';
import { ConflictDialog, type ConflictChoice } from './ConflictDialog';
import { draftBytes, draftFrom, isDirty, mergeDraft, type Draft } from './draft';
import { formatDateTime, pluralConflicts, timeAgo } from './format';
import { HistoryAside } from './HistoryAside';
import { HistoryView } from './HistoryView';
import { hasConflictMarkers } from './merge';
import { PublishDialog } from './PublishDialog';
import { canvasMessages } from './messages';

export { draftFrom, isDirty, mergeDraft, type Draft } from './draft';

const { t } = canvasMessages;

type Mode = 'view' | 'edit' | 'history';
type Layout = 'panel' | 'page';

function PageStrip({ channelId, canvas, mode }: { channelId: Id; canvas: CanvasDocument; mode: Mode }) {
  return (
    <>
      <Link
        to="/chat/$channelId"
        params={{ channelId }}
        className="inline-flex items-center gap-1 rounded-xs text-muted hover:text-ink focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
      >
        <ArrowLeft className="size-3.5" aria-hidden /> {t('backToChannel')}
      </Link>
      <span className="flex-1" />
      <Badge tone="tag">{t('previewChip')}</Badge>
      {mode === 'view' && <PublishedInfo canvas={canvas} />}
    </>
  );
}

function PublishedInfo({ canvas }: { canvas: CanvasDocument }) {
  if (!canvas.publishedDocId) return null;
  const stale = canvas.publishedAt !== null && canvas.updatedAt > canvas.publishedAt;
  return (
    <span className="flex flex-wrap items-center gap-x-1.5 text-small text-muted">
      <BookOpenCheck className="size-3.5" aria-hidden />
      {t('inKnowledge')} ·
      <Link to="/knowledge/doc/$docId" params={{ docId: canvas.publishedDocId }} className="text-ink underline-offset-2 hover:underline">
        {t('openPublished')}
      </Link>
      {stale && <span>{t('changedSincePublish')}</span>}
    </span>
  );
}

interface ViewActionsProps {
  canvas: CanvasDocument;
  canWrite: boolean;
  mode: Mode;
  layout: Layout;
  onHistory: () => void;
  onPublish: () => void;
  onEdit: () => void;
}

function ViewActions({ canvas, canWrite, mode, layout, onHistory, onPublish, onEdit }: ViewActionsProps) {
  const page = layout === 'page';
  const quiet = page ? 'secondary' : 'ghost';
  const size = page ? 'md' : 'sm';
  return (
    <>
      <Button
        variant={mode === 'history' ? 'secondary' : quiet}
        size={size}
        icon={<History className="size-4" />}
        aria-pressed={mode === 'history'}
        onClick={onHistory}
        disabled={canvas.revision === 0}
      >
        <span className={cn(!page && 'sr-only')}>{t('history')}</span>
      </Button>
      <Button variant={quiet} size={size} icon={<BookOpenCheck className="size-4" />} onClick={onPublish} disabled={!canvas.body.trim()} title={t('publish')}>
        <span className={cn(!page && 'sr-only')}>{canvas.publishedDocId ? t('updatePublished') : t('publish')}</span>
      </Button>
      {canWrite && (
        <Button variant="primary" size={size} icon={<Pencil className="size-4" />} onClick={onEdit}>
          {t('edit')}
        </Button>
      )}
    </>
  );
}

function DocumentView({ canvas, layout, canWrite, meta, onEdit }: { canvas: CanvasDocument; layout: Layout; canWrite: boolean; meta: ReactNode; onEdit: () => void }) {
  if (!canvas.body.trim())
    return (
      <EmptyState
        icon={<FileText />}
        title={t('emptyTitle')}
        description={t('emptyHint')}
        action={
          canWrite ? (
            <Button variant="primary" icon={<Pencil className="size-4" />} onClick={onEdit}>
              {t('startWriting')}
            </Button>
          ) : undefined
        }
      />
    );
  return (
    <article className="min-w-0">
      {layout === 'page' ? (
        <div className="mb-6">
          {canvas.title && <h1 className="text-2xl break-words">{canvas.title}</h1>}
          <div className="mt-1.5">{meta}</div>
        </div>
      ) : (
        canvas.publishedDocId && (
          <div className="mb-3">
            <PublishedInfo canvas={canvas} />
          </div>
        )
      )}
      <div className="[&_h2]:text-[15px] [&_h2]:leading-6">
        <Markdown>{canvas.body}</Markdown>
      </div>
    </article>
  );
}

export function ChannelCanvas({ channelId, channelName, layout, onClose }: { channelId: Id; channelName?: string; layout: Layout; onClose?: () => void }) {
  const q = useCanvas(channelId);
  const store = useStoreCanvas(channelId);
  const actorName = useActorName();
  const [mode, setMode] = useState<Mode>('view');
  const [historyAt, setHistoryAt] = useState<number | null>(null);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [editorView, setEditorView] = useState<EditorView>(layout === 'page' ? 'split' : 'write');
  const [conflict, setConflict] = useState<CanvasDocument | null>(null);
  const [saving, setSaving] = useState(false);
  const [publishing, setPublishing] = useState(false);
  const [confirmDiscard, setConfirmDiscard] = useState(false);
  useWsTopic(`channel:${channelId}`);

  const canvas = q.data?.canvas;
  const canWrite = q.data?.canWrite ?? false;
  const frameTitle = channelName ? t('documentOf', { channel: channelName }) : t('channelDocument');
  const page = layout === 'page';

  if (q.isLoading || q.isError || !canvas) {
    const err = q.error;
    const disabled = err instanceof ApiError && (err.code === 'feature_disabled' || err.code === 'module_off');
    return (
      <CanvasFrame layout={layout} onClose={onClose} title={t('channelDocument')}>
        {q.isLoading ? (
          <Spinner className="mx-auto my-10 size-5" />
        ) : (
          <EmptyState
            icon={<FileText />}
            title={disabled ? t('error.disabled') : t('error.load')}
            description={disabled ? t('error.disabledHint') : optionalErrorMessage(err)}
            action={
              page ? (
                <Link to="/chat/$channelId" params={{ channelId }} className={buttonClass({ variant: 'primary' })}>
                  {t('backToChannel')}
                </Link>
              ) : undefined
            }
          />
        )}
      </CanvasFrame>
    );
  }

  const title = canvas.title || frameTitle;
  const remoteNewer = draft !== null && canvas.revision > draft.baseRevision;
  const tooLarge = draft !== null && draftBytes(draft) > CANVAS_MAX_BYTES;
  const markers = draft !== null && hasConflictMarkers(draft.body);

  const startEdit = () => {
    setDraft(draftFrom(canvas));
    setMode('edit');
  };
  const stopEdit = () => {
    setDraft(null);
    setMode('view');
  };
  const cancelEdit = () => (draft && isDirty(draft) ? setConfirmDiscard(true) : stopEdit());
  const openHistory = (revision: number | null) => {
    setHistoryAt(revision);
    setMode('history');
  };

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
      } else toast.error(t('saveFailed'), { description: errorMessage(err) });
    } finally {
      setSaving(false);
    }
  };

  const merge = (current: CanvasDocument) => {
    if (!draft) return;
    const { draft: next, conflicts } = mergeDraft(draft, current);
    setDraft(next);
    setConflict(null);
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

  const editingMeta =
    draft === null
      ? null
      : draft.baseRevision === 0
        ? t('editingNew')
        : `${t('editingRevision', { revision: draft.baseRevision })}${remoteNewer ? t('alreadySaved', { revision: canvas.revision }) : ''}`;
  const meta = (
    <p className="truncate text-xs text-muted" title={canvas.revision ? formatDateTime(canvas.updatedAt) : undefined}>
      {editingMeta ?? (canvas.revision === 0 ? t('stillEmpty') : t('revisionMeta', { revision: canvas.revision, author: actorName(canvas.updatedBy), ago: timeAgo(canvas.updatedAt) }))}
    </p>
  );

  const actions =
    mode === 'edit' && draft ? (
      <>
        <Button variant={page ? 'secondary' : 'ghost'} size={page ? 'md' : 'sm'} onClick={cancelEdit} disabled={saving}>
          {t('cancel')}
        </Button>
        <Button
          variant="primary"
          size={page ? 'md' : 'sm'}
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
      <ViewActions
        canvas={canvas}
        canWrite={canWrite}
        mode={mode}
        layout={layout}
        onHistory={() => (mode === 'history' ? setMode('view') : openHistory(null))}
        onPublish={() => setPublishing(true)}
        onEdit={startEdit}
      />
    );

  return (
    <CanvasFrame
      layout={layout}
      onClose={mode === 'edit' ? undefined : onClose}
      title={mode === 'edit' ? t('editing') : page ? frameTitle : title}
      meta={page && mode === 'view' ? undefined : meta}
      actions={actions}
      strip={<PageStrip channelId={channelId} canvas={canvas} mode={mode} />}
      aside={page && mode === 'view' && canvas.revision > 0 ? <HistoryAside channelId={channelId} canvas={canvas} onOpen={openHistory} /> : undefined}
      narrow={mode === 'view'}
      trail={[channelName ? { label: `# ${channelName}`, to: '/chat/$channelId', params: { channelId } } : t('channelDocument'), mode === 'edit' ? t('editing') : t('crumb')]}
    >
      {mode === 'history' && <HistoryView key={historyAt ?? 'latest'} channelId={channelId} canvas={canvas} canWrite={canWrite} compact={!page} initialRevision={historyAt} />}

      {mode === 'view' && <DocumentView canvas={canvas} layout={layout} canWrite={canWrite} meta={meta} onEdit={startEdit} />}

      {mode === 'edit' && draft && (
        <CanvasEditor
          draft={draft}
          canvas={canvas}
          layout={layout}
          view={editorView}
          onView={setEditorView}
          onChange={setDraft}
          onKeyDown={onKeyDown}
          onMerge={() => merge(canvas)}
          remoteNewer={remoteNewer}
          remoteNote={t('remoteNewer', { revision: canvas.revision, author: actorName(canvas.updatedBy), ago: timeAgo(canvas.updatedAt) })}
          markers={markers}
          tooLarge={tooLarge}
        />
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
    </CanvasFrame>
  );
}
