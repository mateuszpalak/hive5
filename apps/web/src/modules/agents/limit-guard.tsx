import { chatChannelsResponseSchema } from '@hive/contracts';
import { useEffect, useId, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowRight, CircleCheck, CircleSlash, Forward, Gauge, Hash, PauseCircle, Play, Plus, RotateCcw, Timer, Waypoints, X } from 'lucide-react';
import { DEFAULT_AGENT_CHAIN_LIMITS, LIMIT_PAUSE_PERCENT, type AgentChainLimits, type AgentChainSettings, type ChainBrake, type Id, type LimitPause, type LimitPauseAction } from '@hive/contracts';
import { Link } from '@tanstack/react-router';
import { api, HandoffDialog, lazyRecord, useServerCapability, useSession, useWsEvent, type ChannelSlotProps, type ChatMessageSlotProps, type NoticeSlotProps } from '@/shell';
import { Badge, Button, cn, Dialog, Field, formatRenewsAt, formatRenewsIn, Input, ListEmpty, ListGroup, ListRow, ListSection, Select, SettingsWell, Spinner, toast } from '@/ui';
import { formatCost, relativeTime } from './format';
import { OrgAutonomyCard } from './autonomy';
import { guardMessages } from './guard.messages';
import { flowBudgetKeys, FlowBudgetPauseCard, NoticeFlowBudget } from './flow-budget';

const { t } = guardMessages;

/**
 * F7: the pause card ("Paused at 95% of the limit") and F12: the chain brake card ("Agents
 * have been talking to each other for N steps"). Both wait for a person: a neutral card with the amber
 * `waiting` chip (docs/DESIGN.md), shown under the agent's reply in the conversation, on the run
 * page and as decisions on the Dashboard. Settings: Settings → Agents → "Chain brake" (admins, PLQ-601);
 * the channel's options show its brake read-only (`ChannelChainBrakeRow`).
 */

export const limitKeys = {
  channelPauses: (channelId: Id) => ['agents', 'limit-pauses', channelId] as const,
  channelPausesAll: ['agents', 'limit-pauses'] as const,
  runPause: (runId: Id) => ['agents', 'run-limit-pause', runId] as const,
  runPauseAll: ['agents', 'run-limit-pause'] as const,
  channelBrakes: (channelId: Id) => ['agents', 'chain-brakes', channelId] as const,
  channelBrakesAll: ['agents', 'chain-brakes'] as const,
  chainSettings: (orgId: Id) => ['agents', 'chain-settings', orgId] as const,
};

// PLQ-421: on a server without `limit-pause` / `chain-brake` there is nothing to fetch (no 404 per message)
export function useChannelLimitPauses(channelId: Id) {
  const supported = useServerCapability('limit-pause') !== false;
  return useQuery({
    queryKey: limitKeys.channelPauses(channelId),
    enabled: supported,
    queryFn: async () => (await api.get<{ pauses: LimitPause[] }>(`/api/agents/limit-pauses/channel/${channelId}`)).pauses,
    staleTime: 30_000,
  });
}

export function useRunLimitPause(runId: Id, enabled = true) {
  const supported = useServerCapability('limit-pause') !== false;
  return useQuery({
    queryKey: limitKeys.runPause(runId),
    enabled: enabled && supported,
    queryFn: async () => (await api.get<{ pause: LimitPause | null }>(`/api/agents/runs/${runId}/limit-pause`)).pause,
    staleTime: 30_000,
  });
}

export function useChannelChainBrakes(channelId: Id) {
  const supported = useServerCapability('chain-brake') !== false;
  return useQuery({
    queryKey: limitKeys.channelBrakes(channelId),
    enabled: supported,
    queryFn: async () => (await api.get<{ brakes: ChainBrake[] }>(`/api/agents/chain-brakes/channel/${channelId}`)).brakes,
    staleTime: 30_000,
  });
}

