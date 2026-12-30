import type { ReactNode } from 'react';
import { Link } from '@tanstack/react-router';
import { canMergeResult, payerBlockReason, type AgentRunDetails, type ResultReview, type RunStatus } from '@hive/contracts';
import { DeviceWaitNotice, HandoffButton, ModuleSlot, useSession } from '@/shell';
import { Badge, Button, cn, type BadgeTone } from '@/ui';
import { runTitle } from '../format';
import { RunLimitPause } from '../limit-cards';
import { useRunPlans } from '../plan-first';
import { filesLabel } from '../review/diff-rows';
import { REVIEW_STATUS_LABEL } from '../review/ResultReviewPanel';
import { runMessages } from '../run.messages';
import type { AgentApproval } from '../types';
import { pageMessages } from './page.messages';
import type { RunView } from './use-run-view';
import { WaitingForRunner } from './WaitingForRunner';

const { t } = pageMessages;
const { t: tr } = runMessages;

export const approvalAnchor = (approvalId: string) => `approval-${approvalId}`;
export const PLANS_ANCHOR = 'run-plans';
export const ERROR_ANCHOR = 'run-error';

const LONGEST_ERROR_IN_THE_BAR = 240;
export const errorFitsTheBar = (error: string) => error.length <= LONGEST_ERROR_IN_THE_BAR;
const isNoRunner = (run: Pick<AgentRunDetails, 'error'>) => payerBlockReason(run.error) === 'no_runner';

interface NextStepProps {
  run: AgentRunDetails;
  status: RunStatus;
  active: boolean;
  approvals: AgentApproval[];
  review: ResultReview | null;
  view: RunView;
  onOpenChanges: () => void;
  onShowWork: (anchor: string) => void;
  className?: string;
}

function Step({ tone, badge, children, action }: { tone: BadgeTone; badge: string; children?: ReactNode; action?: ReactNode }) {
  return (
    <div data-run-step className="flex flex-wrap items-center gap-x-3 gap-y-2 px-3 py-2 text-sm">
      <Badge tone={tone} className="shrink-0">
        {badge}
      </Badge>
      {children && <div className="min-w-0 flex-1 [overflow-wrap:anywhere] max-sm:basis-full">{children}</div>}
      {action && <div className="ml-auto flex shrink-0 flex-wrap items-center gap-2 max-sm:ml-0">{action}</div>}
    </div>
  );
}

export function NextStep(props: NextStepProps) {
  const { run, status, approvals, className } = props;
  const { user, hasRole } = useSession();
  const isStarter = run.actingUserId === user.id;
  const outOfDevices = status === 'failed' && isStarter && isNoRunner(run);
  const handOff = isStarter && !run.executorUserId;
  return (
    <div className="max-h-[45dvh] w-full shrink-0 overflow-y-auto" data-testid="run-next-step" role="region" aria-label={t('next.label')}>
      {status === 'waiting_for_runner' && (
        <WaitingForRunner
          className={className ?? ''}
          runId={run.id}
          runner={run.runner}
          waitUntil={run.runnerWaitUntil ?? null}
          queuePosition={run.runnerWaitReason === 'busy' ? (run.queuePosition ?? 1) : null}
          canAct={isStarter || hasRole('admin')}
          canHandOff={handOff}
          handoffTitle={runTitle(run, 80)}
          agentId={run.agentId}
        />
      )}
      {outOfDevices && (
        <div className={cn(className, 'pt-3')}>
          <DeviceWaitNotice state="blocked" noDevice data-testid="run-no-device" actions={handOff ? <HandOffRun run={run} /> : null}>
            {tr('runner.blocked')}
          </DeviceWaitNotice>
        </div>
      )}
      {status === 'blocked' && approvals.length === 0 && <RunLimitPause runId={run.id} blocked className={cn(className, 'pt-3')} />}
      <div className={cn(className, 'hidden pt-3 has-[[data-run-step]]:block')}>
        <div className="card-quiet divide-y divide-line">
          <ApprovalStep {...props} isStarter={isStarter} />
          <PlanStep {...props} />
          {!outOfDevices && <FailureStep {...props} handOff={handOff} />}
          <ReviewStep {...props} />
          <ModuleSlot name="agents.run.environment" props={{ runId: run.id, active: props.active, place: 'bar' }} />
        </div>
      </div>
    </div>
  );
}

