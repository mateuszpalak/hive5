import { useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useRouter, useRouterState } from '@tanstack/react-router';
import { AlertTriangle, Check, FileDiff, MessageSquareText, Pencil, ThumbsDown, ThumbsUp, X } from 'lucide-react';
import {
  AGENT_FEEDBACK_REASON_LABELS,
  AGENT_REPLY_STYLE_HINTS,
  AGENT_REPLY_STYLE_LABELS,
  AGENT_REPLY_STYLES,
  agentReplyStyleOf,
  type AgentFeedbackSummary,
  type AgentInstructionProposal,
  type AgentReplyStyle,
  type Id,
} from '@hive/contracts';
import { api, useSession, useWsEvent, type DecisionSlotProps } from '@/shell';
import { Badge, Button, Card, CardHeader, cn, Spinner, Textarea, toast } from '@/ui';
import { agentKeys } from './api';
import { relativeTime } from './format';
import { ProseDiff } from './ProseDiff';
import type { AgentDetails } from './types';

/**
 * Agents learn from people — the agent-side UI:
 *  - proposals of the agent to change its own instructions (diff, accept / edit / reject),
 *  - ratings of its replies for the owner (👍 / 👎, reasons, comments),
 *  - „Prosto / Technicznie” reply style of the signed-in person (Ustawienia → profil).
 */

const learningKeys = {
  proposals: (agentId: Id) => ['agents', 'proposals', agentId] as const,
  proposal: (id: Id) => ['agents', 'proposal', id] as const,
  feedback: (agentId: Id) => ['agents', 'feedback', agentId] as const,
};

export function useAgentProposals(agentId: Id, enabled: boolean) {
  return useQuery({
    queryKey: learningKeys.proposals(agentId),
    enabled,
    queryFn: async () => (await api.get<{ proposals: AgentInstructionProposal[] }>(`/api/agents/${agentId}/proposals`, { query: { status: 'pending' } })).proposals,
  });
}

function useDecideProposal(p: Pick<AgentInstructionProposal, 'id' | 'agentId'>, onDone?: () => void) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (body: { decision: 'accept' | 'reject'; instructions?: string; reason?: string }) => api.post<{ proposal: AgentInstructionProposal }>(`/api/agents/proposals/${p.id}/decide`, body),
    onSuccess: ({ proposal }) => {
      toast.success(proposal.status === 'accepted' ? 'Zmieniono instrukcje agenta' : 'Odrzucono propozycję', {
        description: proposal.status === 'accepted' ? 'Nowe instrukcje obowiązują od następnej odpowiedzi.' : proposal.decisionNote ? 'Agent zapamięta powód jako lekcję.' : undefined,
      });
      void qc.invalidateQueries({ queryKey: learningKeys.proposals(p.agentId) });
      void qc.invalidateQueries({ queryKey: learningKeys.proposal(p.id) });
      void qc.invalidateQueries({ queryKey: agentKeys.detail(p.agentId) });
      void qc.invalidateQueries({ queryKey: ['dashboard'] });
      onDone?.();
    },
    onError: (err) => {
      toast.error('Nie udało się zapisać decyzji', { description: (err as Error).message });
      void qc.invalidateQueries({ queryKey: learningKeys.proposals(p.agentId) });
    },
  });
}

/** keeps proposals and ratings fresh (owner + admins get the events) */
export function LearningRealtime() {
  const qc = useQueryClient();
  useWsEvent('agent.proposal.changed', ({ agentId, proposalId }) => {
    void qc.invalidateQueries({ queryKey: learningKeys.proposals(agentId) });
    void qc.invalidateQueries({ queryKey: learningKeys.proposal(proposalId) });
  });
  useWsEvent('agent.feedback.changed', ({ agentId }) => {
    void qc.invalidateQueries({ queryKey: learningKeys.feedback(agentId) });
    void qc.invalidateQueries({ queryKey: ['agents', 'memory', agentId] });
  });
  return null;
}

// ---- proposal card ------------------------------------------------------------------------------