function useInvalidateLimitCards() {
  const qc = useQueryClient();
  return () => {
    void qc.invalidateQueries({ queryKey: limitKeys.channelPausesAll });
    void qc.invalidateQueries({ queryKey: limitKeys.runPauseAll });
    void qc.invalidateQueries({ queryKey: limitKeys.channelBrakesAll });
    void qc.invalidateQueries({ queryKey: flowBudgetKeys.all });
    void qc.invalidateQueries({ queryKey: ['dashboard'] });
  };
}

/** Keeps the cards fresh from WS events (mounted once in the agents module background). */
export function LimitGuardRealtime() {
  const invalidate = useInvalidateLimitCards();
  useWsEvent('agent.limit_pause.changed', invalidate);
  useWsEvent('agent.chain_brake.changed', invalidate);
  // PLQ-561 PR 7: a decide-and-report flow parked at its budget, or the stop was decided
  useWsEvent('agent.flow_budget.changed', invalidate);
  return null;
}

// ---- F7: the pause card -----------------------------------------------------------------------------

function useDecidePause() {
  const invalidate = useInvalidateLimitCards();
  return useMutation({
    mutationFn: (input: { id: Id; action: LimitPauseAction; handoffId?: Id }) =>
      api.post<{ pause: LimitPause }>(`/api/agents/limit-pauses/${input.id}/decide`, { action: input.action, ...(input.handoffId ? { handoffId: input.handoffId } : {}) }),
    onSuccess: invalidate,
  });
}

const PAUSE_DONE: Readonly<Record<LimitPauseAction, string>> = lazyRecord(['continue', 'after_reset', 'handed_off', 'cancel'], (a) => t(`pause.done.${a}`));

const PAUSE_OUTCOME: Partial<Record<LimitPause['status'], { icon: typeof CircleCheck; text: string }>> = {
  continued: {
    icon: Play,
    get text() {
      return t('pause.outcome.continued');
    },
  },
  resumed: {
    icon: Play,
    get text() {
      return t('pause.outcome.resumed');
    },
  },
  handed_off: {
    icon: Forward,
    get text() {
      return t('pause.outcome.handed_off');
    },
  },
  cancelled: {
    icon: CircleSlash,
    get text() {
      return t('pause.outcome.cancelled');
    },
  },
};

/** PLQ-436: the same outcomes of a run a restart interrupted */
const RESTART_OUTCOME: Partial<Record<LimitPause['status'], { icon: typeof CircleCheck; text: string }>> = {
  continued: {
    icon: Play,
    get text() {
      return t('restart.outcome.continued');
    },
  },
  cancelled: {
    icon: CircleSlash,
    get text() {
      return t('restart.outcome.cancelled');
    },
  },
};

/** the person behind the run, the payer, or an admin (same rule as the server) */
export function useCanDecidePause(pause: Pick<LimitPause, 'actingUserId' | 'payerId'>): boolean {
  const { user, hasRole } = useSession();
  return pause.actingUserId === user.id || pause.payerId === user.id || hasRole('admin');
}

/** a clock that ticks once a minute (the reset countdown) */
function useMinute(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, []);
  return now;
}

/** "4% left · resets today 17:30 (in 2 h 10 min)" */
export function pauseLimitLine(pause: Pick<LimitPause, 'usedPercent' | 'resetsAt' | 'windowLabel'>, now = Date.now()): string {
  const left = Math.max(0, 100 - pause.usedPercent);
  const at = formatRenewsAt(pause.resetsAt, now);
  const inText = formatRenewsIn(pause.resetsAt, now);
  return [
    t('pause.left', { window: pause.windowLabel, left }),
    at ? `${t('pause.renews', { at })}${inText ? t('pause.renewsIn', { in: inText.replace(/^(odnowi się|renews) /, '') }) : ''}` : t('pause.renewsUnknown'),
  ].join(' · ');
}

export function LimitPauseCard(props: { pause: LimitPause; inChat?: boolean; onDecided?: () => void }) {
  // PLQ-561 PR 7 (D57): a decide-and-report flow reached its budget: "Continue (+N)" / "End"
  return props.pause.reason === 'flow_budget' ? <FlowBudgetPauseCard {...props} /> : <WindowPauseCard {...props} />;
}

