import { useId, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, ChevronRight, CircleSlash, ListChecks, PencilLine, X } from 'lucide-react';
import { MAX_PLAN_FEEDBACK_CHARS, planFirstSupport, type Id, type PlanFirstChannelSetting, type PlanFirstSupport, type ProviderInfo, type RunPlan, type RunPlanAction } from '@hive/contracts';
import { api, useServerCapability, useSession, useWsEvent, type ChannelSlotProps, type ChatMessageSlotProps, type DecisionSlotProps, type NoticeSlotProps } from '@/shell';
import { Badge, Button, cn, Markdown, Spinner, Switch, Textarea, toast } from '@/ui';
import { relativeTime } from './format';

/**
 * PLQ-433 "Plan first" (D35): the plan card. A plan-first agent works read-only until a person
 * approves its plan; the card waits for that person (amber `waiting` chip on a neutral card,
 * docs/DESIGN.md) under the agent's reply in the conversation, on the run page and in the
 * Notice Island. "Approve plan" continues the same run with the agent's normal permissions,
 * "Revise plan" sends feedback back (still read-only), "Reject" ends the run.
 */

export const planKeys = {
  all: ['agents', 'plans'] as const,
  channel: (channelId: Id) => ['agents', 'plans', 'channel', channelId] as const,
  run: (runId: Id) => ['agents', 'plans', 'run', runId] as const,
  one: (id: Id) => ['agents', 'plans', 'one', id] as const,
  channelSetting: (channelId: Id) => ['agents', 'plan-first', 'channel', channelId] as const,
};

// PLQ-421: on a server without `plan-first` there is nothing to fetch
const usePlanFirstSupported = () => useServerCapability('plan-first') !== false;

export function useChannelPlans(channelId: Id) {
  const supported = usePlanFirstSupported();
  return useQuery({
    queryKey: planKeys.channel(channelId),
    enabled: supported,
    queryFn: async () => (await api.get<{ plans: RunPlan[] }>(`/api/agents/plans/channel/${channelId}`)).plans,
    staleTime: 30_000,
  });
}

export function useRunPlans(runId: Id, enabled = true) {
  const supported = usePlanFirstSupported();
  return useQuery({
    queryKey: planKeys.run(runId),
    enabled: enabled && supported,
    queryFn: async () => (await api.get<{ plans: RunPlan[] }>(`/api/agents/runs/${runId}/plans`)).plans,
    staleTime: 30_000,
  });
}

function useInvalidatePlans() {
  const qc = useQueryClient();
  return () => void qc.invalidateQueries({ queryKey: planKeys.all });
}

/** Keeps the cards fresh from WS events (mounted once in the agents module background). */
export function PlanRealtime() {
  const invalidate = useInvalidatePlans();
  const qc = useQueryClient();
  useWsEvent('agent.plan.changed', invalidate);
  useWsEvent('agent.plan_first.channel_changed', ({ setting }) => qc.setQueryData(planKeys.channelSetting(setting.channelId), setting));
  return null;
}

type Decision = { action: 'approve' } | { action: 'revise'; feedback: string } | { action: 'reject'; reason?: string };

function useDecidePlan() {
  const invalidate = useInvalidatePlans();
  return useMutation({
    mutationFn: (input: { plan: Pick<RunPlan, 'id' | 'version'> } & Decision) => {
      const { plan, ...decision } = input;
      return api.post<{ plan: RunPlan }>(`/api/agents/plans/${plan.id}/decide`, { ...decision, version: plan.version });
    },
    onSuccess: invalidate,
  });
}

/** the person behind the run, or an admin (same rule as the server) */
export function useCanDecidePlan(plan: Pick<RunPlan, 'actingUserId'>): boolean {
  const { user, hasRole } = useSession();
  return plan.actingUserId === user.id || hasRole('admin');
}

