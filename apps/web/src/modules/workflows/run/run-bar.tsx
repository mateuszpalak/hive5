import type { ReactNode } from 'react';
import { PageBar, useBreadcrumbTail, useSession } from '@/shell';
import { Badge, cn } from '@/ui';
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
  const pays = runPayerFact(run, catalog, useSession().user.id);
  return (
    <div aria-label={rt('facts')} role="group" className="pointer-events-none flex flex-wrap gap-1.5 [&>*]:pointer-events-auto">
      <Fact label={rt('startedBy')}>
        <span title={v.trusted ? AUTHORITY_TEXT.trusted : AUTHORITY_TEXT.untrusted}>{v.detail ? `${v.label} · ${v.detail}` : v.label}</span>
      </Fact>
      {!v.trusted && <Badge tone="warning">{tr('withoutOwnerPermissions')}</Badge>}
      {pays && (
        <Fact label={rt('pays')}>
          <span title={pays.title}>{pays.text}</span>
        </Fact>
      )}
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
