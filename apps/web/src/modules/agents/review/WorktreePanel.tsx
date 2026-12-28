import { RefreshCw } from 'lucide-react';
import { isRunActive, optionalErrorMessage, type Id, type RunStatus } from '@hive/contracts';
import { Button, cn, Spinner } from '@/ui';
import { clockTime } from '../format';
import { pageMessages } from '../run/page.messages';
import { useDiffComments, useRunWorktree, type CommentScope } from './comments-api';
import { CommentableDiff, DiffFileList } from './DiffComments';
import { reviewMessages } from './messages';
import { useDiffMode } from './use-diff-mode';

const { t } = reviewMessages;

const baseNote = (base: 'review' | 'turn' | 'head') => t(`wt.base.${base}`);

export function WorktreePanel({ run, className }: { run: { id: Id; status: RunStatus }; className?: string }) {
  const active = isRunActive(run.status);
  const worktree = useRunWorktree(run.id, { live: active });
  const scope: CommentScope = { kind: 'run', runId: run.id };
  const comments = useDiffComments(scope);
  const { mode, picker } = useDiffMode();
  const data = worktree.data;
  const base = data?.base ? baseNote(data.base).replace(' · ', ' ') : '';

  return (
    <section aria-label={pageMessages.t('tab.changes')} className={cn('space-y-3', className)} data-testid="worktree-panel">
      <div className="flex flex-wrap items-center gap-2 text-xs text-muted">
        {active && (
          <span className="inline-flex items-center gap-1.5">
            <Spinner className="size-3.5" /> {t('wt.live')}
          </span>
        )}
        {data && <span className="tabular-nums">{t('wt.checked', { time: clockTime(data.checkedAt) })}</span>}
        <Button variant="ghost" size="icon-sm" aria-label={t('wt.refresh')} title={t('wt.refresh')} loading={worktree.isFetching} onClick={() => void worktree.refetch()}>
          <RefreshCw className="size-3.5" />
        </Button>
        <span className="ml-auto">{picker}</span>
      </div>

      {worktree.isLoading ? (
        <p className="flex items-center gap-2 text-sm text-muted">
          <Spinner className="size-4" /> {t('loadingChanges')}
        </p>
      ) : worktree.isError || !data ? (
        <p role="alert" className="text-sm text-danger">
          {optionalErrorMessage(worktree.error) ?? t('loadFailed')}
        </p>
      ) : !data.available ? (
        <p className="text-sm text-muted">{data.reason}</p>
      ) : data.files.length === 0 ? (
        <p className="text-sm text-muted">{active ? t('wt.noChanges', { base }) : pageMessages.t('changes.none', { base })}</p>
      ) : (
        <div className="grid gap-4 lg:grid-cols-[minmax(12rem,17rem)_minmax(0,1fr)]">
          <DiffFileList files={data.files} truncated={data.truncated} note={data.base ? baseNote(data.base) : ''} />
          <CommentableDiff files={data.files} mode={mode} scope={scope} comments={comments.data ?? []} readOnly={null} />
        </div>
      )}
    </section>
  );
}
