import { chatChannelsResponseSchema } from '@hive/contracts';
import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowRight, CircleCheck, CircleSlash, Forward, PauseCircle, Play, RotateCcw, Timer, Waypoints, X } from 'lucide-react';
import { DEFAULT_AGENT_CHAIN_LIMITS, LIMIT_PAUSE_PERCENT, type AgentChainLimits, type AgentChainSettings, type ChainBrake, type Id, type LimitPause, type LimitPauseAction } from '@hive/contracts';
import { api, HandoffDialog, useServerCapability, useSession, useWsEvent, type ChatMessageSlotProps, type NoticeSlotProps } from '@/shell';
import { Badge, Button, Card, CardHeader, cn, Field, formatRenewsAt, formatRenewsIn, Input, Select, Spinner, toast } from '@/ui';
import { formatCost, relativeTime } from './format';
import { OrgAutonomyCard } from './autonomy';

/**
 * F7: the pause card ("Paused at 95% of the limit") and F12: the chain brake card ("Agents
 * have been talking to each other for N steps"). Both wait for a person: a neutral card with the amber
 * `waiting` chip (docs/DESIGN.md), shown under the agent's reply in the conversation, on the run
 * page and as decisions on the Dashboard. Settings: Settings → Agents → "Agent autonomy" (admins).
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
    void qc.invalidateQueries({ queryKey: ['dashboard'] });
  };
}

/** Keeps the cards fresh from WS events (mounted once in the agents module background). */
export function LimitGuardRealtime() {
  const invalidate = useInvalidateLimitCards();
  useWsEvent('agent.limit_pause.changed', invalidate);
  useWsEvent('agent.chain_brake.changed', invalidate);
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

const PAUSE_DONE: Record<LimitPauseAction, string> = {
  continue: 'Agent kontynuuje na pozostałym limicie',
  after_reset: 'Agent wznowi pracę po odnowieniu limitu',
  handed_off: 'Przekazano do wykonania',
  cancel: 'Anulowano wstrzymaną pracę',
};

const PAUSE_OUTCOME: Partial<Record<LimitPause['status'], { icon: typeof CircleCheck; text: string }>> = {
  continued: { icon: Play, text: 'Kontynuowano na pozostałym limicie' },
  resumed: { icon: Play, text: 'Wznowiono po odnowieniu limitu' },
  handed_off: { icon: Forward, text: 'Przekazano do wykonania innej osobie' },
  cancelled: { icon: CircleSlash, text: 'Anulowano wstrzymaną pracę' },
};

/** PLQ-436: the same outcomes of a run a restart interrupted */
const RESTART_OUTCOME: Partial<Record<LimitPause['status'], { icon: typeof CircleCheck; text: string }>> = {
  continued: { icon: Play, text: 'Kontynuowano po restarcie' },
  cancelled: { icon: CircleSlash, text: 'Anulowano pracę przerwaną przez restart' },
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
    const t = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(t);
  }, []);
  return now;
}

/** "4% left · resets today 17:30 (in 2 h 10 min)" */
export function pauseLimitLine(pause: Pick<LimitPause, 'usedPercent' | 'resetsAt' | 'windowLabel'>, now = Date.now()): string {
  const left = Math.max(0, 100 - pause.usedPercent);
  const at = formatRenewsAt(pause.resetsAt, now);
  const inText = formatRenewsIn(pause.resetsAt, now);
  return [`${pause.windowLabel}: zostało ${left}%`, at ? `odnowi się ${at}${inText ? ` (${inText.replace(/^odnowi się /, '')})` : ''}` : 'czas odnowienia nieznany'].join(' · ');
}

