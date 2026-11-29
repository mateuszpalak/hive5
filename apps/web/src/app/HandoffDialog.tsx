import { agentsResponseSchema, handoffResponseSchema, teamLimitsResponseSchema } from '@hive/contracts';
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Forward, Laptop, Sparkles } from 'lucide-react';
import type { CreateHandoffBody, Handoff, HandoffSourceKind, Id, TeamMemberLimits } from '@hive/contracts';
import { api } from '@/lib/api';
import { Avatar, Badge, Button, Dialog, Field, Input, Select, Spinner, Textarea, limitLevel, toast, type ButtonProps, type LimitLevel } from '@/ui';
import { useSession } from './session';

export const teamKeys = {
  limits: (orgId: string) => ['team', 'limits', orgId] as const,
  handoffs: (orgId: string, box: string) => ['team', 'handoffs', orgId, box] as const,
  settings: (orgId: string) => ['team', 'settings', orgId] as const,
};

export function useTeamLimits(enabled = true) {
  const { org } = useSession();
  return useQuery({
    queryKey: teamKeys.limits(org.id),
    enabled,
    queryFn: () => api.get('/api/team/limits', teamLimitsResponseSchema),
    staleTime: 30_000,
  });
}

export interface HandoffTarget {
  kind: HandoffSourceKind;
  id?: Id;
  nodeId?: string;
  channelId?: Id;
  threadId?: Id | null;
  /** PLQ-407: tab of a DM (null / absent = the main tab) */
  conversationId?: Id | null;
  title: string;
}

/** The free share of the 5-hour window as a short label. */
export function availableLabel(m: Pick<TeamMemberLimits, 'available' | 'fiveHour'>): string {
  if (m.available === null) return 'limit: nieznane';
  return `${m.available}% wolnego (5 h)`;
}

/**
 * „Zleć wykonanie…” (PLAN §5a): pick a teammate with free Claude limits (sorted, best candidate
 * suggested) and send them a request; after they accept, the work runs on their account.
 */