const DONE: Record<RunPlanAction, string> = {
  approve: 'Plan zatwierdzony — agent pracuje dalej',
  revise: 'Uwagi wysłane — agent poprawia plan',
  reject: 'Plan odrzucony',
};

/** One line for a decided version: what happened, who, when. */
export function planOutcome(plan: Pick<RunPlan, 'status' | 'version' | 'decidedBy' | 'feedback'>, viewerId?: Id): string {
  const who = plan.decidedBy ? (plan.decidedBy.id === viewerId ? 'Ty' : plan.decidedBy.name) : null;
  const by = who ? ` · ${who}` : '';
  switch (plan.status) {
    case 'approved':
      return `Plan v${plan.version} zatwierdzony${by}`;
    case 'revision_requested':
      return `Plan v${plan.version}: poprawki${by}${plan.feedback ? ` — „${plan.feedback}”` : ''}`;
    case 'rejected':
      return `Plan v${plan.version} odrzucony${by}${plan.feedback ? ` — ${plan.feedback}` : ''}`;
    case 'cancelled':
      return `Plan v${plan.version} bez decyzji (przebieg się zakończył)`;
    case 'pending':
      return `Plan v${plan.version} czeka na decyzję`;
  }
}

function PlanOutcomeLine({ plan, showPlan = true }: { plan: RunPlan; showPlan?: boolean }) {
  const { user } = useSession();
  const Icon = plan.status === 'approved' ? Check : plan.status === 'revision_requested' ? PencilLine : CircleSlash;
  return (
    <details className="group/plan rounded-lg border border-border bg-surface-2/60 text-sm text-muted">
      <summary className={cn('flex min-w-0 list-none items-center gap-2 px-3 py-1.5 select-none [&::-webkit-details-marker]:hidden', showPlan && 'cursor-pointer hover:text-fg')}>
        <Icon className={cn('size-4 shrink-0', plan.status === 'approved' && 'text-success')} aria-hidden />
        <span className="min-w-0 flex-1 truncate">
          <span className="font-medium text-fg">{planOutcome(plan, user.id)}</span>
        </span>
        {plan.decidedAt && <span className="shrink-0 text-xs text-subtle">{relativeTime(plan.decidedAt)}</span>}
        {showPlan && <ChevronRight className="size-3.5 shrink-0 transition-transform group-open/plan:rotate-90" aria-hidden />}
      </summary>
      {showPlan && (
        <div className="max-h-80 overflow-y-auto border-t border-border px-3 py-2 text-fg scrollbar-thin">
          <Markdown>{plan.markdown}</Markdown>
        </div>
      )}
    </details>
  );
}

/**
 * The plan card: pending → the plan and the three decisions; decided → one outcome line (the plan
 * stays readable under it).
 */
