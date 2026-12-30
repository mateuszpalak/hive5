import type { ReactNode } from 'react';
import { Link } from '@tanstack/react-router';
import { PageBar, useBreadcrumbTail, useSession } from '@/shell';
import { Badge } from '@/ui';
import { AUTHORITY_TEXT, provenanceView } from '../gate-logic';
import { LongFlowChip } from '../LongFlowSettings';
import { formatDateTime, formatDuration } from '../meta';
import { workflowsMessages } from '../messages';
import type { Catalog, RunDetail } from '../types';
import { runMessages } from './run-messages';
import { runPayerFact } from './run-payer';

const { t: tr } = workflowsMessages;
const { t: rt } = runMessages;

export function RunBar({ detail, status, actions }: { detail: RunDetail; status: ReactNode; actions: ReactNode }) {
  const { run } = detail;
  const runLabel = rt('runNumber', { id: run.id.slice(0, 8) });
  useBreadcrumbTail(detail.workflow ? { label: run.workflowName, to: '/workflows/$workflowId', params: { workflowId: detail.workflow.id } } : run.workflowName, runLabel);
  return (
    <PageBar
      title={`${run.workflowName} / ${runLabel}`}
      back={{ to: '/workflows', search: { tab: 'runs' }, label: tr('backToRuns') }}
      status={
        <>
          <span className="shrink-0 font-mono text-xs text-subtle">v{run.workflowVersion}</span>
          {status}
        </>
      }
      actions={actions}
    />
  );
}

function Fact({ label, children }: { label?: string; children: ReactNode }) {
  return (
    <span className="max-w-full min-w-0 truncate not-last:after:mx-1.5 not-last:after:text-subtle not-last:after:content-['·']">
      {label && <span>{label} </span>}
      {children}
    </span>
  );
}

export function RunFacts({ detail, catalog }: { detail: RunDetail; catalog: Catalog | undefined }) {
  const { run } = detail;
  const p = run.provenance;
  const actor = p?.actorId ? (catalog?.members.find((m) => m.id === p.actorId)?.name ?? catalog?.agents.find((a) => a.id === p.actorId)?.name) : undefined;
  const v = provenanceView(p, { actor });
  const task = run.context['task'] as { id?: string; title?: string; number?: number } | undefined;
  const taskLabel = task?.title && `${task.number ? `#${task.number} ` : ''}${task.title}`;
  const pays = runPayerFact(run, catalog, useSession().user.id);
  const starter = p?.kind === 'user' && v.detail ? v.detail : v.detail ? `${v.label} · ${v.detail}` : v.label;
  return (
    <div aria-label={rt('facts')} role="group" className="flex flex-wrap items-center gap-y-1 text-small text-muted">
      <Fact label={rt('startedBy')}>
        <span title={v.trusted ? AUTHORITY_TEXT.trusted : AUTHORITY_TEXT.untrusted}>{starter}</span>
      </Fact>
      {pays && !pays.mine && (
        <Fact label={rt('pays')}>
          <span className="text-ink" title={pays.title}>
            {pays.text}
          </span>
        </Fact>
      )}
      <Fact label={rt('elapsed')}>
        <span title={`${rt('started')}: ${formatDateTime(run.startedAt)}`}>{formatDuration(run.startedAt, run.finishedAt)}</span>
      </Fact>
      {taskLabel && (
        <Fact label={rt('task')}>
          {task?.id ? (
            <Link to="/tasks/$taskId" params={{ taskId: task.id }} className="text-ink hover:underline pointer-coarse:inline-flex pointer-coarse:min-h-touch pointer-coarse:items-center">
              {taskLabel}
            </Link>
          ) : (
            taskLabel
          )}
        </Fact>
      )}
      {(!v.trusted || run.longFlow) && (
        <span className="inline-flex flex-wrap gap-1.5">
          {!v.trusted && <Badge tone="warning">{tr('withoutOwnerPermissions')}</Badge>}
          {run.longFlow && <LongFlowChip />}
        </span>
      )}
    </div>
  );
}