export function ProposalCard({ proposal: p, highlighted, onDecided }: { proposal: AgentInstructionProposal; highlighted?: boolean; onDecided?: () => void }) {
  const [mode, setMode] = useState<'view' | 'edit' | 'reject'>('view');
  const [draft, setDraft] = useState(p.proposedInstructions);
  const [reason, setReason] = useState('');
  const decide = useDecideProposal(p, onDecided);
  const ref = useRef<HTMLElement>(null);
  useEffect(() => {
    if (highlighted) ref.current?.scrollIntoView?.({ block: 'start', behavior: 'smooth' });
  }, [highlighted]);
  const drifted = p.baseInstructions !== p.currentInstructions;
  const after = mode === 'edit' ? draft : p.proposedInstructions;
  const pending = p.status === 'pending';
  const busy = decide.isPending;

  return (
    <section
      ref={ref}
      aria-labelledby={`proposal-${p.id}`}
      className={cn('overflow-hidden rounded-2xl border border-border bg-surface shadow-raised', highlighted && 'ring-2 ring-accent/40 ring-offset-2 ring-offset-bg')}
    >
      <header className="flex items-start gap-3 border-b border-border px-4 py-3">
        <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-surface-2 text-muted ring-1 ring-inset ring-border" aria-hidden>
          <FileDiff className="size-[18px]" />
        </span>
        <div className="min-w-0 flex-1">
          <h3 id={`proposal-${p.id}`} className="font-display text-[15px] leading-snug font-bold text-balance">
            {p.agentName} proponuje zmianę swoich instrukcji
          </h3>
          <p className="mt-0.5 text-xs text-muted">
            {p.proposedBy ? `W rozmowie z: ${p.proposedBy.name}` : 'Z przebiegu agenta'} · {relativeTime(p.createdAt)}
            {p.runId && (
              <>
                {' · '}
                <Link to="/agents/runs/$runId" params={{ runId: p.runId }} className="underline-offset-2 hover:text-fg hover:underline">
                  przebieg
                </Link>
              </>
            )}
          </p>
        </div>
        {pending ? (
          <Badge tone="waiting" className="shrink-0">
            Czeka na decyzję
          </Badge>
        ) : (
          <Badge tone={p.status === 'accepted' ? 'success' : 'neutral'} className="shrink-0">
            {p.status === 'accepted' ? 'Zaakceptowano' : p.status === 'rejected' ? 'Odrzucono' : 'Zastąpiona'}
          </Badge>
        )}
      </header>
      <div className="space-y-3 p-4">
        {p.rationale && (
          <div className="flex gap-2 text-sm">
            <MessageSquareText className="mt-0.5 size-4 shrink-0 text-muted" aria-hidden />
            <p className="min-w-0 break-words">
              <span className="font-medium">Dlaczego: </span>
              {p.rationale}
            </p>
          </div>
        )}
        {drifted && pending && (
          <p className="flex items-start gap-2 rounded-lg border border-border bg-surface-2 px-3 py-2 text-xs text-fg">
            <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-muted" aria-hidden />
            Instrukcje zmieniły się od czasu tej propozycji. Różnice pokazujemy względem obecnych instrukcji — sprawdź, czy nie cofają nowszych zmian.
          </p>
        )}
        <ProseDiff before={p.currentInstructions} after={after} />
        {mode === 'edit' && (
          <div>
            <label htmlFor={`proposal-edit-${p.id}`} className="mb-1 block text-xs font-medium text-muted">
              Popraw tekst przed akceptacją — różnice powyżej odświeżają się na bieżąco
            </label>
            <Textarea id={`proposal-edit-${p.id}`} value={draft} onChange={(e) => setDraft(e.target.value)} className="min-h-48 font-mono text-xs leading-5" maxLength={50_000} autoFocus />
          </div>
        )}
        {mode === 'reject' && (
          <div>
            <label htmlFor={`proposal-reason-${p.id}`} className="mb-1 block text-xs font-medium text-muted">
              Dlaczego odrzucasz? Agent zapamięta to jako lekcję (opcjonalnie)
            </label>
            <Textarea
              id={`proposal-reason-${p.id}`}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              className="min-h-16 text-sm"
              maxLength={2000}
              autoFocus
              placeholder="Np. „Nie skracaj odpowiedzi dla klientów — potrzebują pełnych kroków”."
            />
          </div>
        )}
        {pending && (
          <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
            {mode === 'view' && (
              <>
                <Button variant="ghost" icon={<X className="size-4" />} disabled={busy} onClick={() => setMode('reject')}>
                  Odrzuć…
                </Button>
                <Button variant="outline" icon={<Pencil className="size-4" />} disabled={busy} onClick={() => setMode('edit')}>
                  Edytuj i zaakceptuj
                </Button>
                <Button variant="primary" icon={<Check className="size-4" />} loading={busy} onClick={() => decide.mutate({ decision: 'accept' })}>
                  Akceptuj zmianę
                </Button>
              </>
            )}
            {mode === 'edit' && (
              <>
                <Button
                  variant="ghost"
                  disabled={busy}
                  onClick={() => {
                    setDraft(p.proposedInstructions);
                    setMode('view');
                  }}
                >
                  Anuluj edycję
                </Button>
                <Button variant="primary" icon={<Check className="size-4" />} loading={busy} disabled={!draft.trim()} onClick={() => decide.mutate({ decision: 'accept', instructions: draft })}>
                  Zapisz i zaakceptuj
                </Button>
              </>
            )}
            {mode === 'reject' && (
              <>
                <Button variant="ghost" disabled={busy} onClick={() => setMode('view')}>
                  Wróć
                </Button>
                <Button variant="danger" loading={busy} onClick={() => decide.mutate({ decision: 'reject', ...(reason.trim() ? { reason: reason.trim() } : {}) })}>
                  Odrzuć propozycję
                </Button>
              </>
            )}
          </div>
        )}
      </div>
    </section>
  );
}