function HandOffRun({ run }: { run: AgentRunDetails }) {
  const asked = new URLSearchParams(window.location.search).has('handoff');
  return <HandoffButton target={{ kind: 'run', id: run.id, title: runTitle(run, 80) }} agentId={run.agentId} variant={asked ? 'primary' : 'outline'} />;
}

function ApprovalStep({ active, approvals, onShowWork, isStarter }: NextStepProps & { isStarter: boolean }) {
  const first = approvals[0];
  if (!active || !first) return null;
  const label = approvals.length > 1 ? t('next.approvals', { count: approvals.length }) : first.kind === 'request' ? t('next.decision') : t('next.approval');
  return (
    <Step
      tone="waiting"
      badge={label}
      action={
        <Button size="sm" variant="outline" onClick={() => onShowWork(approvalAnchor(first.id))}>
          {t('show')}
        </Button>
      }
    >
      <span className="line-clamp-2">{first.title}</span>
      {!isStarter && <span className="text-xs text-muted">{t('next.starterDecides')}</span>}
    </Step>
  );
}

function PlanStep({ run, onShowWork }: NextStepProps) {
  const plans = useRunPlans(run.id, run.planPhase != null).data ?? [];
  const waiting = plans.find((p) => p.status === 'pending');
  if (!waiting) return null;
  return (
    <Step
      tone="waiting"
      badge={t('next.plan')}
      action={
        <Button size="sm" variant="outline" onClick={() => onShowWork(PLANS_ANCHOR)}>
          {t('show')}
        </Button>
      }
    />
  );
}

function FailureStep({ run, status, active, handOff, onShowWork }: NextStepProps & { handOff: boolean }) {
  const askedToHandOff = new URLSearchParams(window.location.search).has('handoff');
  const cancelled = status === 'cancelled';
  if (active || (status !== 'failed' && !(cancelled && handOff && askedToHandOff))) return null;
  const long = run.error !== null && !errorFitsTheBar(run.error);
  return (
    <Step
      tone={cancelled ? 'neutral' : 'danger'}
      badge={cancelled ? tr('page.cancelled') : t('next.failed')}
      action={
        <>
          {long && (
            <Button size="sm" variant="outline" onClick={() => onShowWork(ERROR_ANCHOR)}>
              {t('show')}
            </Button>
          )}
          {handOff && <HandOffRun run={run} />}
        </>
      }
    >
      {run.error && <span className={cn(long && 'line-clamp-2')}>{run.error}</span>}
    </Step>
  );
}

function ReviewStep({ run, active, review, view, onOpenChanges }: NextStepProps) {
  const latest = review?.versions.at(-1);
  if (active || !review || !latest) return null;
  if (review.status === 'revising') {
    if (!review.revisionRunId || review.revisionRunId === run.id) return null;
    return (
      <Step
        tone="info"
        badge={t('next.revising')}
        action={
          <Link to="/agents/runs/$runId" params={{ runId: review.revisionRunId }} className="font-medium text-link underline-offset-2 hover:underline">
            {t('next.openRevision')}
          </Link>
        }
      />
    );
  }
  if (view === 'changes') return null;
  if (review.status === 'pending' && review.canDecide)
    return (
      <Step
        tone="waiting"
        badge={REVIEW_STATUS_LABEL.pending}
        action={
          <Button size="sm" variant="primary" onClick={onOpenChanges}>
            {t('next.review')}
          </Button>
        }
      >
        {filesLabel(latest.files.length)}, <span className="text-done">+{latest.additions}</span> <span className="text-danger">−{latest.deletions}</span>
      </Step>
    );
  if (review.canAccept && canMergeResult(review))
    return (
      <Step
        tone="success"
        badge={REVIEW_STATUS_LABEL.accepted}
        action={
          <Button size="sm" variant="outline" onClick={onOpenChanges}>
            {t('next.openChanges')}
          </Button>
        }
      >
        {t('next.accepted')}
      </Step>
    );
  return null;
}
