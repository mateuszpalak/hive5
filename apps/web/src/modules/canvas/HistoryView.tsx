import { useState } from 'react';
import { Bot, History, RotateCcw } from 'lucide-react';
import { CANVAS_CONFLICT_CODE, type CanvasDocument, type CanvasRevisionSummary, type Id } from '@hive/contracts';
import { ApiError } from '@/shell';
import { Avatar, Badge, Button, ConfirmDialog, ListEmpty, ListGroup, ListRow, Markdown, Spinner, Tabs, cn, toast } from '@/ui';
import { canvasApi, useActor, useRevision, useRevisions, useStoreCanvas, type ActorInfo } from './api';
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
  const actor = useActor();

  const list = revisions.data ?? [];
  const current = list.find((r) => r.revision === (selected ?? canvas.revision)) ?? list[0] ?? null;
  const previous = current ? (list.find((r) => r.revision < current.revision)?.revision ?? (current.revision === 1 ? 0 : current.revision - 1)) : null;
  const after = useRevision(channelId, current?.revision ?? null);
  const before = useRevision(channelId, previous);

  if (revisions.isLoading) return <Spinner className="mx-auto my-10 size-5" />;
  if (!current)
    return (
      <ListEmpty icon={<History />}>
        <span className="block font-medium text-fg">{t('history.empty')}</span>
        {t('history.emptyHint')}
      </ListEmpty>
    );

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
    <div className={cn('flex min-h-0 flex-1 gap-4', compact ? 'flex-col' : 'flex-col md:flex-row md:items-start')}>
      {/* docs/DESIGN.md "Grouped lists": the versions are one grouped list, the selected one `bg-selected` */}
      <ListGroup aria-label={t('history.versions')} className={cn('shrink-0 overflow-y-auto scrollbar-thin', compact ? 'max-h-52' : 'max-h-64 md:max-h-[70vh] md:w-72')}>
        {list.map((r) => (
          <RevisionRow key={r.revision} r={r} active={r.revision === current.revision} isCurrent={r.revision === canvas.revision} author={actor(r.author)} onClick={() => setSelected(r.revision)} />
        ))}
      </ListGroup>
      <section className="@container min-w-0 flex-1 space-y-3">
        {/* one row of compact controls (docs/DESIGN.md "Forms", editors): the version and its chips, the view, Restore rightmost */}
        <div className="flex min-h-control-md flex-wrap items-center gap-2">
          <h3 className="text-sm font-semibold">{t('history.version', { revision: current.revision })}</h3>
          {current.revision === canvas.revision && <Badge tone="success">{t('history.current')}</Badge>}
          {current.restoredFrom && <Badge>{t('history.restoredFrom', { revision: current.restoredFrom })}</Badge>}
          <div className="ml-auto flex items-center gap-2">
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
              <Button size="sm" variant="outline" icon={<RotateCcw className="size-4" />} title={t('history.restore')} onClick={() => setConfirm(true)}>
                <span className="@max-xs:sr-only">{t('history.restore')}</span>
              </Button>
            )}
          </div>
        </div>
        {after.isLoading || before.isLoading ? (
          <Spinner className="mx-auto my-6 size-5" />
        ) : !after.data ? (
          <p className="text-sm text-muted">{t('history.gone')}</p>
        ) : view === 'diff' ? (
          <>
            <div className="space-y-1 text-xs text-muted">
              <p>{previous ? t('history.against', { revision: previous }) : t('history.againstEmpty')}</p>
              {before.data && before.data.title !== after.data.title && (
                <p>
                  {t('titleChange')} <span className="text-danger line-through">{before.data.title || t('untitled')}</span> → <span className="text-success">{after.data.title || t('untitled')}</span>
                </p>
              )}
            </div>
            <DiffView before={before.data?.body ?? ''} after={after.data.body} />
          </>
        ) : (
          <div className="rounded-xl bg-fill p-4">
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

function ActorAvatar({ actor }: { actor: ActorInfo }) {
  if (actor.kind === 'system')
    return (
      <span className="card-quiet-icon" aria-hidden>
        <Bot />
      </span>
    );
  return <Avatar name={actor.avatarName} src={actor.src} slug={actor.slug} kind={actor.kind} size="sm" />;
}

function RevisionRow({ r, active, isCurrent, author, onClick }: { r: CanvasRevisionSummary; active: boolean; isCurrent: boolean; author: ActorInfo; onClick: () => void }) {
  return (
    <ListRow
      leading={<ActorAvatar actor={author} />}
      title={t('history.version', { revision: r.revision })}
      titleExtra={isCurrent ? <span>{t('history.currentSuffix')}</span> : undefined}
      description={`${author.name} · ${formatSize(r.size)}`}
      meta={
        <time dateTime={r.createdAt} title={formatDateTime(r.createdAt)}>
          {timeAgo(r.createdAt)}
        </time>
      }
      selected={active}
      onClick={onClick}
    />
  );
}
