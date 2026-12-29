import { useEffect } from 'react';
import { Link } from '@tanstack/react-router';
import type { TaskProgress, TaskWaitingItem } from '@hive/contracts';
import type { TaskTopSlotProps } from '@/shell';
import { Badge, Button, buttonClass } from '@/ui';
import { useTaskProgress } from './api';
import { taskStageMessages } from './messages';
import { StageChip } from './StageChip';
import { StageStrip } from './StageStrip';

const { t } = taskStageMessages;

const MAX_ROWS = 3;

function kindText({ kind, agentRunId }: TaskWaitingItem): string {
  return kind ? t(`waiting.${kind}`) : agentRunId ? t('waiting.agent') : t('waiting.workflow');
}

function OpenLink({ item }: { item: TaskWaitingItem }) {
  const className = buttonClass({ size: 'sm' });
  const text = item.mine ? t('openAndDecide') : t('open');
  if (item.agentRunId) {
    return (
      <Link to="/agents/runs/$runId" params={{ runId: item.agentRunId }} className={className}>
        {text}
      </Link>
    );
  }
  return (
    <Link to="/workflows/runs/$runId" params={{ runId: item.workflowRunId ?? '' }} search={item.nodeId ? { gate: item.nodeId } : {}} className={className}>
      {text}
    </Link>
  );
}

function WaitingRow({ item }: { item: TaskWaitingItem }) {
  return (
    <li className="flex items-center gap-2 rounded-md border border-line px-2.5 py-2" data-testid="task-waiting">
      <div className="min-w-0 flex-1 space-y-1">
        <Badge tone="waiting">{item.mine ? t('waitingForYou') : t('waitingForPerson')}</Badge>
        <p className="line-clamp-2 text-sm break-words text-ink">{item.title ?? kindText(item)}</p>
        {item.title && <p className="text-xs text-muted">{kindText(item)}</p>}
      </div>
      <OpenLink item={item} />
    </li>
  );
}

const shownRows = (progress: TaskProgress | null | undefined) => (progress?.waiting ?? []).slice(0, MAX_ROWS);

export function TaskProgressTop({ taskId, onWaitingShown, onRunShown }: TaskTopSlotProps) {
  const q = useTaskProgress(taskId);
  const progress = q.data;
  useEffect(() => {
    if (q.isPending) return;
    onWaitingShown?.(shownRows(progress).flatMap((item) => item.workflowRunId ?? []));
    onRunShown?.(progress?.stages.length ? progress.run.id : null);
  }, [q.isPending, progress, onWaitingShown, onRunShown]);
  if (q.isError && !progress) {
    return (
      <p className="flex flex-wrap items-center gap-2 text-sm text-muted">
        {t('loadFailed')}
        <Button size="sm" variant="ghost" loading={q.isFetching} onClick={() => void q.refetch()}>
          {t('retry')}
        </Button>
      </p>
    );
  }
  if (!progress) return null;
  const { run, stages, current, waiting } = progress;
  const rows = shownRows(progress);
  const rest = waiting.length - rows.length;
  const waitIsAbove = current?.state === 'waiting' && rows.some((item) => item.workflowRunId === run.id);
  return (
    <>
      {waiting.length > 0 && (
        <ul className="space-y-1.5">
          {rows.map((item) => (
            <WaitingRow key={item.key} item={item} />
          ))}
          {rest > 0 && <li className="text-xs text-muted">{t('more', { count: rest })}</li>}
        </ul>
      )}
      {stages.length > 0 && (
        <section className="space-y-2.5" aria-label={t('stages')}>
          <div className="flex min-w-0 items-center gap-2">
            <Link to="/workflows/runs/$runId" params={{ runId: run.id }} className="inline-flex min-h-control-sm min-w-0 flex-1 items-center text-sm text-muted hover:text-ink hover:underline">
              <span className="truncate">{run.workflowName}</span>
            </Link>
            {current && !waitIsAbove && <StageChip current={current} />}
          </div>
          <StageStrip stages={stages} />
        </section>
      )}
    </>
  );
}