function WindowPauseCard({ pause, inChat = false, onDecided }: { pause: LimitPause; inChat?: boolean; onDecided?: () => void }) {
  const { user } = useSession();
  const decide = useDecidePause();
  const canDecide = useCanDecidePause(pause);
  const [handoff, setHandoff] = useState(false);
  const now = useMinute();
  const restart = pause.reason === 'restart';
  const outcome = (restart ? RESTART_OUTCOME : PAUSE_OUTCOME)[pause.status];

  if (outcome) {
    const Icon = outcome.icon;
    return (
      <p className="flex items-center gap-1.5 text-xs text-muted">
        <Icon className="size-3.5 shrink-0" aria-hidden />
        <span>
          {pause.agentName}: {outcome.text}
          {pause.decidedAt ? ` · ${relativeTime(pause.decidedAt)}` : ''}
        </span>
      </p>
    );
  }

  const run = (action: LimitPauseAction, handoffId?: Id) =>
    decide.mutate(
      { id: pause.id, action, ...(handoffId ? { handoffId } : {}) },
      {
        onSuccess: () => {
          toast.success(restart && action === 'continue' ? t('restart.continued') : restart && action === 'cancel' ? t('restart.cancelled') : PAUSE_DONE[action]);
          onDecided?.();
        },
        onError: (err) => toast.error(t('decisionFailed'), { description: (err as Error).message }),
      },
    );
  const scheduled = pause.status === 'scheduled';
  const left = Math.max(0, 100 - pause.usedPercent);
  const whose = pause.payerId === user.id ? t('pause.yourLimit') : t('pause.limitOf', { name: pause.payerName ?? t('pause.executor') });
  const busy = decide.isPending;

  if (restart) return <RestartPause pause={pause} inChat={inChat} canDecide={canDecide} busy={busy} pending={decide.variables?.action ?? null} onDecide={run} />;

  return (
    <section aria-label={t('pause.label', { agent: pause.agentName, percent: LIMIT_PAUSE_PERCENT })} className={cn('rounded-xl border border-border-faint', inChat ? 'p-3' : 'p-4')}>
      <div className="flex items-start gap-3">
        <PauseCircle className="mt-0.5 size-5 shrink-0 text-waiting-ink" aria-hidden />
        <div className="min-w-0 flex-1 space-y-2">
          <div>
            <p className="text-xs text-muted">{t('pause.stopped', { agent: pause.agentName, when: relativeTime(pause.createdAt) })}</p>
            <p className="font-medium text-fg">{t('pause.title', { percent: LIMIT_PAUSE_PERCENT })}</p>
            <p className="text-sm text-muted">
              {whose} · <span className="tabular-nums">{pauseLimitLine(pause, now)}</span>
            </p>
            <div className="mt-1.5 flex flex-wrap gap-1">
              {scheduled ? (
                <Badge tone="info">
                  <Timer aria-hidden /> {t('pause.resumes', { when: formatRenewsAt(pause.resumeAt, now) || t('pause.afterRenewal') })}
                </Badge>
              ) : (
                <Badge tone="waiting">{canDecide ? t('waitingForYou') : t('waiting')}</Badge>
              )}
            </div>
          </div>
          <p className="text-sm text-fg/85">{scheduled ? t('pause.scheduled') : t('pause.nothingLost')}</p>
          {canDecide ? (
            <div className="flex flex-wrap items-center gap-1.5">
              <Button
                size="sm"
                variant="primary"
                icon={<Play className="size-4" />}
                loading={busy && decide.variables?.action === 'continue'}
                disabled={busy}
                title={t('pause.useRest', { left })}
                onClick={() => run('continue')}
              >
                {t('pause.continueNow')}
              </Button>
              {!scheduled && (
                <Button size="sm" variant="outline" icon={<Forward className="size-4" />} disabled={busy} onClick={() => setHandoff(true)}>
                  {t('pause.handoff')}
                </Button>
              )}
              {!scheduled && (
                <Button size="sm" variant="ghost" icon={<Timer className="size-4" />} loading={busy && decide.variables?.action === 'after_reset'} disabled={busy} onClick={() => run('after_reset')}>
                  {t('pause.resumeAfter')}
                </Button>
              )}
              <Button size="sm" variant="ghost" icon={<X className="size-4" />} loading={busy && decide.variables?.action === 'cancel'} disabled={busy} onClick={() => run('cancel')}>
                {t('cancel')}
              </Button>
            </div>
          ) : (
            <p className="text-xs text-muted">{t('pause.decides', { payer: pause.payerName ?? t('pause.payerFallback') })}</p>
          )}
        </div>
      </div>
      {handoff && <HandoffDialog target={{ kind: 'run', id: pause.runId, title: pause.title }} onSent={(h) => run('handed_off', h.id)} onClose={() => setHandoff(false)} />}
    </section>
  );
}

