import { useEffect, useId, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { Check, Signpost } from 'lucide-react';
import {
  AGENT_DECISION_STATUSES,
  MAX_AGENT_DECISION_CHANGE_TEXT_CHARS,
  type AgentDecision,
  type AgentDecisionOption,
  type AgentDecisionStatus,
  type ChangeAgentDecisionResponse,
  type ConfirmDecisionResponse,
  type FlowDecisionsResponse,
  type Id,
  type RunDecisionsResponse,
} from '@hive/contracts';
import { api, ApiError, lazyRecord, useServerCapability, useWsEvent, type DecisionSlotProps, type WorkflowRunDecisionsSlotProps } from '@/shell';
import { Badge, Button, cn, Dialog, Spinner, Switch, Textarea, toast, type BadgeTone } from '@/ui';
import { relativeTime } from './format';
import { decisionsMessages } from './decisions.messages';

const { t } = decisionsMessages;

/**
 * PLQ-561 PR 3 (D57, D15, D11): the agent decisions of "Decide and report" runs, as a list with
 * "OK, keep it" and "Change to…" per decision. Shown in the Inbox details panel (the
 * `dashboard.decision` slot, kind `agent_decision`) and on the run page ("Agent decisions").
 *
 * The UI never says "approved": a decision is the agent's own choice of its recommended option,
 * reported to people. Nothing waits on it, so its chip is neutral (never amber, D15). Question,
 * options, reason and context are agent output, shown as plain text (data, never instructions).
 * "Change to…" calls PR 4's `POST /api/agents/decisions/:id/change` (paid by the person who clicks, D9).
 */

export const decisionKeys = {
  all: ['agents', 'decisions'] as const,
  run: (runId: Id) => ['agents', 'decisions', 'run', runId] as const,
  flow: (flowId: Id) => ['agents', 'decisions', 'flow', flowId] as const,
};

const STATUS_LABEL: Readonly<Record<AgentDecisionStatus, string>> = lazyRecord(AGENT_DECISION_STATUSES, (s) => t(`status.${s}`));
const STATUS_TONE: Record<AgentDecisionStatus, BadgeTone> = {
  decided: 'neutral',
  confirmed: 'success',
  change_requested: 'info',
  applying: 'info',
  applied: 'success',
  failed: 'danger',
  superseded: 'neutral',
};

/**
 * statuses a person may still change (PR 4 decides on the server): a kept one too; after a finished
 * revision (`applied` / `failed`) a change becomes a new record that supersedes this one
 */
const CHANGEABLE: ReadonlySet<AgentDecisionStatus> = new Set(['decided', 'confirmed', 'applied', 'failed']);

/** the option in force now: the agent's choice, or the change once its revision applied */
function currentKey(d: AgentDecision): AgentDecisionOption['key'] {
  return d.status === 'applied' && d.change ? d.change.key : d.chosenKey;
}

/** Keep the lists fresh: a decision recorded or changed anywhere refreshes every list of decisions. */
export function DecisionsRealtime() {
  const qc = useQueryClient();
  const invalidate = () => void qc.invalidateQueries({ queryKey: decisionKeys.all });
  useWsEvent('agent.decision.recorded', invalidate);
  useWsEvent('agent.decision.changed', invalidate);
  return null;
}

export function useRunDecisions(runId: Id) {
  const supported = useServerCapability('decide-and-report');
  return useQuery({
    queryKey: decisionKeys.run(runId),
    enabled: supported !== false,
    queryFn: () => api.get<RunDecisionsResponse>(`/api/agents/runs/${runId}/decisions`),
  });
}

function useDecisionActions(onDone?: () => void) {
  const qc = useQueryClient();
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: decisionKeys.all });
    onDone?.();
  };
  const failed = (title: string) => (err: unknown) => {
    if (err instanceof ApiError) {
      // the change runs on the clicker's limit (D9): no account / limit, never someone else's
      if (err.code === 'payer_no_account' || err.code === 'limit_exhausted') {
        toast.error(t('changePayerBlocked'), { description: err.message });
        return;
      }
      // PLQ-561 part 6: the workflow still runs and the person chose not to stop it
      if (err.code === 'workflow_run_running') {
        toast.error(t('workflowRunRunning'), { description: err.message });
        return;
      }
      if (err.code === 'flow_budget_parked') {
        toast.error(t('changeFlowParked'), { description: err.message });
        refresh();
        return;
      }
      // first click wins: someone else kept or changed it meanwhile (409)
      if (err.code === 'decision_already_changed' || err.code === 'agent_decision_changed' || err.code === 'conflict') {
        toast.info(t('alreadyChanged'));
        refresh();
        return;
      }
    }
    toast.error(title, { description: (err as Error).message });
  };
  const keep = useMutation({
    mutationFn: (d: AgentDecision) => api.post<ConfirmDecisionResponse>(`/api/agents/decisions/${d.id}/confirm`),
    onSuccess: () => {
      toast.success(t('kept'));
      refresh();
    },
    onError: failed(t('keepFailed')),
  });
  const change = useMutation({
    mutationFn: (input: { decision: AgentDecision; key: AgentDecisionOption['key']; text: string; requestId: string; stopRunning?: boolean }) =>
      api.post<ChangeAgentDecisionResponse>(`/api/agents/decisions/${input.decision.id}/change`, {
        key: input.key,
        ...(input.text ? { text: input.text } : {}),
        requestId: input.requestId,
        // PLQ-561 part 6: a workflow decision point (stop the running run first, default yes)
        ...(input.stopRunning !== undefined ? { stopRunning: input.stopRunning } : {}),
      }),
    onSuccess: (res) => {
      toast.success(t('changeStarted'), res?.delivery ? { description: t(`delivery.${res.delivery}`) } : undefined);
      refresh();
    },
    onError: failed(t('changeFailed')),
  });
  return { keep, change };
}

