import { useState } from 'react';
import { History, RotateCcw } from 'lucide-react';
import { CANVAS_CONFLICT_CODE, type CanvasDocument, type CanvasRevisionSummary, type Id } from '@hive/contracts';
import { ApiError } from '@/shell';
import { Badge, Button, ConfirmDialog, EmptyState, Markdown, Spinner, Tabs, cn, toast } from '@/ui';
import { canvasApi, useActorName, useRevision, useRevisions, useStoreCanvas } from './api';
import { DiffView } from './DiffView';
import { formatDateTime, formatSize, timeAgo } from './format';
import { canvasMessages } from './messages';

const { t } = canvasMessages;

type View = 'diff' | 'preview';

/** Revision history: list, diff with the previous revision, preview and restore. */
export function HistoryView({ channelId, canvas, canWrite, compact }: { channelId: Id; canvas: CanvasDocument; canWrite: boolean; compact?: boolean }) {
  const revisions = useRevisions(channelId);
  const [selected, setSelected] = useState<number | null>(null);
  const [view, setView] = useState<View>('diff');
  const [confirm, setConfirm] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const store = useStoreCanvas(channelId);
  const actorName = useActorName();

  const list = revisions.data ?? [];
  const current = list.find((r) => r.revision === (selected ?? canvas.revision)) ?? list[0] ?? null;
  const previous = current ? (list.find((r) => r.revision < current.revision)?.revision ?? (current.revision === 1 ? 0 : current.revision - 1)) : null;
  const after = useRevision(channelId, current?.revision ?? null);
  const before = useRevision(channelId, previous);

  if (revisions.isLoading) return <Spinner className="mx-auto my-10 size-5" />;
  if (!current) return <EmptyState icon={<History />} title={t('history.empty')} description={t('history.emptyHint')} />;

  const restore = async () => {
    setRestoring(true);
    try {
      const next = await canvasApi.restore(channelId, { revision: current.revision, expectedRevision: canvas.revision });
      store(next);
      setSelected(next.revision);
      setConfirm(false);
      toast.success(t('history.restored', { revision: current.revision }), { description: t('history.restoredAs', { revision: next.revision }) });
    } catch (err) {
      setConfirm(false);
      if (err instanceof ApiError && err.code === CANVAS_CONFLICT_CODE) {
        const details = err.details as { current?: CanvasDocument } | undefined;
        if (details?.current) store(details.current);
        toast.error(t('history.changed'), { description: t('history.changedHint') });
      } else toast.error(t('history.restoreFailed'), { description: (err as Error).message });
    } finally {
      setRestoring(false);
    }
  };

  return (
    <div className={cn('flex min-h-0 flex-1 gap-4', compact ? 'flex-col' : 'flex-col md:flex-row')}>
      <ol className={cn('shrink-0 space-y-1 overflow-y-auto scrollbar-thin', compact ? 'max-h-48' : 'md:max-h-none md:w-64')} aria-label={t('history.versions')}>
        {list.map((r) => (
          <li key={r.revision}>
            <RevisionItem r={r} active={r.revision === current.revision} isCurrent={r.revision === canvas.revision} author={actorName(r.author)} onClick={() => setSelected(r.revision)} />
          </li>
        ))}
      </ol>
      <section className="min-w-0 flex-1 space-y-3">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="text-sm font-semibold">{t('history.version', { revision: current.revision })}</h3>
          {current.revision === canvas.revision && <Badge tone="success">{t('history.current')}</Badge>}
          {current.restoredFrom && <Badge>{t('history.restoredFrom', { revision: current.restoredFrom })}</Badge>}
          <div className="flex-1" />
          <Tabs
            variant="pill"
            items={[
              { id: 'diff', label: t('history.diff') },
              { id: 'preview', label: t('preview') },
            ]}
            value={view}
            onChange={setView}
          />
          {canWrite && current.revision !== canvas.revision && (
            <Button size="sm" variant="outline" icon={<RotateCcw className="size-4" />} onClick={() => setConfirm(true)}>
              {t('history.restore')}
            </Button>
          )}
        </div>
        {after.isLoading || before.isLoading ? (
          <Spinner className="mx-auto my-6 size-5" />
        ) : !after.data ? (
          <p className="text-sm text-muted">{t('history.gone')}</p>
        ) : view === 'diff' ? (
          <>
            <p className="text-xs text-muted">{previous ? t('history.against', { revision: previous }) : t('history.againstEmpty')}</p>
            {before.data && before.data.title !== after.data.title && (
              <p className="text-sm">
                {t('titleChange')} <span className="text-danger line-through">{before.data.title || t('untitled')}</span> → <span className="text-success">{after.data.title || t('untitled')}</span>
              </p>
            )}
            <DiffView before={before.data?.body ?? ''} after={after.data.body} />
          </>
        ) : (
          <div className="rounded-xl border border-border bg-surface p-4">
            {after.data.title && <h3 className="mb-2 text-lg font-semibold">{after.data.title}</h3>}
            <Markdown>{after.data.body || t('history.emptyDocument')}</Markdown>
          </div>
        )}
      </section>
      <ConfirmDialog
        open={confirm}
        onClose={() => setConfirm(false)}
        onConfirm={() => void restore()}
        loading={restoring}
        title={t('history.restoreTitle', { revision: current.revision })}
        description={t('history.restoreDescription')}
        confirmLabel={t('history.restore')}
      />
    </div>
  );
}

function RevisionItem({ r, active, isCurrent, author, onClick }: { r: CanvasRevisionSummary; active: boolean; isCurrent: boolean; author: string; onClick: () => void }) {
  return (
    <button
      type="button"
      onClick={onClick}
      aria-current={active}
      className={cn('flex w-full flex-col gap-0.5 rounded-lg border px-3 py-2 text-left transition-colors', active ? 'border-accent bg-accent-soft' : 'border-transparent hover:bg-surface-2')}
    >
      <span className="flex items-center gap-2 text-sm font-medium">
        {t('history.version', { revision: r.revision })}
        {isCurrent && <span className="text-xs font-normal text-success">{t('history.currentSuffix')}</span>}
      </span>
      <span className="text-xs text-muted" title={formatDateTime(r.createdAt)}>
        {author} · {timeAgo(r.createdAt)} · {formatSize(r.size)}
      </span>
    </button>
  );
}