// ---- F12: the chain brake card ------------------------------------------------------------------------

/** PLQ-436: "Interrupted by a restart": the run waits for "Continue" instead of resuming by itself */
function RestartPause({
  pause,
  inChat,
  canDecide,
  busy,
  pending,
  onDecide,
}: {
  pause: LimitPause;
  inChat: boolean;
  canDecide: boolean;
  busy: boolean;
  pending: LimitPauseAction | null;
  onDecide: (action: LimitPauseAction) => void;
}) {
  return (
    <section aria-label={t('restart.label', { agent: pause.agentName })} className={cn('rounded-xl border border-border-faint', inChat ? 'p-3' : 'p-4')}>
      <div className="flex items-start gap-3">
        <RotateCcw className="mt-0.5 size-5 shrink-0 text-waiting-ink" aria-hidden />
        <div className="min-w-0 flex-1 space-y-2">
          <div>
            <p className="text-xs text-muted">
              {pause.agentName} · {relativeTime(pause.createdAt)}
            </p>
            <p className="font-medium text-fg">{t('restart.title')}</p>
            <div className="mt-1.5 flex flex-wrap gap-1">
              <Badge tone="waiting">{canDecide ? t('waitingForYou') : t('waiting')}</Badge>
            </div>
          </div>
          <p className="text-sm text-fg/85">{t('restart.description')}</p>
          {canDecide ? (
            <div className="flex flex-wrap items-center gap-1.5">
              <Button size="sm" variant="primary" icon={<Play className="size-4" />} loading={busy && pending === 'continue'} disabled={busy} onClick={() => onDecide('continue')}>
                {t('continue')}
              </Button>
              <Button size="sm" variant="ghost" icon={<X className="size-4" />} loading={busy && pending === 'cancel'} disabled={busy} onClick={() => onDecide('cancel')}>
                {t('cancel')}
              </Button>
            </div>
          ) : (
            <p className="text-xs text-muted">{t('restart.decides')}</p>
          )}
        </div>
      </div>
    </section>
  );
}

function useDecideBrake() {
  const invalidate = useInvalidateLimitCards();
  return useMutation({
    mutationFn: (input: { id: Id; action: 'continue' | 'stop' }) => api.post<{ brake: ChainBrake }>(`/api/agents/chain-brakes/${input.id}/decide`, { action: input.action }),
    onSuccess: invalidate,
  });
}

/** how many steps of the chain are listed before "and N earlier" */
const CHAIN_VISIBLE = 6;

/** the provider whose window the brake reports (PLQ-440) */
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

