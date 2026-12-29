import { useState } from 'react';
import { XCircle } from 'lucide-react';
import type { WorkflowNode } from '@hive/contracts';
import { ModelChip, useProviderNames } from '@/shell';
import { Badge, cn, pillClass } from '@/ui';
import { deviceHoldOf } from '../graph-utils';
import { formatDateTime, formatDuration, NODE_KIND_META, STEP_STATUS_META, stepStatusMeta } from '../meta';
import { workflowsMessages } from '../messages';
import type { Catalog, RunDetail, RunStep } from '../types';
import { withSettingsLinks } from './run-header';
import { runMessages } from './run-messages';
import { StepActions } from './StepActions';
import { StepTechnicalDetails, StepResult } from './StepOutput';

const { t: tr } = workflowsMessages;
const { t: rt } = runMessages;

export function StepError({ error }: { error: string }) {
  return (
    <p className="flex items-start gap-1.5 text-sm text-ink">
      <XCircle className="mt-0.5 size-4 shrink-0 text-danger" aria-hidden />
      <span className="min-w-0 break-words">{withSettingsLinks(error)}</span>
    </p>
  );
}

function StepHeading({ node, step, title }: { node: WorkflowNode; step: RunStep | undefined; title: string }) {
  const meta = NODE_KIND_META[node.kind];
  const Icon = meta.icon;
  const status = step ? stepStatusMeta(step.status, deviceHoldOf(step).deviceHold) : STEP_STATUS_META.pending;
  return (
    <header className="flex items-start gap-3">
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-1.5 text-xs font-medium text-subtle">
          <Icon className="size-3.5" aria-hidden />
          {node.kind === 'approval' ? rt('gateLabel') : meta.label}
        </div>
        <h2 className="mt-1 text-lg font-semibold break-words">{title}</h2>
      </div>
      <Badge tone={status.tone}>{status.label}</Badge>
    </header>
  );
}

function StepFacts({ step, withDuration }: { step: RunStep; withDuration: boolean }) {
  const names = useProviderNames();
  const provider = step.output?.['provider'];
  const model = step.output?.['model'];
  return (
    <dl className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted">
      <div className="flex gap-1.5">
        <dt className="text-subtle">{tr('start2')}</dt>
        <dd>{formatDateTime(step.startedAt)}</dd>
      </div>
      {withDuration && (
        <div className="flex gap-1.5">
          <dt className="text-subtle">{tr('time')}</dt>
          <dd>{formatDuration(step.startedAt, step.finishedAt)}</dd>
        </div>
      )}
      {step.nodeKind === 'agent' && typeof provider === 'string' && (
        <div>
          <dt className="sr-only">{tr('stepRunModel')}</dt>
          <dd>
            <ModelChip provider={provider} model={typeof model === 'string' ? model : null} names={names} />
          </dd>
        </div>
      )}
    </dl>
  );
}

function AttemptPills({ attempts, shown, onShow }: { attempts: RunStep[]; shown: RunStep; onShow: (attempt: number) => void }) {
  if (attempts.length < 2) return null;
  return (
    <div className="flex flex-wrap items-center gap-1.5 text-xs">
      <span className="text-muted">{tr('attempts')}</span>
      {attempts.map((a) => (
        <button key={a.id} type="button" aria-pressed={a.id === shown.id} onClick={() => onShow(a.attempt)} className={pillClass(a.id === shown.id)}>
          #{a.attempt} <span className={cn('inline-block size-1.5 rounded-full', STEP_STATUS_META[a.status].dot)} />
          <span className="sr-only">{STEP_STATUS_META[a.status].label}</span>
        </button>
      ))}
    </div>
  );
}

interface StepDetailsProps {
  detail: RunDetail;
  nodeId: string;
  catalog: Catalog | undefined;
  heading?: boolean;
}

export function StepDetails({ detail, nodeId, catalog, heading = true }: StepDetailsProps) {
  const node = detail.graph.nodes.find((n) => n.id === nodeId);
  const attempts = detail.run.steps.filter((s) => s.nodeId === nodeId).sort((a, b) => b.attempt - a.attempt);
  const [attemptNo, setAttemptNo] = useState<number | null>(null);
  const step = attempts.find((s) => s.attempt === attemptNo) ?? attempts[0];
  const isLatestAttempt = step === attempts[0];
  if (!node) return <p className="text-sm text-muted">{tr('theNodeDoesNotExist')}</p>;
  const approval = step ? detail.approvals.findLast((a) => a.stepId === step.id) : undefined;
  return (
    <div className="space-y-4">
      {heading && <StepHeading node={node} step={step} title={approval?.title || node.label || NODE_KIND_META[node.kind].label} />}
      {node.kind === 'approval' && !approval && <p className="text-sm text-muted">{rt('gateExplainer')}</p>}
      {(!step || step.status === 'pending') && <p className="text-sm text-muted">{tr('theStepHasNotStarted')}</p>}
      {step && (
        <>
          {step.meta?.['copiedFrom'] ? <p className="text-xs text-muted">{tr('revision.copied')}</p> : null}
          <AttemptPills attempts={attempts} shown={step} onShow={setAttemptNo} />
          {step.startedAt && <StepFacts step={step} withDuration={heading || !isLatestAttempt} />}
          {step.error && <StepError error={step.error} />}
          <StepActions detail={detail} node={node} step={step} current={isLatestAttempt} catalog={catalog} />
          <StepResult kind={node.kind} step={step} />
          <StepTechnicalDetails step={step} run={detail.run} />
        </>
      )}
    </div>
  );
}
