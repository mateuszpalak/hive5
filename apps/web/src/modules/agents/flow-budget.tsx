import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { CircleSlash, Gauge, Play } from 'lucide-react';
import type { FlowBudgetAction, FlowBudgetHit, FlowBudgetState, FlowBudgetStop, Id, LimitPause } from '@hive/contracts';
import { api, useSession } from '@/shell';
import { Badge, Button, cn, toast } from '@/ui';
import { relativeTime } from './format';
import { flowBudgetMessages } from './flow-budget.messages';

const { t } = flowBudgetMessages;

/**
 * PLQ-561 PR 7 (D57): "The flow reached its budget". A decide-and-report flow stops when it
 * reaches a limit of its budget (unreviewed agent decisions, runs, share of the payer's 5-hour
 * window, duration): a chat / task run waits on a `flow_budget` pause (this card under the reply,
 * on the run page and in the Notice Island), a workflow waits before its next agent step. Like the
 * 95 % pause (D19): a neutral card with the amber `waiting` chip; only the payer or an admin
 * decides "Continue (+N)" or "End".
 */

export const flowBudgetKeys = {
  one: (flowId: Id) => ['agents', 'flow-budget', flowId] as const,
  all: ['agents', 'flow-budget'] as const,
};

function providerLabel(provider: string | null): string {
  if (!provider || provider === 'claude') return 'Claude';
  if (provider === 'codex') return 'Codex';
  return provider;
}

/** "3 agent decisions nobody has reviewed (budget 3)" */
export function flowHitLine(hit: FlowBudgetHit): string {
  switch (hit.limit) {
    case 'decisions':
      return t('hit.decisions', { used: hit.used, allowed: hit.allowed });
    case 'runs':
      return t('hit.runs', { used: hit.used, allowed: hit.allowed });
    case 'window':
      return t('hit.window', { used: hit.used, allowed: hit.allowed, provider: providerLabel(hit.provider) });
    case 'duration':
      return t('hit.duration', { used: hit.used, allowed: hit.allowed });
  }
}

/** "Continue (+10)", "Continue (+25%)", "Continue (+6 h)": N of the first limit reached; null when only "End" is left */
export function flowContinueLabel(stop: Pick<FlowBudgetStop, 'hits' | 'grant'>): string | null {
  const first = stop.hits[0];
  if (!first || stop.grant <= 0) return null;
  if (first.limit === 'window') return t('continuePercent', { grant: stop.grant });
  if (first.limit === 'duration') return t('continueHours', { grant: stop.grant });
  return t('continue', { grant: stop.grant });
}

function useInvalidateFlowCards() {
  const qc = useQueryClient();
  return () => {
    void qc.invalidateQueries({ queryKey: ['agents', 'limit-pauses'] });
    void qc.invalidateQueries({ queryKey: ['agents', 'run-limit-pause'] });
    void qc.invalidateQueries({ queryKey: flowBudgetKeys.all });
    void qc.invalidateQueries({ queryKey: ['dashboard'] });
  };
}

function FlowStop({
  label,
  meta,
  stop,
  payerId,
  payerName,
  inChat,
  busy,
  pending,
  onDecide,
}: {
  label: string;
  meta: string;
  stop: FlowBudgetStop;
  payerId: Id;
  payerName: string | null;
  inChat: boolean;
  busy: boolean;
  pending: FlowBudgetAction | null;
  onDecide: (action: FlowBudgetAction) => void;
}) {
  const { user, hasRole } = useSession();
  // the payer or an admin (same rule as the server)
  const canDecide = payerId === user.id || hasRole('admin');
  const continueLabel = flowContinueLabel(stop);
  return (
    <section aria-label={label} className={cn('rounded-xl border border-border bg-surface shadow-raised', inChat ? 'p-3' : 'p-4')}>
      <div className="flex items-start gap-3">
        <Gauge className="mt-0.5 size-5 shrink-0 text-waiting-ink" aria-hidden />
        <div className="min-w-0 flex-1 space-y-2">
          <div>
            <p className="text-xs text-muted">{meta}</p>
            <p className="font-medium text-fg">{t('title')}</p>
            <ul className="text-sm text-muted tabular-nums">
              {stop.hits.map((h) => (
                <li key={`${h.limit}:${h.provider ?? ''}`}>{flowHitLine(h)}</li>
              ))}
            </ul>
            <div className="mt-1.5 flex flex-wrap gap-1">
              <Badge tone="waiting">{canDecide ? t('waitingForYou') : t('waiting')}</Badge>
            </div>
          </div>
          <p className="text-sm text-fg/85">{continueLabel ? t('description') : t('atMaximum')}</p>
          {canDecide ? (
            <div className="flex flex-wrap items-center gap-1.5">
              {continueLabel && (
                <Button size="sm" variant="primary" icon={<Play className="size-4" />} loading={busy && pending === 'continue'} disabled={busy} onClick={() => onDecide('continue')}>
                  {continueLabel}
                </Button>
              )}
              <Button
                size="sm"
                variant={continueLabel ? 'ghost' : 'outline'}
                icon={<CircleSlash className="size-4" />}
                loading={busy && pending === 'end'}
                disabled={busy}
                onClick={() => onDecide('end')}
              >
                {t('end')}
              </Button>
            </div>
          ) : (
            <p className="text-xs text-muted">{t('decides', { payer: payerName ?? t('payerFallback') })}</p>
          )}
        </div>
      </div>
    </section>
  );
}