export function PlanCard({ plan, inChat = false, bare = false, onDecided }: { plan: RunPlan; inChat?: boolean; bare?: boolean; onDecided?: () => void }) {
  const decide = useDecidePlan();
  const canDecide = useCanDecidePlan(plan);
  const [mode, setMode] = useState<'idle' | 'revise' | 'reject'>('idle');
  const [text, setText] = useState('');
  const fieldId = useId();

  if (plan.status !== 'pending') return <PlanOutcomeLine plan={plan} />;

  const run = (decision: Decision) =>
    decide.mutate(
      { plan, ...decision },
      {
        onSuccess: () => {
          toast.success(DONE[decision.action]);
          setMode('idle');
          setText('');
          onDecided?.();
        },
        onError: (err) => toast.error('Nie udało się zapisać decyzji', { description: (err as Error).message }),
      },
    );
  const busy = decide.isPending;
  const feedback = text.trim();

  return (
    <section
      aria-label={`${plan.agentName}: plan do akceptacji (wersja ${plan.version})`}
      className={cn(!bare && 'rounded-xl border border-border bg-surface shadow-raised', !bare && (inChat ? 'p-3' : 'p-4'))}
    >
      <div className="flex items-start gap-3">
        {!bare && <ListChecks className="mt-0.5 size-5 shrink-0 text-waiting-ink" aria-hidden />}
        <div className="min-w-0 flex-1 space-y-2">
          <div>
            <p className="text-xs text-muted">
              {plan.agentName} · najpierw plan · {relativeTime(plan.createdAt)}
            </p>
            <p className="font-medium text-balance text-fg">Plan do akceptacji{plan.version > 1 ? ` — wersja ${plan.version}` : ''}</p>
            <div className="mt-1.5 flex flex-wrap gap-1">
              <Badge tone="waiting">{canDecide ? 'Czeka na Ciebie' : 'Czeka na decyzję'}</Badge>
              <Badge tone="neutral">tylko do odczytu</Badge>
            </div>
          </div>
          <div className={cn('overflow-y-auto rounded-lg bg-surface-2 p-3 text-sm scrollbar-thin', inChat ? 'max-h-72' : 'max-h-[28rem]')}>
            <Markdown>{plan.markdown}</Markdown>
          </div>
          {!canDecide ? (
            <p className="text-xs text-muted">Zdecyduje osoba, która uruchomiła agenta, albo administrator. Do tego czasu agent niczego nie zmienia.</p>
          ) : mode !== 'idle' ? (
            <form
              className="space-y-2"
              onSubmit={(e) => {
                e.preventDefault();
                if (mode === 'revise' && feedback) run({ action: 'revise', feedback });
                if (mode === 'reject') run({ action: 'reject', ...(feedback ? { reason: feedback } : {}) });
              }}
              onKeyDown={(e) => {
                if (e.key === 'Escape') setMode('idle');
                if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) e.currentTarget.requestSubmit();
              }}
            >
              <label htmlFor={fieldId} className="block text-sm font-medium">
                {mode === 'revise' ? (
                  'Co poprawić w planie'
                ) : (
                  <>
                    Powód odrzucenia <span className="font-normal text-muted">(opcjonalnie)</span>
                  </>
                )}
              </label>
              <Textarea
                id={fieldId}
                autoFocus
                value={text}
                onChange={(e) => setText(e.target.value)}
                maxLength={MAX_PLAN_FEEDBACK_CHARS}
                placeholder={mode === 'revise' ? 'Np. najpierw dopisz testy, nie ruszaj modułu płatności' : 'Np. robimy to w innym zadaniu'}
                className="min-h-16"
              />
              <div className="flex flex-wrap items-center gap-2">
                {mode === 'revise' ? (
                  <Button type="submit" size="sm" variant="primary" icon={<PencilLine className="size-4" />} loading={busy} disabled={!feedback}>
                    Wyślij uwagi
                  </Button>
                ) : (
                  <Button type="submit" size="sm" variant="outline" icon={<X className="size-4" />} loading={busy} className="text-danger">
                    Odrzuć plan
                  </Button>
                )}
                <Button size="sm" variant="ghost" disabled={busy} onClick={() => setMode('idle')}>
                  Anuluj
                </Button>
              </div>
            </form>
          ) : (
            <>
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  size="sm"
                  variant="primary"
                  icon={<Check className="size-4" />}
                  loading={busy && decide.variables?.action === 'approve'}
                  disabled={busy}
                  onClick={() => run({ action: 'approve' })}
                >
                  Zatwierdź plan
                </Button>
                <Button size="sm" variant="outline" icon={<PencilLine className="size-4" />} disabled={busy} onClick={() => setMode('revise')}>
                  Popraw plan…
                </Button>
                <Button size="sm" variant="ghost" icon={<X className="size-4" />} disabled={busy} onClick={() => setMode('reject')}>
                  Odrzuć…
                </Button>
              </div>
              <p className="text-xs text-muted">Po zatwierdzeniu agent wykona plan ze swoimi zwykłymi uprawnieniami (poziom autonomii i reguły zgód nadal obowiązują).</p>
            </>
          )}
        </div>
      </div>
    </section>
  );
}