/** the newest pending brake of each chain gets the full card; older branches of it point there */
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

  // another branch of the same chain waits too: one decision (on the newest card) covers both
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
  const hidden = Math.max(0, brake.steps.length - CHAIN_VISIBLE);
  const steps = all ? brake.steps : brake.steps.slice(hidden);
  const lastAgent = brake.steps.at(-1)?.agentName ?? '';

  return (
    <section aria-label={t('chain.label', { count: brake.runCount })} className={cn('rounded-xl border border-border-faint', inChat ? 'p-3' : 'p-4')}>
      <div className="flex items-start gap-3">
        <Waypoints className="mt-0.5 size-5 shrink-0 text-waiting-ink" aria-hidden />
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
          <ol className="space-y-0.5 text-sm" aria-label={t('chain.whoCalled')}>
            {hidden > 0 && !all && (
              <li>
                <button type="button" className="text-xs text-muted underline-offset-2 hover:text-fg hover:underline" onClick={() => setAll(true)}>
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

// ---- chat slot: the cards under an agent's reply -----------------------------------------------------

/** pauses of the run behind this reply; brakes this reply triggered (it mentioned other agents) */
export function limitCardsFor(
  m: Pick<ChatMessageSlotProps, 'messageId' | 'author' | 'metadata'>,
  pauses: readonly LimitPause[],
  brakes: readonly ChainBrake[],
): { pauses: LimitPause[]; brakes: ChainBrake[] } {
  if (m.author.kind !== 'agent') return { pauses: [], brakes: [] };
  const runId = m.metadata['runId'];
  return {
    pauses: typeof runId === 'string' ? pauses.filter((p) => p.runId === runId).sort((a, b) => a.createdAt.localeCompare(b.createdAt)) : [],
    brakes: brakes.filter((b) => b.triggerMessageId === m.messageId).sort((a, b) => a.createdAt.localeCompare(b.createdAt)),
  };
}

/** Slot `chat.message.after`: F7 pause cards and F12 chain brake cards under the agent's reply. */
export function ChatLimitCards(props: ChatMessageSlotProps) {
  if (props.author.kind !== 'agent') return null;
  return <ChatLimitCardsFor {...props} />;
}

function ChatLimitCardsFor(props: ChatMessageSlotProps) {
  const pausesQ = useChannelLimitPauses(props.channelId);
  const brakesQ = useChannelChainBrakes(props.channelId);
  const { pauses, brakes } = limitCardsFor(props, pausesQ.data ?? [], brakesQ.data ?? []);
  if (!pauses.length && !brakes.length) return null;
  const latest = latestPendingBrakes(brakesQ.data ?? []);
  return (
    <div className="mt-1.5 max-w-2xl space-y-1.5">
      {pauses.map((p) => (
        <LimitPauseCard key={p.id} pause={p} inChat />
      ))}
      {brakes.map((b) => (
        <ChainBrakeCard key={b.id} brake={b} inChat superseded={!latest.has(b.id)} />
      ))}
    </div>
  );
}

// ---- Notice Island (slot `notice.actions`): the same cards where the notification pops up ----------------

/** `limitPause=<id>` / `chainBrake=<id>` / `flowBudget=<flowId>` (PLQ-561 PR 7) in the link of a decision notification */
export function limitNoticeRef(notice: Pick<NoticeSlotProps['notice'], 'kind' | 'link'>): { kind: 'pause' | 'brake' | 'flow'; id: string } | null {
  // chat links come in as `decision`, run-page links as `approval` (notice-island/store.ts)
  if ((notice.kind !== 'approval' && notice.kind !== 'decision') || !notice.link) return null;
  const pause = /[?&]limitPause=([0-9a-f-]{36})/i.exec(notice.link);
  if (pause) return { kind: 'pause', id: pause[1]! };
  const brake = /[?&]chainBrake=([0-9a-f-]{36})/i.exec(notice.link);
  if (brake) return { kind: 'brake', id: brake[1]! };
  const flow = /[?&]flowBudget=([0-9a-f-]{36})/i.exec(notice.link);
  return flow ? { kind: 'flow', id: flow[1]! } : null;
}

export function LimitNoticeActions({ notice, onResolved }: NoticeSlotProps) {
  const ref = limitNoticeRef(notice);
  if (!ref) return null;
  if (ref.kind === 'flow') return <NoticeFlowBudget flowId={ref.id} onResolved={onResolved} />;
  return ref.kind === 'pause' ? <NoticePause id={ref.id} onResolved={onResolved} /> : <NoticeBrake id={ref.id} onResolved={onResolved} />;
}

function NoticePause({ id, onResolved }: { id: Id; onResolved: () => void }) {
  const q = useQuery({ queryKey: [...limitKeys.channelPausesAll, 'one', id], queryFn: async () => (await api.get<{ pause: LimitPause }>(`/api/agents/limit-pauses/${id}`)).pause });
  if (!q.data) return null;
  if (q.data.status !== 'pending' && q.data.status !== 'scheduled') return <p className="text-sm text-muted">{t('pause.notWaiting')}</p>;
  return (
    <div data-notice-replaces-body>
      <LimitPauseCard pause={q.data} inChat onDecided={onResolved} />
    </div>
  );
}

function NoticeBrake({ id, onResolved }: { id: Id; onResolved: () => void }) {
  const q = useQuery({ queryKey: [...limitKeys.channelBrakesAll, 'one', id], queryFn: async () => (await api.get<{ brake: ChainBrake }>(`/api/agents/chain-brakes/${id}`)).brake });
  if (!q.data) return null;
  if (q.data.status !== 'pending') return <p className="text-sm text-muted">{t('chain.notWaiting')}</p>;
  return (
    <div data-notice-replaces-body>
      <ChainBrakeCard brake={q.data} inChat onDecided={onResolved} />
    </div>
  );
}

/** Run page: the pause of a waiting run. */
export function RunLimitPause({ runId, blocked, className }: { runId: Id; blocked: boolean; className?: string }) {
  const q = useRunLimitPause(runId, blocked);
  if (!blocked || !q.data || (q.data.status !== 'pending' && q.data.status !== 'scheduled')) return null;
  return (
    <div className={className}>
      <LimitPauseCard pause={q.data} />
    </div>
  );
}

// ---- Settings → Agents → Autonomy and Chain brake (admins, PLQ-601) ---------------------------------

function useChainSettings(enabled = true) {
  const { org } = useSession();
  return useQuery({
    queryKey: limitKeys.chainSettings(org.id),
    enabled,
    queryFn: async () => (await api.get<{ settings: AgentChainSettings }>('/api/agents/chain-settings')).settings,
  });
}

function useChannels() {
  const { org } = useSession();
  return useQuery({
    queryKey: ['chat', 'channels', org.id, 'autonomy'],
    queryFn: async () => (await api.get('/api/chat/channels', chatChannelsResponseSchema)).channels.filter((c) => c.kind === 'public' || c.kind === 'private'),
    staleTime: 60_000,
  });
}

const clampInt = (v: string, min: number, max: number): number | null => {
  const n = Number(v);
  return Number.isInteger(n) && n >= min && n <= max ? n : null;
};

function LimitsFields({ value, onChange, idPrefix }: { value: { runs: string; percent: string }; onChange: (v: { runs: string; percent: string }) => void; idPrefix: string }) {
  return (
    <div className="grid grid-cols-2 gap-3">
      <Field label={t('settings.runs')} help={t('settings.runsHelp')}>
        {(p) => <Input {...p} id={`${idPrefix}-runs`} type="number" inputMode="numeric" min={1} max={100} value={value.runs} onChange={(e) => onChange({ ...value, runs: e.target.value })} />}
      </Field>
      <Field label={t('settings.percent')} help={t('settings.percentHelp')}>
        {(p) => <Input {...p} id={`${idPrefix}-pct`} type="number" inputMode="numeric" min={1} max={100} value={value.percent} onChange={(e) => onChange({ ...value, percent: e.target.value })} />}
      </Field>
    </div>
  );
}

const toForm = (l: AgentChainLimits) => ({ runs: String(l.maxRuns), percent: String(l.maxFiveHourPercent) });
const fromForm = (f: { runs: string; percent: string }): AgentChainLimits | null => {
  const maxRuns = clampInt(f.runs, 1, 100);
  const maxFiveHourPercent = clampInt(f.percent, 1, 100);
  return maxRuns !== null && maxFiveHourPercent !== null ? { maxRuns, maxFiveHourPercent } : null;
};

/** The Settings tab of the chain brake (PLQ-601: split from "Agent autonomy"). */
export const CHAIN_BRAKE_TAB = 'agents-chain-brake';
const CHAIN_BRAKE_SETTINGS = { to: '/settings', search: { tab: CHAIN_BRAKE_TAB } as never };

/** Settings → Autonomy: the org default level (PLQ-430: Ask / Auto; no org-wide Full). */
export function AgentAutonomyPanel() {
  return (
    <div className="space-y-6">
      <OrgAutonomyCard />
      {/* PLQ-601: old links to this tab (`?tab=agents-autonomy`) still land here; the brake has its own tab */}
      <p className="max-w-prose text-sm text-muted">
        {t('settings.brakeMoved')}{' '}
        <Link {...CHAIN_BRAKE_SETTINGS} className="font-medium text-link hover:text-link-hover hover:underline">
          {t('settings.openBrake')}
        </Link>
      </p>
    </div>
  );
}

/** Settings → Chain brake: the org limits, the channel exceptions and the note on the limit pause. */
export function ChainBrakePanel() {
  const brake = useServerCapability('chain-brake') !== false;
  return brake ? (
    <ChainBrakeForm />
  ) : (
    <ListSection title={t('settings.brake')}>
      <ListEmpty>{t('settings.unsupported')}</ListEmpty>
    </ListSection>
  );
}

/**
 * `channel.options`: the channel's chain brake, read-only (PLQ-601, f1 of PLQ-596). One row: the
 * limits in force and where they come from; admins get the link to Settings → Chain brake.
 */
export function ChannelChainBrakeRow({ channelId, archived }: ChannelSlotProps) {
  const supported = useServerCapability('chain-brake') !== false;
  const { hasRole } = useSession();
  const settingsQ = useChainSettings(supported && !archived);
  const settings = settingsQ.data;
  if (!supported || archived || !settings) return null;
  const exception = settings.channels.find((c) => c.channelId === channelId);
  const limits = exception?.limits ?? settings.org;
  return (
    <section aria-label={t('channel.title')} className="pb-3 text-sm">
      <h3 className="flex min-h-control-md items-center gap-2 font-semibold text-fg">
        <Gauge aria-hidden className="size-4 shrink-0 text-subtle" />
        <span className="min-w-0 flex-1 truncate">{t('channel.title')}</span>
        <span className="shrink-0 text-xs font-normal text-muted">{t(exception ? 'channel.sourceException' : 'channel.sourceOrg')}</span>
      </h3>
      <p className="pl-6 text-xs text-muted">
        <span className="tabular-nums">{t('settings.exceptionLimits', { runs: limits.maxRuns, percent: limits.maxFiveHourPercent })}</span>
        {'. '}
        {hasRole('admin') ? (
          <Link {...CHAIN_BRAKE_SETTINGS} className="font-medium text-link hover:text-link-hover hover:underline">
            {t('channel.change')}
          </Link>
        ) : (
          t('channel.adminChanges')
        )}
      </p>
    </section>
  );
}

function ChainBrakeForm() {
  const { org } = useSession();
  const qc = useQueryClient();
  const settingsQ = useChainSettings();
  const channelsQ = useChannels();
  const [form, setForm] = useState<{ runs: string; percent: string } | null>(null);
  const [adding, setAdding] = useState(false);
  const [newChannel, setNewChannel] = useState<Id | ''>('');
  const [newLimits, setNewLimits] = useState(toForm(DEFAULT_AGENT_CHAIN_LIMITS));
  const addFormId = useId();
  const save = useMutation({
    mutationFn: (body: { org?: AgentChainLimits; channels?: { channelId: Id; limits: AgentChainLimits | null }[] }) => api.put<{ settings: AgentChainSettings }>('/api/agents/chain-settings', body),
    onSuccess: ({ settings }) => {
      qc.setQueryData(limitKeys.chainSettings(org.id), settings);
      toast.success(t('settings.saved'));
    },
    onError: (err) => toast.error(t('saveFailed'), { description: (err as Error).message }),
  });

  if (settingsQ.isLoading) return <Spinner />;
  const settings = settingsQ.data;
  if (!settings) return <p className="text-sm text-danger">{t('settings.loadFailed')}</p>;
  const current = form ?? toForm(settings.org);
  const parsed = fromForm(current);
  const overridden = new Set(settings.channels.map((c) => c.channelId));
  const free = (channelsQ.data ?? []).filter((c) => !overridden.has(c.id));
  const parsedNew = fromForm(newLimits);
  const addingException = save.isPending && Boolean(save.variables?.channels?.[0]?.limits);
  const closeAdd = () => {
    setAdding(false);
    setNewChannel('');
    setNewLimits(toForm(DEFAULT_AGENT_CHAIN_LIMITS));
  };
  const addButton = (
    <Button variant={settings.channels.length ? 'outline' : 'primary'} icon={<Plus className="size-4" />} onClick={() => setAdding(true)}>
      {t('settings.addException')}
    </Button>
  );

  return (
    <div className="space-y-8">
      <ListSection title={t('settings.brake')} description={t('settings.brakeHelp')}>
        {/* the form sits in the faint well, its actions in the well's footer row (DESIGN.md "Settings sections") */}
        <SettingsWell
          actionsStart={settings.orgIsDefault ? t('settings.defaults', { runs: DEFAULT_AGENT_CHAIN_LIMITS.maxRuns, percent: DEFAULT_AGENT_CHAIN_LIMITS.maxFiveHourPercent }) : t('settings.sameChain')}
          actions={
            <Button
              variant="primary"
              disabled={!parsed || save.isPending}
              loading={save.isPending && !save.variables?.channels}
              onClick={() => parsed && save.mutate({ org: parsed }, { onSuccess: () => setForm(null) })}
            >
              {t('save')}
            </Button>
          }
        >
          <LimitsFields idPrefix="chain-org" value={current} onChange={setForm} />
        </SettingsWell>
      </ListSection>

      <ListSection title={t('settings.exceptions')} description={t('settings.exceptionsHelp')} actions={settings.channels.length > 0 && addButton}>
        {settings.channels.length === 0 ? (
          <ListEmpty action={addButton}>{t('settings.noExceptions')}</ListEmpty>
        ) : (
          <ListGroup aria-label={t('settings.exceptions')}>
            {settings.channels.map((c) => (
              <ListRow
                key={c.channelId}
                leading={<Hash className="text-muted" aria-hidden />}
                title={c.channelName}
                description={<span className="tabular-nums">{t('settings.exceptionLimits', { runs: c.limits.maxRuns, percent: c.limits.maxFiveHourPercent })}</span>}
                actions={
                  <Button variant="ghost" icon={<X className="size-4" />} disabled={save.isPending} onClick={() => save.mutate({ channels: [{ channelId: c.channelId, limits: null }] })}>
                    {t('delete')}
                  </Button>
                }
              />
            ))}
          </ListGroup>
        )}
      </ListSection>

      <p className="max-w-prose text-sm text-muted">{t('settings.pauseNote', { percent: LIMIT_PAUSE_PERCENT })}</p>

      {/* D63: the new exception is a dialog form, [Cancel] [Add an exception] in the footer */}
      <Dialog
        open={adding}
        onClose={closeAdd}
        persistent={addingException}
        title={t('settings.addException')}
        description={t('settings.exceptionsHelp')}
        footer={
          <>
            <Button variant="ghost" onClick={closeAdd} disabled={addingException}>
              {t('cancel')}
            </Button>
            <Button type="submit" form={addFormId} variant="primary" disabled={!newChannel || !parsedNew || (save.isPending && !addingException)} loading={addingException}>
              {t('settings.addException')}
            </Button>
          </>
        }
      >
        <form
          id={addFormId}
          className="space-y-4"
          aria-label={t('settings.addException')}
          onSubmit={(e) => {
            e.preventDefault();
            if (newChannel && parsedNew) save.mutate({ channels: [{ channelId: newChannel, limits: parsedNew }] }, { onSuccess: closeAdd });
          }}
        >
          <Field label={t('settings.channel')}>
            {(p) => (
              <Select {...p} value={newChannel} onChange={(e) => setNewChannel(e.target.value)} data-autofocus>
                <option value="">{t('settings.pickChannel')}</option>
                {free.map((c) => (
                  <option key={c.id} value={c.id}>
                    #{c.name}
                  </option>
                ))}
              </Select>
            )}
          </Field>
          <LimitsFields idPrefix="chain-new" value={newLimits} onChange={setNewLimits} />
        </form>
      </Dialog>
    </div>
  );
}