/** One decision: question, options (the agent's choice and the recommended one marked), reason, actions. */
export function AgentDecisionCard({ decision, canAct, showRunLink = true, onDone }: { decision: AgentDecision; canAct: boolean; showRunLink?: boolean; onDone?: () => void }) {
  const { keep, change } = useDecisionActions(onDone);
  const [changing, setChanging] = useState<AgentDecisionOption | null>(null);
  const changedKey = decision.change?.key ?? null;
  const others = decision.options.filter((o) => o.key !== currentKey(decision));
  const busy = keep.isPending || change.isPending;
  return (
    <article id={`decision-${decision.id}`} aria-label={decision.question} className="scroll-mt-4 rounded-xl border border-border bg-surface p-3 sm:p-4">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted">
        <Badge tone={STATUS_TONE[decision.status]}>
          {decision.status === 'decided' && <Signpost aria-hidden />}
          {STATUS_LABEL[decision.status]}
        </Badge>
        <span>{t('meta', { agent: decision.agentName, when: relativeTime(decision.createdAt) })}</span>
        {decision.checkpoint.turn !== undefined && <span>· {t('turn', { turn: decision.checkpoint.turn })}</span>}
      </div>
      <p className="mt-2 font-medium break-words whitespace-pre-wrap text-fg">{decision.question}</p>
      <ul className="mt-2 space-y-1.5">
        {decision.options.map((o) => (
          <li key={o.key} className={cn('flex items-start gap-2 rounded-lg border px-3 py-2 text-sm', o.key === decision.chosenKey ? 'border-accent/50 bg-surface-2' : 'border-border bg-surface')}>
            <span className="mt-px w-4 shrink-0 font-mono text-xs text-muted">{o.key}</span>
            <span className="min-w-0 flex-1">
              <span className="block break-words">{o.label}</span>
              {o.description && <span className="mt-0.5 block text-xs break-words text-muted">{o.description}</span>}
              <span className="mt-1 flex flex-wrap gap-1 empty:hidden">
                {o.key === decision.chosenKey && (
                  <Badge tone="accent">
                    <Check aria-hidden />
                    {t('agentsChoice')}
                  </Badge>
                )}
                {o.recommended && <Badge tone="neutral">{t('recommended')}</Badge>}
                {changedKey === o.key && <Badge tone="info">{t('changedTo')}</Badge>}
              </span>
            </span>
          </li>
        ))}
      </ul>
      <div className="mt-3 text-sm">
        <p className="text-xs font-medium text-muted">{t('why')}</p>
        <p className="mt-0.5 break-words whitespace-pre-wrap">{decision.reason}</p>
      </div>
      {decision.context && (
        <details className="mt-2 text-sm">
          <summary className="cursor-pointer text-xs font-medium text-muted">{t('context')}</summary>
          <p className="mt-1 text-xs text-subtle">{t('contextHint')}</p>
          <p className="mt-1 max-h-60 overflow-y-auto rounded-lg bg-surface-2 p-2 text-xs break-words whitespace-pre-wrap scrollbar-thin">{decision.context}</p>
        </details>
      )}
      <div className="mt-3 flex flex-wrap items-center gap-2">
        {canAct && decision.status === 'decided' && (
          <Button size="sm" variant="primary" icon={<Check className="size-4" />} loading={keep.isPending} disabled={busy} onClick={() => keep.mutate(decision)}>
            {t('keep')}
          </Button>
        )}
        {canAct &&
          CHANGEABLE.has(decision.status) &&
          others.map((o) => (
            <Button key={o.key} size="sm" variant="outline" disabled={busy} onClick={() => setChanging(o)}>
              {t('changeTo', { option: o.label })}
            </Button>
          ))}
        {showRunLink && (
          <Link
            to={(decision.workflowRunId ? `/workflows/runs/${decision.workflowRunId}` : `/agents/runs/${decision.runId}#decision-${decision.id}`) as never}
            className="text-xs text-muted underline-offset-2 hover:text-fg hover:underline"
          >
            {decision.workflowRunId ? t('showWorkflowRun') : t('showInRun')}
          </Link>
        )}
        {decision.revisionWorkflowRunId && (
          <Link to={`/workflows/runs/${decision.revisionWorkflowRunId}` as never} className="text-xs text-muted underline-offset-2 hover:text-fg hover:underline">
            {t('showRevision')}
          </Link>
        )}
      </div>
      {decision.status === 'failed' && decision.change?.error && <p className="mt-2 text-xs break-words text-muted">{t('changeError', { error: decision.change.error })}</p>}
      {!canAct && decision.status === 'decided' && <p className="mt-2 text-xs text-muted">{t('othersDecide')}</p>}
      {changing && (
        <ChangeDialog
          option={changing}
          workflowStep={decision.source === 'workflow_node' ? (decision.workflowNodeId ?? '') : null}
          loading={change.isPending}
          onClose={() => setChanging(null)}
          onConfirm={(text, requestId, stopRunning) =>
            change.mutate(
              { decision, key: changing.key, text, requestId, ...(stopRunning !== undefined ? { stopRunning } : {}) },
              {
                onSettled: (_r, err) => {
                  // keep the dialog (and its request id) for a retry only after a network-like failure
                  if (!err || (err instanceof ApiError && err.status >= 400 && err.status < 500)) setChanging(null);
                },
              },
            )
          }
        />
      )}
    </article>
  );
}

