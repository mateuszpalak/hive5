import { useRef } from 'react';
import { CheckCircle2 } from 'lucide-react';
import { isRunActive, type AgentActivityRow, type AgentRunDetails, type RunStatus } from '@hive/contracts';
import { RollingLine, Spinner } from '@/ui';
import { ACTIVITY_NOW_LABEL, activityObject, shortDuration, spanMs } from '../format';
import { runMessages } from '../run.messages';

const { t } = runMessages;

function useWatchedWork(runId: string, active: boolean): boolean {
  const watched = useRef({ runId, active });
  if (watched.current.runId !== runId) watched.current = { runId, active };
  else if (active) watched.current.active = true;
  return watched.current.active;
}

export function RunStatusLine({
  run,
  status,
  rows,
  streaming,
}: {
  run: Pick<AgentRunDetails, 'id' | 'startedAt' | 'finishedAt'>;
  status: RunStatus;
  rows: readonly AgentActivityRow[];
  streaming: boolean;
}) {
  const active = isRunActive(status);
  const watched = useWatchedWork(run.id, active);
  const finished = status === 'succeeded' && watched && run.finishedAt !== null;
  if (!finished && (!active || streaming || status === 'blocked')) return null;

  const step = finished || status !== 'running' ? undefined : rows.findLast((r) => r.status === 'running');
  const verb = step ? ACTIVITY_NOW_LABEL[step.verb] : null;
  const object = step ? activityObject(step) : null;
  const text = finished ? t('page.finished', { time: shortDuration(spanMs(run.startedAt, run.finishedAt)) }) : (verb ?? (status === 'running' ? t('page.working') : t('page.queued')));
  const errors = rows.filter((r) => r.status === 'error').length;
  return (
    <p className="flex min-w-0 items-center gap-2 text-sm text-muted" data-testid="run-status-line">
      {finished ? <CheckCircle2 className="size-4 shrink-0 text-success" aria-hidden /> : <Spinner className="size-4 shrink-0" />}
      <RollingLine id={`${text} ${object ?? ''}`}>
        <span className="font-medium text-ink">{text}</span>
        {object && <span className="font-mono text-xs"> {object}</span>}
        {finished && rows.length > 0 && (
          <span>
            {' · '}
            {t('steps', { count: rows.length })}
            {errors > 0 && ` · ${t('errors', { count: errors })}`}
          </span>
        )}
      </RollingLine>
    </p>
  );
}