/** A chat / task run that waits on a `flow_budget` pause (decided like the pause: `continue` / `cancel`). */
export function FlowBudgetPauseCard({ pause, inChat = false, onDecided }: { pause: LimitPause; inChat?: boolean; onDecided?: () => void }) {
  const invalidate = useInvalidateFlowCards();
  const decide = useMutation({
    mutationFn: (action: FlowBudgetAction) => api.post<{ pause: LimitPause }>(`/api/agents/limit-pauses/${pause.id}/decide`, { action: action === 'continue' ? 'continue' : 'cancel' }),
    onSuccess: invalidate,
  });
  if (pause.status === 'continued' || pause.status === 'cancelled') {
    const continued = pause.status === 'continued';
    const Icon = continued ? Play : CircleSlash;
    return (
      <p className="flex items-center gap-1.5 text-xs text-muted">
        <Icon className="size-3.5 shrink-0" aria-hidden />
        <span>
          {pause.agentName}: {continued ? t('outcome.continued') : t('outcome.cancelled')}
          {pause.decidedAt ? ` · ${relativeTime(pause.decidedAt)}` : ''}
        </span>
      </p>
    );
  }
  const stop = pause.flowBudget?.stop;
  if (!stop) return null;
  return (
    <FlowStop
      label={t('label', { agent: pause.agentName })}
      meta={t('meta', { agent: pause.agentName, when: relativeTime(pause.createdAt) })}
      stop={stop}
      payerId={pause.payerId}
      payerName={pause.payerName}
      inChat={inChat}
      busy={decide.isPending}
      pending={decide.variables ?? null}
      onDecide={(action) =>
        decide.mutate(action, {
          onSuccess: () => {
            toast.success(action === 'continue' ? t('done.continue') : t('done.end'));
            onDecided?.();
          },
          onError: (err) => toast.error(t('decisionFailed'), { description: (err as Error).message }),
        })
      }
    />
  );
}

/** A workflow that waits before its next agent step (decided on the flow). */
export function FlowBudgetCard({ flow, inChat = false, onDecided }: { flow: FlowBudgetState; inChat?: boolean; onDecided?: () => void }) {
  const invalidate = useInvalidateFlowCards();
  const decide = useMutation({
    mutationFn: (action: FlowBudgetAction) => api.post<{ flow: FlowBudgetState }>(`/api/agents/flow-budgets/${flow.flowId}/decide`, { action }),
    onSuccess: invalidate,
  });
  if (flow.status !== 'parked' || !flow.stop) return <p className="text-sm text-muted">{t('notWaiting')}</p>;
  return (
    <FlowStop
      label={t('workflowLabel')}
      meta={t('workflowMeta', { when: relativeTime(flow.stop.at) })}
      stop={flow.stop}
      payerId={flow.payerId}
      payerName={flow.payerName}
      inChat={inChat}
      busy={decide.isPending}
      pending={decide.variables ?? null}
      onDecide={(action) =>
        decide.mutate(action, {
          onSuccess: () => {
            toast.success(action === 'continue' ? t('done.continue') : t('done.end'));
            onDecided?.();
          },
          onError: (err) => toast.error(t('decisionFailed'), { description: (err as Error).message }),
        })
      }
    />
  );
}

/** Notice Island: `flowBudget=<flowId>` in the link of a workflow's budget notification */
export function NoticeFlowBudget({ flowId, onResolved }: { flowId: Id; onResolved: () => void }) {
  const q = useQuery({ queryKey: flowBudgetKeys.one(flowId), queryFn: async () => (await api.get<{ flow: FlowBudgetState }>(`/api/agents/flow-budgets/${flowId}`)).flow });
  if (!q.data) return null;
  if (q.data.status !== 'parked') return <p className="text-sm text-muted">{t('notWaiting')}</p>;
  // a run that waits is decided on its pause card (the notice of that run links there)
  return (
    <div data-notice-replaces-body>
      <FlowBudgetCard flow={q.data} inChat onDecided={onResolved} />
    </div>
  );
}