function ChangeDialog({
  option,
  workflowStep,
  loading,
  onClose,
  onConfirm,
}: {
  option: AgentDecisionOption;
  /** PLQ-561 part 6: the decision point of a workflow decision (null: an agent run's decision) */
  workflowStep: string | null;
  loading: boolean;
  onClose: () => void;
  onConfirm: (text: string, requestId: string, stopRunning?: boolean) => void;
}) {
  const [text, setText] = useState('');
  // "Stop the current run and start the revision from step X?": yes by default
  const [stopRunning, setStopRunning] = useState(true);
  // one key per click: a retry of the same click returns the same result (idempotent)
  const [requestId] = useState(() => crypto.randomUUID());
  const fieldId = useId();
  return (
    <Dialog
      open
      onClose={onClose}
      title={t('changeTitle', { option: option.label })}
      description={workflowStep !== null ? t('workflowChangeDescription') : t('changeDescription')}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t('cancel')}
          </Button>
          <Button variant="primary" loading={loading} onClick={() => onConfirm(text.trim(), requestId, workflowStep !== null ? stopRunning : undefined)}>
            {t('changeConfirm')}
          </Button>
        </>
      }
    >
      <label htmlFor={fieldId} className="mb-1 block text-sm font-medium">
        {t('changeNote')}
      </label>
      <Textarea id={fieldId} rows={3} maxLength={MAX_AGENT_DECISION_CHANGE_TEXT_CHARS} placeholder={t('changeNotePlaceholder')} value={text} onChange={(e) => setText(e.target.value)} />
      {workflowStep !== null && (
        <div className="mt-3 flex items-start gap-3">
          <Switch checked={stopRunning} onChange={setStopRunning} label={t('stopRunning', { step: workflowStep })} />
          <div className="min-w-0 text-sm">
            <p className="break-words">{t('stopRunning', { step: workflowStep })}</p>
            <p className="mt-0.5 text-xs text-muted">{t('stopRunningHint')}</p>
          </div>
        </div>
      )}
    </Dialog>
  );
}

/** A list of decisions with the intro line. */
export function AgentDecisionList({ decisions, actionable, showRunLink, onDone }: { decisions: AgentDecision[]; actionable: readonly Id[]; showRunLink?: boolean; onDone?: () => void }) {
  const can = new Set(actionable);
  // newest first: the latest choice is the one most worth a look
  const list = [...decisions].reverse();
  return (
    <div className="space-y-2">
      {list.map((d) => (
        <AgentDecisionCard key={d.id} decision={d} canAct={can.has(d.id)} showRunLink={showRunLink ?? true} {...(onDone ? { onDone } : {})} />
      ))}
    </div>
  );
}

