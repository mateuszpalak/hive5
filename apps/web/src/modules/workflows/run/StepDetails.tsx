import { useEffect, useRef, useState } from 'react';
import { XCircle } from 'lucide-react';
import { parseRunnerHold, reviewViewOfStepOutput } from '@hive/contracts';
import { HandoffButton, ModelChip, ReviewFindingsPanel, useProviderNames } from '@/shell';
import { Badge, cn, Markdown, pillClass } from '@/ui';
import { DecisionBox } from '../DecisionBox';
import { GateDecisionCard } from '../GateDecision';
import { deviceHoldOf } from '../graph-utils';
import { formatDateTime, formatDuration, localizeLog, NODE_KIND_META, STEP_STATUS_META, stepStatusMeta } from '../meta';
import { workflowsMessages } from '../messages';
import type { Catalog, RunDetail } from '../types';
import { withSettingsLinks } from './run-header';
import { runMessages } from './run-messages';
import { ReviewBox } from './ReviewBox';
import { blockedReviewersOf, BlockedReviewers, HumanTaskBox, ManualResultBox, RunnerHoldBox } from './step-boxes';

const { t: tr } = workflowsMessages;
const { t: rt } = runMessages;

const SECTION_LABEL = 'cursor-pointer text-small font-medium text-muted hover:text-ink';

export function JsonBlock({ value }: { value: unknown }) {
  return <pre className="overflow-x-auto rounded-md border border-line bg-bg p-3 font-mono text-xs leading-relaxed whitespace-pre-wrap break-words">{JSON.stringify(value, null, 2)}</pre>;
}