export function LimitPauseCard({ pause, inChat = false, onDecided }: { pause: LimitPause; inChat?: boolean; onDecided?: () => void }) {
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
          toast.success(restart && action === 'continue' ? 'Agent kontynuuje przerwaną pracę' : restart && action === 'cancel' ? 'Anulowano przerwaną pracę' : PAUSE_DONE[action]);
          onDecided?.();
        },
        onError: (err) => toast.error('Nie udało się zapisać decyzji', { description: (err as Error).message }),
      },
    );
  const scheduled = pause.status === 'scheduled';
  const left = Math.max(0, 100 - pause.usedPercent);
  const whose = pause.payerId === user.id ? 'Twój limit Claude' : `Limit Claude: ${pause.payerName ?? 'wykonawca'}`;
  const busy = decide.isPending;

  if (restart) return <RestartPause pause={pause} inChat={inChat} canDecide={canDecide} busy={busy} pending={decide.variables?.action ?? null} onDecide={run} />;

  return (
    <section aria-label={`${pause.agentName}: wstrzymano przy ${LIMIT_PAUSE_PERCENT}% limitu`} className={cn('rounded-xl border border-border bg-surface shadow-raised', inChat ? 'p-3' : 'p-4')}>
      <div className="flex items-start gap-3">
        <PauseCircle className="mt-0.5 size-5 shrink-0 text-waiting-ink" aria-hidden />
        <div className="min-w-0 flex-1 space-y-2">
          <div>
            <p className="text-xs text-muted">
              {pause.agentName} · zatrzymał pracę między krokami · {relativeTime(pause.createdAt)}
            </p>
            <p className="font-medium text-fg">Wstrzymano przy {LIMIT_PAUSE_PERCENT}% limitu</p>
            <p className="text-sm text-muted">
              {whose} · <span className="tabular-nums">{pauseLimitLine(pause, now)}</span>
            </p>
            <div className="mt-1.5 flex flex-wrap gap-1">
              {scheduled ? (
                <Badge tone="info">
                  <Timer aria-hidden /> Wznowi się {formatRenewsAt(pause.resumeAt, now) || 'po odnowieniu'}
                </Badge>
              ) : (
                <Badge tone="waiting">{canDecide ? 'Czeka na Ciebie' : 'Czeka na decyzję'}</Badge>
              )}
            </div>
          </div>
          <p className="text-sm text-fg/85">
            {scheduled ? 'Agent sam wznowi pracę, gdy limit się odnowi. Możesz też kontynuować od razu.' : 'Nic nie przepadło: agent zaczeka z dotychczasową pracą, aż zdecydujesz, co dalej.'}
          </p>
          {canDecide ? (
            <div className="flex flex-wrap items-center gap-1.5">
              <Button
                size="sm"
                variant="primary"
                icon={<Play className="size-4" />}
                loading={busy && decide.variables?.action === 'continue'}
                disabled={busy}
                title={`Agent zużyje pozostałe ${left}% limitu`}
                onClick={() => run('continue')}
              >
                Kontynuuj teraz
              </Button>
              {!scheduled && (
                <Button size="sm" variant="outline" icon={<Forward className="size-4" />} disabled={busy} onClick={() => setHandoff(true)}>
                  Zleć wykonanie…
                </Button>
              )}
              {!scheduled && (
                <Button size="sm" variant="ghost" icon={<Timer className="size-4" />} loading={busy && decide.variables?.action === 'after_reset'} disabled={busy} onClick={() => run('after_reset')}>
                  Wznów po odnowieniu
                </Button>
              )}
              <Button size="sm" variant="ghost" icon={<X className="size-4" />} loading={busy && decide.variables?.action === 'cancel'} disabled={busy} onClick={() => run('cancel')}>
                Anuluj
              </Button>
            </div>
          ) : (
            <p className="text-xs text-muted">Zdecyduje osoba, która uruchomiła agenta, albo {pause.payerName ?? 'osoba płacąca limitem'}.</p>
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
    <section aria-label={`${pause.agentName}: przerwane przez restart`} className={cn('rounded-xl border border-border bg-surface shadow-raised', inChat ? 'p-3' : 'p-4')}>
      <div className="flex items-start gap-3">
        <RotateCcw className="mt-0.5 size-5 shrink-0 text-waiting-ink" aria-hidden />
        <div className="min-w-0 flex-1 space-y-2">
          <div>
            <p className="text-xs text-muted">
              {pause.agentName} · {relativeTime(pause.createdAt)}
            </p>
            <p className="font-medium text-fg">Przerwane przez restart</p>
            <div className="mt-1.5 flex flex-wrap gap-1">
              <Badge tone="waiting">{canDecide ? 'Czeka na Ciebie' : 'Czeka na decyzję'}</Badge>
            </div>
          </div>
          <p className="text-sm text-fg/85">Serwer Hive5 albo Hive5 Core zrestartował się w trakcie pracy. Agent nie wznowi jej sam — kontynuuje od miejsca przerwania, gdy klikniesz „Kontynuuj”.</p>
          {canDecide ? (
            <div className="flex flex-wrap items-center gap-1.5">
              <Button size="sm" variant="primary" icon={<Play className="size-4" />} loading={busy && pending === 'continue'} disabled={busy} onClick={() => onDecide('continue')}>
                Kontynuuj
              </Button>
              <Button size="sm" variant="ghost" icon={<X className="size-4" />} loading={busy && pending === 'cancel'} disabled={busy} onClick={() => onDecide('cancel')}>
                Anuluj
              </Button>
            </div>
          ) : (
            <p className="text-xs text-muted">Zdecyduje osoba, która uruchomiła agenta.</p>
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
  const parts = [`koszt dotąd ${formatCost(brake.costUsd)}`];
  const label = chainProviderLabel(brake.provider);
  if (brake.percentUsed !== null) parts.push(`${brake.percentUsed}% okna 5 h ${label} (próg ${brake.allowedPercent}%)`);
  else if (brake.payerFiveHourPercent != null) parts.push(`okno 5 h ${label}: ${brake.payerFiveHourPercent}% użyte (udziału łańcucha nie zmierzono)`);
  else parts.push(`limit ${label}: nieznane`);
  parts.push(`${brake.runCount} z ${brake.allowedRuns} przebiegów`);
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
        <span>{brake.pendingAgentNames.join(', ')} też czeka — decyzja w najnowszej karcie tego łańcucha.</span>
      </p>
    );
  }

  if (brake.status !== 'pending') {
    return (
      <p className="flex items-center gap-1.5 text-xs text-muted">
        {brake.status === 'continued' ? <Play className="size-3.5 shrink-0" aria-hidden /> : <CircleSlash className="size-3.5 shrink-0" aria-hidden />}
        <span>
          {brake.status === 'continued' ? `Łańcuch agentów kontynuowany (+${brake.grant})` : 'Łańcuch agentów zatrzymany'}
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
          toast.success(action === 'continue' ? `Agenci mogą wykonać jeszcze ${brake.grant} przebiegów` : 'Zatrzymano łańcuch agentów');
          onDecided?.();
        },
        onError: (err) => toast.error('Nie udało się zapisać decyzji', { description: (err as Error).message }),
      },
    );
  const hidden = Math.max(0, brake.steps.length - CHAIN_VISIBLE);
  const steps = all ? brake.steps : brake.steps.slice(hidden);
  const lastAgent = brake.steps.at(-1)?.agentName ?? '';

  return (
    <section aria-label={`Agenci rozmawiają ze sobą od ${brake.runCount} kroków`} className={cn('rounded-xl border border-border bg-surface shadow-raised', inChat ? 'p-3' : 'p-4')}>
      <div className="flex items-start gap-3">
        <Waypoints className="mt-0.5 size-5 shrink-0 text-waiting-ink" aria-hidden />
        <div className="min-w-0 flex-1 space-y-2">
          <div>
            <p className="text-xs text-muted">Łańcuch agentów bez wiadomości człowieka · {relativeTime(brake.createdAt)}</p>
            <p className="font-medium text-balance text-fg">Agenci rozmawiają ze sobą od {brake.runCount} kroków — kontynuować?</p>
            <p className="text-sm text-muted tabular-nums">{chainCostLine(brake)}</p>
            <div className="mt-1.5 flex flex-wrap gap-1">
              <Badge tone="waiting">{canDecide ? 'Czeka na Ciebie' : 'Czeka na decyzję'}</Badge>
              <Badge tone="neutral">{brake.reason === 'percent' ? 'próg limitu 5 h' : 'próg liczby przebiegów'}</Badge>
            </div>
          </div>
          <ol className="space-y-0.5 text-sm" aria-label="Kto kogo wywołał">
            {hidden > 0 && !all && (
              <li>
                <button type="button" className="text-xs text-muted underline-offset-2 hover:text-fg hover:underline" onClick={() => setAll(true)}>
                  Pokaż {hidden} wcześniejsze kroki
                </button>
              </li>
            )}
            {steps.map((s) => (
              <li key={s.runId} className="flex min-w-0 items-center gap-1.5">
                <span className="truncate text-muted">{s.calledBy.name}</span>
                <ArrowRight className="size-3.5 shrink-0 text-subtle" aria-label="wywołał" />
                <span className="truncate font-medium text-fg">{s.agentName}</span>
                {s.costUsd > 0 && <span className="shrink-0 text-xs text-subtle tabular-nums">{formatCost(s.costUsd)}</span>}
              </li>
            ))}
            {brake.pendingAgentNames.length > 0 && (
              <li className="flex min-w-0 items-center gap-1.5">
                <span className="truncate text-muted">{lastAgent}</span>
                <ArrowRight className="size-3.5 shrink-0 text-subtle" aria-label="chce wywołać" />
                <span className="truncate font-medium text-waiting-ink">{brake.pendingAgentNames.join(', ')}</span>
                <span className="shrink-0 text-xs text-muted">czeka</span>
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
                Kontynuuj (+{brake.grant})
              </Button>
              <Button
                size="sm"
                variant="ghost"
                icon={<CircleSlash className="size-4" />}
                loading={decide.isPending && decide.variables?.action === 'stop'}
                disabled={decide.isPending}
                onClick={() => run('stop')}
              >
                Zatrzymaj łańcuch
              </Button>
            </div>
          ) : (
            <p className="text-xs text-muted">Zdecyduje {brake.payerName ?? 'osoba, na której limicie pracują agenci'} albo administrator.</p>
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

/** `limitPause=<id>` / `chainBrake=<id>` in the link of a decision notification */
export function limitNoticeRef(notice: Pick<NoticeSlotProps['notice'], 'kind' | 'link'>): { kind: 'pause' | 'brake'; id: string } | null {
  // chat links come in as `decision`, run-page links as `approval` (notice-island/store.ts)
  if ((notice.kind !== 'approval' && notice.kind !== 'decision') || !notice.link) return null;
  const pause = /[?&]limitPause=([0-9a-f-]{36})/i.exec(notice.link);
  if (pause) return { kind: 'pause', id: pause[1]! };
  const brake = /[?&]chainBrake=([0-9a-f-]{36})/i.exec(notice.link);
  return brake ? { kind: 'brake', id: brake[1]! } : null;
}

export function LimitNoticeActions({ notice, onResolved }: NoticeSlotProps) {
  const ref = limitNoticeRef(notice);
  if (!ref) return null;
  return ref.kind === 'pause' ? <NoticePause id={ref.id} onResolved={onResolved} /> : <NoticeBrake id={ref.id} onResolved={onResolved} />;
}

function NoticePause({ id, onResolved }: { id: Id; onResolved: () => void }) {
  const q = useQuery({ queryKey: [...limitKeys.channelPausesAll, 'one', id], queryFn: async () => (await api.get<{ pause: LimitPause }>(`/api/agents/limit-pauses/${id}`)).pause });
  if (!q.data) return null;
  if (q.data.status !== 'pending' && q.data.status !== 'scheduled') return <p className="text-sm text-muted">Ta wstrzymana praca nie czeka już na decyzję.</p>;
  return (
    <div data-notice-replaces-body>
      <LimitPauseCard pause={q.data} inChat onDecided={onResolved} />
    </div>
  );
}

function NoticeBrake({ id, onResolved }: { id: Id; onResolved: () => void }) {
  const q = useQuery({ queryKey: [...limitKeys.channelBrakesAll, 'one', id], queryFn: async () => (await api.get<{ brake: ChainBrake }>(`/api/agents/chain-brakes/${id}`)).brake });
  if (!q.data) return null;
  if (q.data.status !== 'pending') return <p className="text-sm text-muted">Ten łańcuch agentów nie czeka już na decyzję.</p>;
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

// ---- Settings → Agents → Agent autonomy (admins) ---------------------------------------------------

function useChainSettings() {
  const { org } = useSession();
  return useQuery({
    queryKey: limitKeys.chainSettings(org.id),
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
      <Field label="Przebiegi bez człowieka" help="1–100. Potem łańcuch pyta, czy kontynuować.">
        {(p) => <Input {...p} id={`${idPrefix}-runs`} type="number" inputMode="numeric" min={1} max={100} value={value.runs} onChange={(e) => onChange({ ...value, runs: e.target.value })} />}
      </Field>
      <Field label="Udział okna 5 h (%)" help="1–100. Liczony od pierwszego wywołania agent → agent, osobno dla okna Claude i Codex (dostawcy agenta, który pracuje).">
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

export function AgentAutonomyPanel() {
  const brake = useServerCapability('chain-brake') !== false;
  return (
    <div className="space-y-4">
      {/* PLQ-430: the org default level (Ask / Auto — no org-wide Full) */}
      <OrgAutonomyCard />
      {brake ? (
        <AgentAutonomyForm />
      ) : (
        <Card>
          <CardHeader
            title="Hamulec łańcucha agentów"
            description="Ten serwer Hive5 nie obsługuje jeszcze hamulca łańcucha ani pauzy przy limicie. Poproś administratora o aktualizację serwera, aby je ustawić."
          />
        </Card>
      )}
    </div>
  );
}

function AgentAutonomyForm() {
  const { org } = useSession();
  const qc = useQueryClient();
  const settingsQ = useChainSettings();
  const channelsQ = useChannels();
  const [form, setForm] = useState<{ runs: string; percent: string } | null>(null);
  const [newChannel, setNewChannel] = useState<Id | ''>('');
  const [newLimits, setNewLimits] = useState(toForm(DEFAULT_AGENT_CHAIN_LIMITS));
  const save = useMutation({
    mutationFn: (body: { org?: AgentChainLimits; channels?: { channelId: Id; limits: AgentChainLimits | null }[] }) => api.put<{ settings: AgentChainSettings }>('/api/agents/chain-settings', body),
    onSuccess: ({ settings }) => {
      qc.setQueryData(limitKeys.chainSettings(org.id), settings);
      toast.success('Zapisano ustawienia autonomii');
    },
    onError: (err) => toast.error('Nie udało się zapisać', { description: (err as Error).message }),
  });

  if (settingsQ.isLoading) return <Spinner />;
  const settings = settingsQ.data;
  if (!settings) return <p className="text-sm text-danger">Nie udało się wczytać ustawień.</p>;
  const current = form ?? toForm(settings.org);
  const parsed = fromForm(current);
  const overridden = new Set(settings.channels.map((c) => c.channelId));
  const free = (channelsQ.data ?? []).filter((c) => !overridden.has(c.id));
  const parsedNew = fromForm(newLimits);

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader
          title="Hamulec łańcucha agentów"
          description="Gdy agenci wywołują się nawzajem bez wiadomości człowieka, po tylu przebiegach albo takim udziale 5-godzinnego limitu osoby, która płaci, łańcuch zatrzymuje się i pyta w rozmowie, czy kontynuować."
        />
        <div className="space-y-3 p-4">
          <LimitsFields idPrefix="chain-org" value={current} onChange={setForm} />
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs text-muted">
              {settings.orgIsDefault
                ? `Domyślnie: ${DEFAULT_AGENT_CHAIN_LIMITS.maxRuns} przebiegów albo ${DEFAULT_AGENT_CHAIN_LIMITS.maxFiveHourPercent}% okna 5 h.`
                : 'Liczą się tylko przebiegi na limicie tej samej osoby w tym samym łańcuchu.'}
            </p>
            <Button
              variant="primary"
              disabled={!parsed || save.isPending}
              loading={save.isPending && !save.variables?.channels}
              onClick={() => parsed && save.mutate({ org: parsed }, { onSuccess: () => setForm(null) })}
            >
              Zapisz
            </Button>
          </div>
        </div>
      </Card>

      <Card>
        <CardHeader title="Wyjątki dla kanałów" description="Kanał może mieć własne progi, np. niższe tam, gdzie agenci pracują bez nadzoru." />
        <div className="space-y-3 p-4">
          {settings.channels.length === 0 ? (
            <p className="text-sm text-muted">Brak wyjątków — wszystkie kanały używają ustawień organizacji.</p>
          ) : (
            <ul className="divide-y divide-border rounded-lg border border-border">
              {settings.channels.map((c) => (
                <li key={c.channelId} className="flex flex-wrap items-center gap-3 px-3 py-2 text-sm">
                  <span className="min-w-0 flex-1 truncate font-medium">#{c.channelName}</span>
                  <span className="text-muted tabular-nums">
                    {c.limits.maxRuns} przebiegów · {c.limits.maxFiveHourPercent}% okna 5 h
                  </span>
                  <Button size="sm" variant="ghost" icon={<X className="size-4" />} disabled={save.isPending} onClick={() => save.mutate({ channels: [{ channelId: c.channelId, limits: null }] })}>
                    Usuń
                  </Button>
                </li>
              ))}
            </ul>
          )}
          <div className="space-y-3 rounded-lg border border-border p-3">
            <Field label="Kanał">
              {(p) => (
                <Select {...p} value={newChannel} onChange={(e) => setNewChannel(e.target.value)}>
                  <option value="">— wybierz kanał —</option>
                  {free.map((c) => (
                    <option key={c.id} value={c.id}>
                      #{c.name}
                    </option>
                  ))}
                </Select>
              )}
            </Field>
            <LimitsFields idPrefix="chain-new" value={newLimits} onChange={setNewLimits} />
            <div className="flex justify-end">
              <Button
                variant="outline"
                disabled={!newChannel || !parsedNew || save.isPending}
                loading={save.isPending && Boolean(save.variables?.channels?.[0]?.limits)}
                onClick={() =>
                  newChannel &&
                  parsedNew &&
                  save.mutate(
                    { channels: [{ channelId: newChannel, limits: parsedNew }] },
                    {
                      onSuccess: () => {
                        setNewChannel('');
                        setNewLimits(toForm(DEFAULT_AGENT_CHAIN_LIMITS));
                      },
                    },
                  )
                }
              >
                Dodaj wyjątek
              </Button>
            </div>
          </div>
        </div>
      </Card>

      <p className="max-w-prose px-1 text-sm text-muted">
        Pauza przy limicie działa zawsze: długa praca agenta zatrzymuje się między krokami, gdy limit Claude osoby, która płaci (5 h albo tydzień), dojdzie do {LIMIT_PAUSE_PERCENT}%. Karta w rozmowie
        i na Pulpicie pozwala kontynuować, zlecić wykonanie komuś innemu albo wznowić pracę po odnowieniu limitu.
      </p>
    </div>
  );
}