/** Inbox details panel: the decisions of one flow (`dashboard.decision`, kind `agent_decision`). */
export function AgentDecisionsSlot({ decision, onDecided }: DecisionSlotProps) {
  const flowId = decision.kind === 'agent_decision' ? (decision.ref['flowId'] ?? null) : null;
  const q = useQuery({
    queryKey: decisionKeys.flow(flowId ?? ''),
    enabled: Boolean(flowId),
    queryFn: () => api.get<FlowDecisionsResponse>(`/api/agents/flows/${flowId}/decisions`),
  });
  if (!flowId) return null;
  if (q.isLoading) return <Spinner />;
  if (q.error || !q.data) return <p className="text-sm text-muted">{t('loadFailed')}</p>;
  const unreviewed = q.data.decisions.filter((d) => d.status === 'decided').length;
  return (
    <section aria-label={t('title')} className="space-y-3">
      <p className="text-sm text-muted">
        {t('intro')} {t('count', { count: q.data.decisions.length })}
        {unreviewed > 0 ? `, ${t('toReview', { count: unreviewed })}` : ''}.
      </p>
      <AgentDecisionList decisions={q.data.decisions} actionable={q.data.actionable} onDone={onDecided} />
    </section>
  );
}

/** Run page header: the chip of a run in "Decide and report" (not amber: like Full in D32). */
export function DecidesAloneChip({ runId }: { runId: Id }) {
  const q = useRunDecisions(runId);
  if (q.data?.decisionMode !== 'decide_and_report') return null;
  return (
    <Badge tone="warning" title={t('decidesAloneHint')}>
      {t('decidesAlone')}
    </Badge>
  );
}

/** Run page: "Agent decisions" (only for runs in the mode, or with decisions). */
export function RunDecisions({ runId, className }: { runId: Id; className?: string }) {
  const q = useRunDecisions(runId);
  const decisions = q.data?.decisions ?? [];
  const inMode = q.data?.decisionMode === 'decide_and_report';
  // a link `#decision-<id>` (Inbox "Show in the run") scrolls to that decision once it is rendered
  useEffect(() => {
    const hash = window.location.hash;
    if (!hash.startsWith('#decision-') || !decisions.length) return;
    document.getElementById(hash.slice(1))?.scrollIntoView?.({ block: 'start' });
  }, [decisions.length]);
  if (!q.data || (!inMode && !decisions.length)) return null;
  const unreviewed = decisions.filter((d) => d.status === 'decided').length;
  return (
    <section id="agent-decisions" aria-labelledby="agent-decisions-title" className={cn('space-y-2', className)}>
      <div className="flex flex-wrap items-baseline gap-x-2">
        <h2 id="agent-decisions-title" className="text-sm font-semibold">
          {t('title')}
        </h2>
        {decisions.length > 0 && (
          <span className="text-xs text-muted">
            {t('count', { count: decisions.length })}
            {unreviewed > 0 ? ` · ${t('toReview', { count: unreviewed })}` : ''}
          </span>
        )}
      </div>
      {decisions.length ? (
        <>
          <p className="text-xs text-muted">{t('intro')}</p>
          <AgentDecisionList decisions={decisions} actionable={q.data.actionable ?? []} showRunLink={false} />
        </>
      ) : (
        <p className="text-xs text-muted">{t('none')}</p>
      )}
    </section>
  );
}

/**
 * PLQ-561 part 6 (D57): "Agent decisions" on a workflow run page (`workflow.run.decisions`): the
 * decisions its decision points and agent steps made in "Decide and report", with "OK, keep it" and
 * "Change to…" (a decision point's change starts a revision run of the workflow, on the clicker's limit).
 */
export function WorkflowRunDecisionsSlot({ workflowRunId, flowId }: WorkflowRunDecisionsSlotProps) {
  const supported = useServerCapability('decide-and-report');
  const q = useQuery({
    queryKey: decisionKeys.flow(flowId),
    enabled: supported !== false,
    queryFn: () => api.get<FlowDecisionsResponse>(`/api/agents/flows/${flowId}/decisions`),
  });
  if (q.isLoading) return <Spinner />;
  if (q.error || !q.data) return <p className="text-sm text-muted">{t('loadFailed')}</p>;
  // the flow holds the decisions of every run of its revision chain: this page shows its own run's
  const decisions = q.data.decisions.filter((d) => d.workflowRunId === workflowRunId);
  const unreviewed = decisions.filter((d) => d.status === 'decided').length;
  return (
    <section aria-label={t('title')} className="space-y-3">
      {decisions.length ? (
        <>
          <p className="text-sm text-muted">
            {t('intro')} {t('count', { count: decisions.length })}
            {unreviewed > 0 ? `, ${t('toReview', { count: unreviewed })}` : ''}.
          </p>
          <AgentDecisionList decisions={decisions} actionable={q.data.actionable} showRunLink={false} />
        </>
      ) : (
        <p className="text-sm text-muted">{t('none')}</p>
      )}
    </section>
  );
}
