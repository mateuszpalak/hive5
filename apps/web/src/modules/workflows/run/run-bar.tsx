import type { ReactNode } from 'react';
import { Link } from '@tanstack/react-router';
import { ArrowLeft } from 'lucide-react';
import { Badge, cn } from '@/ui';
import { AUTHORITY_TEXT, provenanceView } from '../gate-logic';
import { LongFlowChip } from '../LongFlowSettings';
import { formatDateTime, formatDuration } from '../meta';
import { workflowsMessages } from '../messages';
import type { Catalog, RunDetail } from '../types';
import { runMessages } from './run-messages';

const { t: tr } = workflowsMessages;
const { t: rt } = runMessages;

export function RunBar({ detail, status, actions }: { detail: RunDetail; status: ReactNode; actions: ReactNode }) {
  const { run } = detail;
  const crumb = 'truncate text-muted transition-colors hover:text-ink';
  return (
    <div className="flex min-h-11 shrink-0 flex-wrap items-center gap-x-2.5 gap-y-1.5 border-b border-line px-4 py-1.5 sm:px-5">
      <Link
        to="/workflows"
        search={{ tab: 'runs' } as never}
        aria-label={tr('backToRuns')}
        title={tr('backToRuns')}
        className="grid size-control-sm shrink-0 place-items-center rounded-sm text-muted transition-colors hover:bg-selected hover:text-ink focus-visible:outline-2 focus-visible:outline-honey"
      >
        <ArrowLeft className="size-4" aria-hidden />
      </Link>
      <h1 className="flex min-w-0 flex-1 basis-48 items-center gap-2 text-sm font-normal">
        {detail.workflow ? (
          <Link to="/workflows/$workflowId" params={{ workflowId: detail.workflow.id }} className={crumb}>
            {run.workflowName}
          </Link>
        ) : (
          <span className="truncate text-muted">{run.workflowName}</span>
        )}
        <span className="shrink-0 font-mono text-xs text-subtle">v{run.workflowVersion}</span>
        <span className="shrink-0 text-subtle" aria-hidden>
          /
        </span>
        <span className="shrink-0 font-medium text-ink">{rt('runNumber', { id: run.id.slice(0, 8) })}</span>
      </h1>
      <div className="flex shrink-0 flex-wrap items-center gap-2">
        {status}
        {actions}
      </div>
    </div>
  );
}

function Fact({ label, children, className }: { label: string; children: ReactNode; className?: string }) {
  return (
    <span className={cn('inline-flex h-6 max-w-full items-center gap-1.5 rounded-sm border border-line bg-bg px-2 text-small', className)}>
      <span className="shrink-0 text-subtle">{label}</span>
      <span className="truncate text-ink">{children}</span>
    </span>
  );
}

export function RunFacts({ detail, catalog }: { detail: RunDetail; catalog: Catalog | undefined }) {
  const { run } = detail;
  const p = run.provenance;
  const actor = p?.actorId ? (catalog?.members.find((m) => m.id === p.actorId)?.name ?? catalog?.agents.find((a) => a.id === p.actorId)?.name) : undefined;
  const v = provenanceView(p, { actor });
  const task = run.context['task'] as { title?: string; number?: number } | undefined;
  return (
    <div aria-label={rt('facts')} role="group" className="pointer-events-none flex flex-wrap gap-1.5 [&>*]:pointer-events-auto">
      <Fact label={rt('startedBy')}>
        <span title={v.trusted ? AUTHORITY_TEXT.trusted : AUTHORITY_TEXT.untrusted}>{v.detail ? `${v.label} · ${v.detail}` : v.label}</span>
      </Fact>
      {!v.trusted && <Badge tone="warning">{tr('withoutOwnerPermissions')}</Badge>}
      <Fact label={rt('started')}>
        <span className="font-mono text-xs">{formatDateTime(run.startedAt)}</span>
      </Fact>
      <Fact label={rt('elapsed')}>
        <span className="font-mono text-xs">{formatDuration(run.startedAt, run.finishedAt)}</span>
      </Fact>
      {task?.title && <Fact label={rt('task')}>{`${task.number ? `#${task.number} ` : ''}${task.title}`}</Fact>}
      {run.longFlow && <LongFlowChip />}
    </div>
  );
}