/** the agent page, main column: open proposals (owner and admins) */
export function AgentProposals({ agent, canManage }: { agent: AgentDetails; canManage: boolean }) {
  const proposals = useAgentProposals(agent.id, canManage);
  const wanted = useRouterState({ select: (s) => (s.location.search as Record<string, unknown>)['proposal'] as string | undefined });
  if (!canManage || !proposals.data?.length) return null;
  return (
    <>
      {proposals.data.map((p) => (
        <ProposalCard key={p.id} proposal={p} highlighted={wanted === p.id} />
      ))}
    </>
  );
}

/** Skrzynka → details of an `instructions_proposal` decision (slot `dashboard.decision`) */
export function ProposalDecisionSlot({ decision, onDecided }: DecisionSlotProps) {
  const id = decision.kind === 'instructions_proposal' ? decision.ref['proposalId'] : undefined;
  const q = useQuery({
    queryKey: learningKeys.proposal(id ?? ''),
    enabled: Boolean(id),
    queryFn: async () => (await api.get<{ proposal: AgentInstructionProposal }>(`/api/agents/proposals/${id}`)).proposal,
  });
  if (!id) return null;
  if (q.isLoading) return <Spinner />;
  if (q.error || !q.data) return <p className="text-sm text-muted">Nie udało się wczytać propozycji.</p>;
  return <ProposalCard proposal={q.data} onDecided={onDecided} />;
}

// ---- ratings for the owner ----------------------------------------------------------------------

