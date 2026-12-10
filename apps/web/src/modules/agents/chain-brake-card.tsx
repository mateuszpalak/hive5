import { useState } from 'react';
import { ArrowRight, CircleSlash, Play, Waypoints } from 'lucide-react';
import type { ChainBrake, Id } from '@hive/contracts';
import { useSession } from '@/shell';
import { Badge, Button, cn, toast } from '@/ui';
import { formatCost, relativeTime } from './format';
import { guardMessages } from './guard.messages';
import { useDecideBrake } from './limit-guard';

const { t } = guardMessages;

const CHAIN_VISIBLE = 6;

function chainProviderLabel(provider: string): string {
  if (!provider || provider === 'claude') return 'Claude';
  if (provider === 'codex') return 'Codex';
  return provider;
}

export function chainCostLine(brake: Pick<ChainBrake, 'costUsd' | 'percentUsed' | 'allowedPercent' | 'runCount' | 'allowedRuns' | 'payerFiveHourPercent' | 'provider'>): string {
  const parts = [t('chain.cost', { cost: formatCost(brake.costUsd) })];
  const label = chainProviderLabel(brake.provider);
  if (brake.percentUsed !== null) parts.push(t('chain.percent', { percent: brake.percentUsed, provider: label, allowed: brake.allowedPercent }));
  else if (brake.payerFiveHourPercent != null) parts.push(t('chain.payerPercent', { provider: label, percent: brake.payerFiveHourPercent }));
  else parts.push(t('chain.unknown', { provider: label }));
  parts.push(t('chain.runs', { count: brake.runCount, allowed: brake.allowedRuns }));
  return parts.join(' · ');
}

export function latestPendingBrakes(brakes: readonly ChainBrake[]): Set<Id> {
  const newest = new Map<string, ChainBrake>();
  for (const b of brakes) {
    if (b.status !== 'pending') continue;
    const key = `${b.chainId}:${b.payerId}`;
    const cur = newest.get(key);
    if (!cur || b.createdAt > cur.createdAt) newest.set(key, b);
  }
  return new Set([...newest.values()].map((b) => b.id));
}

export function ChainBrakeCard({ brake, inChat = false, superseded = false, onDecided }: { brake: ChainBrake; inChat?: boolean; superseded?: boolean; onDecided?: () => void }) {
  const { user, hasRole } = useSession();
  const decide = useDecideBrake();
  const [all, setAll] = useState(false);
  const canDecide = brake.payerId === user.id || hasRole('admin');

  if (brake.status === 'pending' && superseded) {
    return (
      <p className="flex items-center gap-1.5 text-xs text-muted">
        <Waypoints className="size-3.5 shrink-0 text-waiting-ink" aria-hidden />
        <span>{t('chain.alsoWaiting', { names: brake.pendingAgentNames.join(', ') })}</span>
      </p>
    );
  }

  if (brake.status !== 'pending') {
    return (
      <p className="flex items-center gap-1.5 text-xs text-muted">
        {brake.status === 'continued' ? <Play className="size-3.5 shrink-0" aria-hidden /> : <CircleSlash className="size-3.5 shrink-0" aria-hidden />}
        <span>
          {brake.status === 'continued' ? t('chain.continued', { grant: brake.grant }) : t('chain.stopped')}
          {brake.decidedAt ? ` · ${relativeTime(brake.decidedAt)}` : ''}
        </span>
      </p>
    );
  }

  const run = (action: 'continue' | 'stop') =>
    decide.mutate(
      { id: brake.id, action },
      {
        onSuccess: () => {
          toast.success(action === 'continue' ? t('chain.continuedToast', { count: brake.grant }) : t('chain.stoppedToast'));
          onDecided?.();
        },
        onError: (err) => toast.error(t('decisionFailed'), { description: (err as Error).message }),
      },
    );

  return (
    <section aria-label={t('chain.label', { count: brake.runCount })} className={cn('card-quiet', inChat ? 'p-3' : 'p-4')}>
      <div className="flex items-start gap-3">
        <span className="card-quiet-icon" aria-hidden>
          <Waypoints />
        </span>
        <div className="min-w-0 flex-1 space-y-2">
          <div>
            <p className="text-xs text-muted">{t('chain.meta', { when: relativeTime(brake.createdAt) })}</p>
            <p className="font-medium text-balance text-fg">{t('chain.title', { count: brake.runCount })}</p>
            <p className="text-sm text-muted tabular-nums">{chainCostLine(brake)}</p>
            <div className="mt-1.5 flex flex-wrap gap-1">
              <Badge tone="waiting">{canDecide ? t('waitingForYou') : t('waiting')}</Badge>
              <Badge tone="neutral">{brake.reason === 'percent' ? t('chain.reasonPercent') : t('chain.reasonRuns')}</Badge>
            </div>
          </div>
          <ChainSteps brake={brake} all={all} onShowAll={() => setAll(true)} />
          {canDecide ? (
            <div className="flex flex-wrap items-center gap-1.5">
              <Button
                size="sm"
                variant="primary"
                icon={<Play className="size-4" />}
                loading={decide.isPending && decide.variables?.action === 'continue'}
                disabled={decide.isPending}
                onClick={() => run('continue')}
              >
                {t('chain.continue', { grant: brake.grant })}
              </Button>
              <Button
                size="sm"
                variant="ghost"
                icon={<CircleSlash className="size-4" />}
                loading={decide.isPending && decide.variables?.action === 'stop'}
                disabled={decide.isPending}
                onClick={() => run('stop')}
              >
                {t('chain.stop')}
              </Button>
            </div>
          ) : (
            <p className="text-xs text-muted">{t('chain.decides', { payer: brake.payerName ?? t('chain.payerFallback') })}</p>
          )}
        </div>
      </div>
    </section>
  );
}

function ChainSteps({ brake, all, onShowAll }: { brake: ChainBrake; all: boolean; onShowAll: () => void }) {
  const hidden = Math.max(0, brake.steps.length - CHAIN_VISIBLE);
  const steps = all ? brake.steps : brake.steps.slice(hidden);
  const lastAgent = brake.steps.at(-1)?.agentName ?? '';
  return (
    <ol className="space-y-0.5 text-sm" aria-label={t('chain.whoCalled')}>
      {hidden > 0 && !all && (
        <li>
          <button type="button" className="text-xs text-muted underline-offset-2 hover:text-fg hover:underline" onClick={onShowAll}>
            {t('chain.showEarlier', { count: hidden })}
          </button>
        </li>
      )}
      {steps.map((s) => (
        <li key={s.runId} className="flex min-w-0 items-center gap-1.5">
          <span className="truncate text-muted">{s.calledBy.name}</span>
          <ArrowRight className="size-3.5 shrink-0 text-subtle" aria-label={t('chain.called')} />
          <span className="truncate font-medium text-fg">{s.agentName}</span>
          {s.costUsd > 0 && <span className="shrink-0 text-xs text-subtle tabular-nums">{formatCost(s.costUsd)}</span>}
        </li>
      ))}
      {brake.pendingAgentNames.length > 0 && (
        <li className="flex min-w-0 items-center gap-1.5">
          <span className="truncate text-muted">{lastAgent}</span>
          <ArrowRight className="size-3.5 shrink-0 text-subtle" aria-label={t('chain.wantsToCall')} />
          <span className="truncate font-medium text-waiting-ink">{brake.pendingAgentNames.join(', ')}</span>
          <span className="shrink-0 text-xs text-muted">{t('chain.waits')}</span>
        </li>
      )}
    </ol>
  );
}