export function StepDetails({ detail, nodeId, catalog }: { detail: RunDetail; nodeId: string; catalog: Catalog | undefined }) {
  const node = detail.graph.nodes.find((n) => n.id === nodeId);
  const attempts = detail.run.steps.filter((s) => s.nodeId === nodeId).sort((a, b) => b.attempt - a.attempt);
  const [attemptNo, setAttemptNo] = useState<number | null>(null);
  const step = attempts.find((s) => s.attempt === attemptNo) ?? attempts[0];
  const logRef = useRef<HTMLPreElement>(null);
  const providerNames = useProviderNames();
  useEffect(() => {
    const el = logRef.current;
    if (el) el.scrollTop = el.scrollHeight;
  }, [step?.log]);
  if (!node) return <p className="text-sm text-muted">{tr('theNodeDoesNotExist')}</p>;
  const meta = NODE_KIND_META[node.kind];
  const Icon = meta.icon;
  const status = step ? stepStatusMeta(step.status, deviceHoldOf(step).deviceHold) : STEP_STATUS_META.pending;
  const approval = step ? detail.approvals.filter((a) => a.stepId === step.id).at(-1) : undefined;
  const gate = node.kind === 'approval';
  const output = step?.output ?? null;
  const result = output && typeof output['result'] === 'string' ? output['result'] : null;
  const isCurrent = step?.id === attempts[0]?.id;
  const errorShownAbove = !!step?.error && !!detail.run.error?.includes(step.error);
  const review = node?.kind === 'agent' && step?.status === 'succeeded' ? reviewViewOfStepOutput(output) : null;
  const stepModel =
    node?.kind === 'agent' && output && typeof output['provider'] === 'string' ? { provider: output['provider'], model: typeof output['model'] === 'string' ? output['model'] : null } : null;
  return (
    <div className="space-y-4">
      <header className="space-y-1">
        <div className="flex items-start gap-3">
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-1.5 text-xs font-medium text-subtle">
              <Icon className="size-3.5" aria-hidden />
              {gate ? rt('gateLabel') : meta.label}
            </div>
            <h2 className="mt-1 text-lg font-semibold break-words">{(gate && approval?.title) || node.label || meta.label}</h2>
          </div>
          {!(gate && approval) && <Badge tone={status.tone}>{status.label}</Badge>}
        </div>
        {gate && !approval && <p className="text-sm text-muted">{rt('gateExplainer')}</p>}
      </header>
      {step?.meta?.['copiedFrom'] ? <p className="text-xs text-muted">{tr('revision.copied')}</p> : null}
      {attempts.length > 1 && (
        <div className="flex flex-wrap items-center gap-1.5 text-xs">
          <span className="text-muted">{tr('attempts')}</span>
          {attempts.map((a) => (
            <button key={a.id} type="button" onClick={() => setAttemptNo(a.attempt)} className={pillClass(a.id === step?.id)}>
              #{a.attempt} <span className={cn('inline-block size-1.5 rounded-full', STEP_STATUS_META[a.status].dot)} />
            </button>
          ))}
        </div>
      )}
      {step && (
        <dl className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted">
          <div className="flex gap-1.5">
            <dt className="text-subtle">{tr('start2')}</dt>
            <dd>{formatDateTime(step.startedAt)}</dd>
          </div>
          <div className="flex gap-1.5">
            <dt className="text-subtle">{tr('time')}</dt>
            <dd>{step.startedAt ? formatDuration(step.startedAt, step.finishedAt) : '–'}</dd>
          </div>
          {stepModel && !review && (
            <div className="w-full">
              <dt className="text-subtle">{tr('stepRunModel')}</dt>
              <dd className="mt-0.5">
                <ModelChip provider={stepModel.provider} model={stepModel.model} names={providerNames} />
              </dd>
            </div>
          )}
        </dl>
      )}
      {step?.error &&
        (errorShownAbove ? (
          <p className="flex items-center gap-1.5 text-sm text-fg">
            <XCircle className="size-4 shrink-0 text-danger" aria-hidden />
            {tr('thisStepStoppedTheRun')}
          </p>
        ) : (
          <p className="flex items-start gap-1.5 text-sm text-fg">
            <XCircle className="mt-0.5 size-4 shrink-0 text-danger" aria-hidden />
            <span className="min-w-0 break-words">{withSettingsLinks(step.error)}</span>
          </p>
        ))}

      {step && isCurrent && step.status === 'needs_review' && detail.run.status !== 'cancelled' && <ReviewBox runId={detail.run.id} nodeId={nodeId} step={step} run={detail.run} />}
      {node.kind === 'approval' && approval && <GateDecisionCard detail={detail} approval={approval} catalog={catalog} current={isCurrent} />}
      {(node.kind === 'agent' || node.kind === 'action') && step && isCurrent && step.status === 'failed' && detail.run.status !== 'cancelled' && detail.run.status !== 'succeeded' && (
        <ManualResultBox runId={detail.run.id} nodeId={nodeId} hasArtifact={Boolean(node.config['artifact'])} />
      )}
      {node.kind === 'agent' && step && isCurrent && step.status === 'blocked' && typeof step.output?.['payerBlocked'] === 'string' && (
        <div role="status" className="card-quiet flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm">
          <span className="min-w-0 flex-1">
            {step.output['payerBlocked'] === 'limit' ? tr('payerBlocked.limit') : step.output['payerBlocked'] === 'no_runner' ? tr('payerBlocked.runner') : tr('payerBlocked.account')}
          </span>
          <HandoffButton variant="outline" target={{ kind: 'workflow_step', id: detail.run.id, nodeId, title: `${detail.run.workflowName ?? 'Workflow'}: ${node.label || nodeId}` }} />
          {Array.isArray(step.output['blockedReviewers']) && <BlockedReviewers runId={detail.run.id} nodeId={nodeId} reviewers={blockedReviewersOf(step.output['blockedReviewers'])} />}
        </div>
      )}
      {node.kind === 'agent' && step && isCurrent && step.status === 'blocked' && parseRunnerHold(step.output?.['runnerHold']) && (
        <RunnerHoldBox
          runId={detail.run.id}
          nodeId={nodeId}
          hold={parseRunnerHold(step.output?.['runnerHold'])!}
          handoff={<HandoffButton variant="outline" target={{ kind: 'workflow_step', id: detail.run.id, nodeId, title: `${detail.run.workflowName ?? 'Workflow'}: ${node.label || nodeId}` }} />}
        />
      )}
      {node.kind === 'agent' && step && isCurrent && step.status === 'failed' && !node.config['remoteAgent'] && !node.config['remoteAgentId'] && (
        <div className="card-quiet flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm">
          <span className="text-muted">{tr('theAgentDidNotStart')}</span>
          <HandoffButton variant="outline" target={{ kind: 'workflow_step', id: detail.run.id, nodeId, title: `${detail.run.workflowName ?? 'Workflow'}: ${node.label || nodeId}` }} />
        </div>
      )}
      {node.kind === 'decision' && step && <DecisionBox runId={detail.run.id} nodeId={nodeId} step={step} run={detail.run} current={isCurrent} />}
      {node.kind === 'human_task' && step && <HumanTaskBox runId={detail.run.id} nodeId={nodeId} step={step} canComplete={isCurrent && (step.status === 'blocked' || step.status === 'running')} />}

      {review && <ReviewFindingsPanel review={review} names={providerNames} />}
      {result !== null &&
        (review ? (
          <details>
            <summary className={SECTION_LABEL}>{tr('fullReviewText')}</summary>
            <div className="card-quiet mt-1.5 p-3 text-sm">
              <Markdown>{result || tr('emptyMarkdown')}</Markdown>
            </div>
          </details>
        ) : (
          <section className="space-y-1.5">
            <h4 className={SECTION_LABEL}>{tr('result2')}</h4>
            <div className="card-quiet p-3 text-sm">
              <Markdown>{result || tr('emptyMarkdown')}</Markdown>
            </div>
          </section>
        ))}
      {output && node.kind !== 'approval' && (result === null || Object.keys(output).length > 1) && (
        <details className="group" open={result === null && node.kind !== 'decision'}>
          <summary className={SECTION_LABEL}>{tr('output')}</summary>
          <div className="mt-1.5">
            <JsonBlock value={result !== null ? Object.fromEntries(Object.entries(output).filter(([k]) => k !== 'result')) : output} />
          </div>
        </details>
      )}
      {step && Object.keys(step.input).length > 0 && (
        <details>
          <summary className={SECTION_LABEL}>{tr('inputAfterVariableSubstitution')}</summary>
          <div className="mt-1.5">
            <JsonBlock value={step.input} />
          </div>
        </details>
      )}
      {step?.log ? (
        <details className="group" open={!step.error}>
          <summary className={SECTION_LABEL}>
            {tr('log')}
            {step.error ? ` (${step.log.trim().split('\n').length})` : ''}
          </summary>
          <pre
            ref={logRef}
            className="mt-1.5 max-h-72 overflow-y-auto rounded-md border border-line bg-bg p-3 font-mono text-xs leading-relaxed whitespace-pre-wrap break-words text-fg scrollbar-thin"
          >
            {localizeLog(step.log, step.startedAt ?? detail.run.startedAt)}
          </pre>
        </details>
      ) : (
        <section className="space-y-1.5">
          <h4 className={SECTION_LABEL}>{tr('log')}</h4>
          <p className="text-sm text-muted">{step?.status === 'pending' ? tr('theStepHasNotStarted') : tr('noEntries')}</p>
        </section>
      )}
    </div>
  );
}