/** the versions of a run's plan, oldest first */
export function plansOfRun(plans: readonly RunPlan[], runId: Id): RunPlan[] {
  return plans.filter((p) => p.runId === runId).sort((a, b) => a.version - b.version);
}

// ---- chat slot: the card under the agent's reply ------------------------------------------------------

/** Slot `chat.message.after`: the plan of the run behind this reply (earlier versions as one line each). */
export function ChatPlanCards(props: ChatMessageSlotProps) {
  const runId = props.metadata['runId'];
  if (props.author.kind !== 'agent' || typeof runId !== 'string') return null;
  return <ChatPlanCardsFor channelId={props.channelId} runId={runId} />;
}

function ChatPlanCardsFor({ channelId, runId }: { channelId: Id; runId: Id }) {
  const q = useChannelPlans(channelId);
  const plans = plansOfRun(q.data ?? [], runId);
  if (!plans.length) return null;
  return (
    <div className="mt-1.5 max-w-2xl space-y-1.5">
      {plans.map((p) => (
        <PlanCard key={p.id} plan={p} inChat />
      ))}
    </div>
  );
}

// ---- Notice Island (slot `notice.actions`) --------------------------------------------------------------

/** `plan=<id>` in the link of a decision notification */
export function planNoticeRef(notice: Pick<NoticeSlotProps['notice'], 'kind' | 'link'>): Id | null {
  // chat links come in as `decision`, run-page links as `approval` (notice-island/store.ts)
  if ((notice.kind !== 'approval' && notice.kind !== 'decision') || !notice.link) return null;
  return /[?&]plan=([0-9a-f-]{36})/i.exec(notice.link)?.[1] ?? null;
}

export function PlanNoticeActions({ notice, onResolved }: NoticeSlotProps) {
  const id = planNoticeRef(notice);
  return id ? <NoticePlan id={id} onResolved={onResolved} /> : null;
}

function NoticePlan({ id, onResolved }: { id: Id; onResolved: () => void }) {
  const q = useQuery({ queryKey: planKeys.one(id), queryFn: async () => (await api.get<{ plan: RunPlan }>(`/api/agents/plans/${id}`)).plan });
  if (!q.data) return null;
  if (q.data.status !== 'pending') return <p className="text-sm text-muted">Ten plan nie czeka już na decyzję.</p>;
  return (
    <div data-notice-replaces-body>
      <PlanCard plan={q.data} inChat bare onDecided={onResolved} />
    </div>
  );
}

// ---- Dashboard / Inbox (slot `dashboard.decision`, kind `plan`) ------------------------------------------

/**
 * PLQ-438: a plan waiting for me on the Dashboard and in the Inbox: the same card, decided in place
 * (approve / revise / reject), so mod+J reaches it too.
 */
export function PlanDecisionSlot({ decision, onDecided }: DecisionSlotProps) {
  const id = decision.kind === 'plan' ? (decision.ref['planId'] ?? null) : null;
  const q = useQuery({
    queryKey: planKeys.one(id ?? ''),
    enabled: Boolean(id),
    queryFn: async () => (await api.get<{ plan: RunPlan }>(`/api/agents/plans/${id}`)).plan,
  });
  if (!id) return null;
  if (q.isLoading) return <Spinner />;
  if (q.error || !q.data) return <p className="text-sm text-muted">Nie udało się wczytać planu.</p>;
  return <PlanCard plan={q.data} onDecided={onDecided} />;
}

// ---- run page -------------------------------------------------------------------------------------------

/** Run page: the waiting plan, and the record of every version (who decided, when). */
export function RunPlans({ runId, planFirst, className }: { runId: Id; planFirst: boolean; className?: string }) {
  const q = useRunPlans(runId, planFirst);
  const plans = q.data ?? [];
  if (!planFirst || !plans.length) return null;
  return (
    <section aria-label="Plan przebiegu" className={cn('space-y-1.5', className)}>
      {plans.map((p) => (
        <PlanCard key={p.id} plan={p} />
      ))}
    </section>
  );
}