export function AgentFeedbackCard({ agent, canManage }: { agent: AgentDetails; canManage: boolean }) {
  const router = useRouter();
  const q = useQuery({
    queryKey: learningKeys.feedback(agent.id),
    enabled: canManage,
    staleTime: 30_000,
    queryFn: () => api.get<AgentFeedbackSummary>(`/api/agents/${agent.id}/feedback`, { query: { days: 30 } }),
  });
  if (!canManage) return null;
  const d = q.data;
  const total = (d?.up ?? 0) + (d?.down ?? 0);
  return (
    <Card>
      <CardHeader title="Oceny odpowiedzi" description="Prywatne oceny z czatu (dobra / słaba odpowiedź) z ostatnich 30 dni. Widzisz je Ty i administratorzy — na kanale nikt nie widzi licznika." />
      <div className="space-y-3 p-4 text-sm">
        {q.isLoading ? (
          <Spinner />
        ) : q.error || !d ? (
          <p className="text-muted">Nie udało się wczytać ocen.</p>
        ) : total === 0 ? (
          <p className="text-muted">Nikt jeszcze nie ocenił odpowiedzi agenta.</p>
        ) : (
          <>
            <div className="flex items-center gap-4 tabular-nums">
              <span className="inline-flex items-center gap-1.5">
                <ThumbsUp className="size-4 text-success" aria-hidden />
                <span className="font-semibold">{d.up}</span>
                <span className="sr-only">dobrych</span>
              </span>
              <span className="inline-flex items-center gap-1.5">
                <ThumbsDown className="size-4 text-danger" aria-hidden />
                <span className="font-semibold">{d.down}</span>
                <span className="sr-only">słabych</span>
              </span>
              {d.reasons.length > 0 && (
                <span className="flex min-w-0 flex-wrap gap-1">
                  {d.reasons.slice(0, 3).map((r) => (
                    <Badge key={r.reason}>
                      {AGENT_FEEDBACK_REASON_LABELS[r.reason]} · {r.count}
                    </Badge>
                  ))}
                </span>
              )}
            </div>
            <ul className="divide-y divide-border">
              {d.recent
                .filter((r) => r.rating === 'down' && (r.comment || r.reasons.length))
                .slice(0, 6)
                .map((r) => (
                  <li key={r.id} className="space-y-1 py-2 first:pt-0 last:pb-0">
                    <p className="flex items-baseline gap-2 text-xs text-muted">
                      <ThumbsDown className="size-3 shrink-0 translate-y-0.5 text-danger" aria-hidden />
                      <span className="font-medium text-fg">{r.user.name}</span>
                      <span>· {relativeTime(r.createdAt)}</span>
                      <button
                        type="button"
                        onClick={() => router.history.push(`/chat/${r.channelId}?message=${r.messageId}`)}
                        className="ml-auto shrink-0 rounded underline-offset-2 hover:text-fg hover:underline"
                      >
                        Odpowiedź
                      </button>
                    </p>
                    {r.reasons.length > 0 && <p className="text-xs">{r.reasons.map((x) => AGENT_FEEDBACK_REASON_LABELS[x]).join(' · ')}</p>}
                    {r.comment && <p className="break-words whitespace-pre-wrap">{r.comment}</p>}
                  </li>
                ))}
            </ul>
          </>
        )}
      </div>
    </Card>
  );
}

// ---- reply style ------------------------------------------------------------------------------

export function useReplyStyle(): [AgentReplyStyle | null, (s: AgentReplyStyle | null) => void] {
  const { settings, updateSettings } = useSession();
  const style = agentReplyStyleOf(settings);
  const set = (s: AgentReplyStyle | null) =>
    // null removes the key (the server strips nulls) = back to the agent's own style
    void updateSettings({ agentReplyStyle: s } as Record<string, unknown>).catch((err: unknown) =>
      toast.error('Nie udało się zapisać stylu odpowiedzi', { description: err instanceof Error ? err.message : String(err) }),
    );
  return [style, set];
}

const STYLE_OPTIONS: { id: AgentReplyStyle | null; label: string; hint: string }[] = [
  { id: null, label: 'Jak agent uzna', hint: 'Każdy agent odpowiada swoim stylem.' },
  ...AGENT_REPLY_STYLES.map((s) => ({ id: s, label: AGENT_REPLY_STYLE_LABELS[s], hint: AGENT_REPLY_STYLE_HINTS[s] })),
];

/** Ustawienia → Przegląd i profil: how agents answer me */
export function ReplyStyleSettingsCard() {
  const [style, setStyle] = useReplyStyle();
  const options = useMemo(() => STYLE_OPTIONS, []);
  return (
    <Card>
      <CardHeader title="Jak agenci mają Ci odpowiadać" description="Dotyczy odpowiedzi na Twoje wiadomości i zlecenia — u innych osób agent odpowiada po ich myśli." />
      <div role="radiogroup" aria-label="Styl odpowiedzi agentów" className="grid gap-2 p-4 sm:grid-cols-3">
        {options.map((o) => {
          const on = style === o.id;
          return (
            <button
              key={o.id ?? 'default'}
              type="button"
              role="radio"
              aria-checked={on}
              onClick={() => setStyle(o.id)}
              className={cn(
                'flex min-h-control-lg flex-col items-start gap-1 rounded-xl border px-3 py-2.5 text-left transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent',
                on ? 'border-accent/60 bg-accent-soft/60 dark:bg-accent/15' : 'border-border bg-surface hover:bg-surface-2',
              )}
            >
              <span className="flex w-full items-center gap-2 text-sm font-semibold">
                {o.label}
                {on && <Check className="ml-auto size-4 text-accent-hover dark:text-accent" aria-hidden />}
              </span>
              <span className="text-xs text-muted">{o.hint}</span>
            </button>
          );
        })}
      </div>
    </Card>
  );
}