export function HandoffDialog({
  target,
  agentId: fixedAgentId,
  prompt: initialPrompt,
  needsPrompt,
  executorId: preselected,
  onSent,
  onClose,
}: {
  target: HandoffTarget;
  /** preselect the executor (Limity zespołu → „Zleć…” at a person) */
  executorId?: Id;
  /** agent of the work (run sources carry their own) */
  agentId?: Id | null;
  prompt?: string;
  /** ask for an instruction (chat / manual) */
  needsPrompt?: boolean;
  /** the request was sent (e.g. a paused run marks itself handed off) */
  onSent?: (handoff: Handoff) => void;
  onClose: () => void;
}) {
  const { org } = useSession();
  const qc = useQueryClient();
  const limits = useTeamLimits();
  const needsAgent = !fixedAgentId && target.kind !== 'run' && target.kind !== 'workflow_step';
  const agents = useQuery({
    queryKey: ['agents', 'list', org.id],
    enabled: needsAgent,
    queryFn: async () => (await api.get('/api/agents', agentsResponseSchema)).agents,
  });
  const candidates = (limits.data?.members ?? []).filter((m) => !m.me);
  const [executorId, setExecutorId] = useState<Id | null>(preselected ?? null);
  const chosen = executorId ?? limits.data?.suggestedUserId ?? null;
  const [agentId, setAgentId] = useState<Id | ''>(fixedAgentId ?? '');
  const [prompt, setPrompt] = useState(initialPrompt ?? '');
  const [estimate, setEstimate] = useState('');
  const [maxTurns, setMaxTurns] = useState('');
  const [maxMinutes, setMaxMinutes] = useState('');

  const send = useMutation({
    mutationFn: (body: CreateHandoffBody) => api.post('/api/team/handoffs', body, handoffResponseSchema),
    onSuccess: ({ handoff }) => {
      void qc.invalidateQueries({ queryKey: ['team'] });
      toast.success(handoff.status === 'pending' ? `Wysłano prośbę do ${handoff.executorName}` : `${handoff.executorName} przyjął(a) zlecenie automatycznie`);
      onSent?.(handoff);
      onClose();
    },
    onError: (err) => toast.error('Nie udało się zlecić wykonania', { description: (err as Error).message }),
  });

  const submit = () => {
    if (!chosen) return;
    send.mutate({
      executorId: chosen,
      ...(agentId ? { agentId } : {}),
      ...(prompt.trim() ? { prompt: prompt.trim() } : {}),
      source: {
        kind: target.kind,
        ...(target.id ? { id: target.id } : {}),
        ...(target.nodeId ? { nodeId: target.nodeId } : {}),
        ...(target.channelId ? { channelId: target.channelId } : {}),
        ...(target.threadId !== undefined ? { threadId: target.threadId } : {}),
        ...(target.conversationId ? { conversationId: target.conversationId } : {}),
        title: target.title,
      },
      estimate: estimate.trim(),
      ...(maxTurns ? { maxTurns: Number(maxTurns) } : {}),
      ...(maxMinutes ? { maxMinutes: Number(maxMinutes) } : {}),
    });
  };

  const canSend = Boolean(chosen) && (!needsAgent || Boolean(agentId)) && (!needsPrompt || Boolean(prompt.trim()));

  return (
    <Dialog
      open
      onClose={onClose}
      title="Zleć wykonanie…"
      description={`${target.title} — wykona to osoba z wolnym limitem Claude, na swoim koncie.`}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            Anuluj
          </Button>
          <Button variant="primary" icon={<Forward className="size-4" />} disabled={!canSend} loading={send.isPending} onClick={submit}>
            Wyślij prośbę
          </Button>
        </>
      }
    >
      <div className="space-y-4 text-sm">
        {limits.isLoading ? (
          <Spinner />
        ) : candidates.length === 0 ? (
          <p className="text-muted">
            Nikt w zespole nie udostępnia Ci swoich limitów. Poproś współpracowników o włączenie w{' '}
            <a href="/settings?tab=team" className="text-accent underline">
              Ustawienia → Limity zespołu
            </a>
            .
          </p>
        ) : (
          <ul className="divide-y divide-border rounded-lg border border-border" role="radiogroup" aria-label="Wykonawca">
            {candidates.map((m) => {
              const selected = chosen === m.userId;
              const suggested = limits.data?.suggestedUserId === m.userId;
              return (
                <li key={m.userId}>
                  <button
                    type="button"
                    role="radio"
                    aria-checked={selected}
                    disabled={!m.acceptsRequests}
                    onClick={() => setExecutorId(m.userId)}
                    className={`flex w-full items-center gap-3 px-3 py-2 text-left disabled:opacity-50 ${selected ? 'bg-accent-soft' : 'hover:bg-surface-2'}`}
                  >
                    <Avatar name={m.name} src={m.avatarUrl} size="sm" />
                    <span className="min-w-0 flex-1">
                      <span className="flex flex-wrap items-center gap-1.5 font-medium">
                        {m.name}
                        {suggested && (
                          <Badge tone="accent">
                            <Sparkles className="mr-0.5 inline size-3" /> sugerowany
                          </Badge>
                        )}
                        {m.autoAcceptsViewer && <Badge tone="success">przyjmie automatycznie</Badge>}
                        {!m.acceptsRequests && <Badge tone="neutral">nie przyjmuje zleceń</Badge>}
                      </span>
                      <span className="flex flex-wrap gap-x-2 text-xs text-muted">
                        <span>{availableLabel(m)}</span>
                        {m.sevenDay?.usedPercent != null && <span>7 dni: {Math.round(m.sevenDay.usedPercent)}% użyte</span>}
                        {m.devices.some((d) => d.online) && (
                          <span className="inline-flex items-center gap-1">
                            <Laptop className="size-3" /> urządzenie online
                          </span>
                        )}
                      </span>
                    </span>
                    <LimitBar value={m.available} />
                  </button>
                </li>
              );
            })}
          </ul>
        )}
        {needsAgent && (
          <Field label="Agent">
            {(p) => (
              <Select {...p} value={agentId} onChange={(e) => setAgentId(e.target.value)}>
                <option value="">— wybierz agenta —</option>
                {(agents.data ?? []).map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
              </Select>
            )}
          </Field>
        )}
        {(needsPrompt || target.kind === 'task' || target.kind === 'run') && (
          <Field
            label={needsPrompt ? 'Polecenie dla agenta' : 'Dodatkowa instrukcja (opcjonalnie)'}
            help={target.kind === 'run' ? 'Domyślnie agent dostanie to samo polecenie co w przebiegu.' : undefined}
          >
            {(p) => <Textarea {...p} rows={3} value={prompt} onChange={(e) => setPrompt(e.target.value)} />}
          </Field>
        )}
        <Field label="Szacowany zakres" help="Widzi go wykonawca, np. „ok. 10 tur, przegląd PR”.">
          {(p) => <Input {...p} value={estimate} onChange={(e) => setEstimate(e.target.value)} maxLength={500} />}
        </Field>
        <div className="grid grid-cols-2 gap-2">
          <Field label="Maks. tur">{(p) => <Input {...p} type="number" min={1} max={200} value={maxTurns} onChange={(e) => setMaxTurns(e.target.value)} placeholder="domyślnie" />}</Field>
          <Field label="Maks. czas (min)">{(p) => <Input {...p} type="number" min={1} max={1440} value={maxMinutes} onChange={(e) => setMaxMinutes(e.target.value)} placeholder="bez limitu" />}</Field>
        </div>
      </div>
    </Dialog>
  );
}

const MINI_FILL: Record<LimitLevel, string> = { plenty: 'bg-status-done', low: 'bg-status-blocked', critical: 'bg-danger', unknown: 'bg-surface-3' };

/** Compact remaining-limit bar (team lists); same thresholds as `LimitMeter`. */
export function LimitBar({ value }: { value: number | null }) {
  const pct = value ?? 0;
  const tone = MINI_FILL[limitLevel(value === null ? null : Math.round(pct))];
  return (
    <span className="h-1.5 w-16 shrink-0 overflow-hidden rounded-full bg-surface-3" aria-hidden>
      <span className={`block h-full ${tone}`} style={{ width: `${value === null ? 0 : pct}%` }} />
    </span>
  );
}

/** „Zleć wykonanie…” button (task, run, workflow step, chat). */
export function HandoffButton({
  target,
  agentId,
  prompt,
  needsPrompt,
  label = 'Zleć wykonanie…',
  ...rest
}: { target: HandoffTarget; agentId?: Id | null; prompt?: string; needsPrompt?: boolean; label?: string } & Omit<ButtonProps, 'onClick' | 'children'>) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <Button size="sm" variant="ghost" icon={<Forward className="size-4" />} {...rest} onClick={() => setOpen(true)}>
        {label}
      </Button>
      {open && (
        <HandoffDialog
          target={target}
          {...(agentId !== undefined ? { agentId } : {})}
          {...(prompt !== undefined ? { prompt } : {})}
          {...(needsPrompt ? { needsPrompt } : {})}
          onClose={() => setOpen(false)}
        />
      )}
    </>
  );
}