// ---- options: agent default, run option, conversation default -------------------------------------------

/** Can this provider plan first? (Codex cannot — the option is disabled with this reason.) */
export function providerPlanSupport(providers: readonly Pick<ProviderInfo, 'id' | 'name' | 'available' | 'planMode'>[] | undefined, providerId: string): PlanFirstSupport {
  return planFirstSupport(providers?.find((p) => p.id === providerId) ?? { id: providerId });
}

/** "Plan first" row for the agent form and the run dialog. */
export function PlanFirstSwitch({
  checked,
  onChange,
  support,
  label = 'Najpierw plan',
  help = 'Agent zaczyna tylko do odczytu i przygotowuje plan. Dopiero po Twojej akceptacji planu działa ze zwykłymi uprawnieniami.',
}: {
  checked: boolean;
  onChange: (on: boolean) => void;
  support: PlanFirstSupport;
  label?: string;
  help?: string;
}) {
  const supported = usePlanFirstSupported();
  const unavailable = !supported ? 'Ten serwer Hive5 nie obsługuje jeszcze trybu „Najpierw plan”.' : support.status === 'unsupported' ? support.reason : null;
  return (
    <div className="flex items-start gap-3">
      <div className="min-w-0 flex-1">
        <p className={cn('text-sm font-medium', unavailable && 'text-muted')}>{label}</p>
        <p className="text-xs text-muted">{unavailable ?? help}</p>
      </div>
      <Switch label={label} checked={checked && !unavailable} disabled={Boolean(unavailable)} onChange={onChange} />
    </div>
  );
}

function useChannelPlanFirst(channelId: Id, enabled: boolean) {
  return useQuery({
    queryKey: planKeys.channelSetting(channelId),
    enabled,
    queryFn: async () => (await api.get<{ setting: PlanFirstChannelSetting }>(`/api/agents/plan-first/channels/${channelId}`)).setting,
    staleTime: 60_000,
  });
}

/** Slot `channel.header`: the conversation's default — agents mentioned here plan first. */
export function ChannelPlanFirstToggle({ channelId, canWrite, archived }: ChannelSlotProps) {
  const supported = usePlanFirstSupported();
  const qc = useQueryClient();
  const q = useChannelPlanFirst(channelId, supported);
  const save = useMutation({
    mutationFn: (planFirst: boolean) => api.put<{ setting: PlanFirstChannelSetting }>(`/api/agents/plan-first/channels/${channelId}`, { planFirst }),
    onSuccess: ({ setting }) => {
      qc.setQueryData(planKeys.channelSetting(channelId), setting);
      toast.success(setting.planFirst ? 'Agenci w tej rozmowie najpierw przedstawią plan' : 'Agenci w tej rozmowie pracują bez planu');
    },
    onError: (err) => toast.error('Nie udało się zapisać', { description: (err as Error).message }),
  });
  if (!supported || !q.data) return null;
  const on = q.data.planFirst;
  if (!on && (!canWrite || archived)) return null;
  return (
    <Button
      size="sm"
      variant="ghost"
      aria-pressed={on}
      disabled={!canWrite || archived || save.isPending}
      icon={<ListChecks className={cn('size-4', on && 'text-accent-hover')} />}
      aria-label="Najpierw plan w tej rozmowie"
      title={on ? 'Agenci wołani w tej rozmowie najpierw przedstawiają plan do akceptacji. Kliknij, aby wyłączyć.' : 'Agenci wołani w tej rozmowie najpierw przedstawią plan do akceptacji'}
      className={cn('px-2 @2xl:px-3', on && 'bg-accent-soft text-fg hover:bg-accent-soft')}
      onClick={() => save.mutate(!on)}
    >
      <span className="hidden @2xl:inline">{on ? 'Najpierw plan: wł.' : 'Najpierw plan'}</span>
    </Button>
  );
}
