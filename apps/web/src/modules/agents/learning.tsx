import { useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link, useRouter, useRouterState } from '@tanstack/react-router';
import { AlertTriangle, Check, FileDiff, MessageSquareText, Pencil, ThumbsDown, ThumbsUp, X } from 'lucide-react';
import { AGENT_REPLY_STYLES, agentReplyStyleOf, type AgentFeedbackSummary, type AgentInstructionProposal, type AgentReplyStyle, type Id } from '@hive/contracts';
import { api, useSession, useWsEvent, type DecisionSlotProps } from '@/shell';
import { Badge, Button, cn, ListEmpty, ListGroup, ListSection, Spinner, Textarea, toast } from '@/ui';
import { agentKeys } from './api';
import { relativeTime } from './format';
import { ProseDiff } from './ProseDiff';
import type { AgentDetails } from './types';
import { rulesMessages } from './rules.messages';

const { t } = rulesMessages;

/**
 * Agents learn from people. The agent-side UI:
 *  - proposals of the agent to change its own instructions (diff, accept / edit / reject),
 *  - ratings of its replies for the owner (👍 / 👎, reasons, comments),
 *  - "Simple / Technical" reply style of the signed-in person (Settings → profile).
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
      toast.success(proposal.status === 'accepted' ? t('learn.accepted') : t('learn.rejected'), {
        description: proposal.status === 'accepted' ? t('learn.acceptedHint') : proposal.decisionNote ? t('learn.lessonHint') : undefined,
      });
      void qc.invalidateQueries({ queryKey: learningKeys.proposals(p.agentId) });
      void qc.invalidateQueries({ queryKey: learningKeys.proposal(p.id) });
      void qc.invalidateQueries({ queryKey: agentKeys.detail(p.agentId) });
      void qc.invalidateQueries({ queryKey: ['dashboard'] });
      onDone?.();
    },
    onError: (err) => {
      toast.error(t('decisionFailed'), { description: (err as Error).message });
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

/** an instructions proposal: a quiet card (faint stroke, radius 12, 13 px, no shadow; D70) */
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
    <section ref={ref} aria-labelledby={`proposal-${p.id}`} className={cn('card-quiet overflow-hidden text-[13px]', highlighted && 'ring-2 ring-accent/40 ring-offset-2 ring-offset-bg')}>
      <header className="flex items-start gap-3 border-b border-border-faint px-4 py-3">
        <span className="card-quiet-icon" aria-hidden>
          <FileDiff />
        </span>
        <div className="min-w-0 flex-1">
          <h3 id={`proposal-${p.id}`} className="text-sm leading-snug font-semibold text-balance">
            {t('learn.proposes', { agent: p.agentName })}
          </h3>
          <p className="mt-0.5 text-xs text-muted">
            {p.proposedBy ? t('learn.inConversation', { name: p.proposedBy.name }) : t('learn.fromRun')} · {relativeTime(p.createdAt)}
            {p.runId && (
              <>
                {' · '}
                <Link to="/agents/runs/$runId" params={{ runId: p.runId }} className="underline-offset-2 hover:text-fg hover:underline">
                  {t('run')}
                </Link>
              </>
            )}
          </p>
        </div>
        {pending ? (
          <Badge tone="waiting" className="shrink-0">
            {t('waiting')}
          </Badge>
        ) : (
          <Badge tone={p.status === 'accepted' ? 'success' : 'neutral'} className="shrink-0">
            {p.status === 'accepted' ? t('learn.statusAccepted') : p.status === 'rejected' ? t('learn.statusRejected') : t('learn.statusSuperseded')}
          </Badge>
        )}
      </header>
      <div className="space-y-3 p-4">
        {p.rationale && (
          <div className="flex gap-2">
            <MessageSquareText className="mt-0.5 size-4 shrink-0 text-muted" aria-hidden />
            <p className="min-w-0 break-words">
              <span className="font-medium">{t('learn.why')}</span>
              {p.rationale}
            </p>
          </div>
        )}
        {drifted && pending && (
          <p className="flex items-start gap-2 rounded-lg bg-fill px-3 py-2 text-xs text-fg">
            <AlertTriangle className="mt-0.5 size-3.5 shrink-0 text-muted" aria-hidden />
            {t('learn.drifted')}
          </p>
        )}
        <ProseDiff before={p.currentInstructions} after={after} />
        {mode === 'edit' && (
          <div>
            <label htmlFor={`proposal-edit-${p.id}`} className="mb-1 block text-xs font-medium text-muted">
              {t('learn.editLabel')}
            </label>
            <Textarea id={`proposal-edit-${p.id}`} value={draft} onChange={(e) => setDraft(e.target.value)} className="min-h-48 font-mono text-xs leading-5" maxLength={50_000} autoFocus />
          </div>
        )}
        {mode === 'reject' && (
          <div>
            <label htmlFor={`proposal-reason-${p.id}`} className="mb-1 block text-xs font-medium text-muted">
              {t('learn.rejectLabel')}
            </label>
            <Textarea
              id={`proposal-reason-${p.id}`}
              value={reason}
              onChange={(e) => setReason(e.target.value)}
              className="min-h-16 text-sm"
              maxLength={2000}
              autoFocus
              placeholder={t('learn.rejectPlaceholder')}
            />
          </div>
        )}
        {pending && (
          <div className="flex flex-wrap items-center justify-end gap-2 pt-1">
            {mode === 'view' && (
              <>
                <Button variant="ghost" icon={<X className="size-4" />} disabled={busy} onClick={() => setMode('reject')}>
                  {t('learn.rejectMore')}
                </Button>
                <Button variant="outline" icon={<Pencil className="size-4" />} disabled={busy} onClick={() => setMode('edit')}>
                  {t('learn.editAccept')}
                </Button>
                <Button variant="primary" icon={<Check className="size-4" />} loading={busy} onClick={() => decide.mutate({ decision: 'accept' })}>
                  {t('learn.accept')}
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
                  {t('learn.cancelEdit')}
                </Button>
                <Button variant="primary" icon={<Check className="size-4" />} loading={busy} disabled={!draft.trim()} onClick={() => decide.mutate({ decision: 'accept', instructions: draft })}>
                  {t('learn.saveAccept')}
                </Button>
              </>
            )}
            {mode === 'reject' && (
              <>
                <Button variant="ghost" disabled={busy} onClick={() => setMode('view')}>
                  {t('back')}
                </Button>
                <Button variant="danger" loading={busy} onClick={() => decide.mutate({ decision: 'reject', ...(reason.trim() ? { reason: reason.trim() } : {}) })}>
                  {t('learn.rejectProposal')}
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
  if (q.error || !q.data) return <p className="text-sm text-muted">{t('learn.loadFailed')}</p>;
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
    <ListSection title={t('learn.ratings')} description={t('learn.ratingsHelp')}>
      {q.isLoading ? (
        <Spinner />
      ) : q.error || !d ? (
        <ListEmpty className="py-6">{t('learn.ratingsFailed')}</ListEmpty>
      ) : total === 0 ? (
        <ListEmpty className="py-6">{t('learn.noRatings')}</ListEmpty>
      ) : (
        <>
          {/* quiet stat rows (tabular numerals), the reasons as chips */}
          <p className="flex min-h-10 items-center gap-4 rounded-xl bg-fill px-4 py-2 text-sm tabular-nums">
            <span className="inline-flex items-center gap-1.5">
              <ThumbsUp className="size-4 text-success" aria-hidden />
              <span className="font-medium text-fg">{d.up}</span>
              <span className="sr-only">{t('learn.good')}</span>
            </span>
            <span className="inline-flex items-center gap-1.5">
              <ThumbsDown className="size-4 text-danger" aria-hidden />
              <span className="font-medium text-fg">{d.down}</span>
              <span className="sr-only">{t('learn.poor')}</span>
            </span>
          </p>
          {d.reasons.length > 0 && (
            <div className="flex min-w-0 flex-wrap gap-1">
              {d.reasons.slice(0, 3).map((r) => (
                <Badge key={r.reason}>
                  {t(`reason.${r.reason}`)} · {r.count}
                </Badge>
              ))}
            </div>
          )}
          {(() => {
            const recent = d.recent.filter((r) => r.rating === 'down' && (r.comment || r.reasons.length)).slice(0, 6);
            return (
              recent.length > 0 && (
                <ListGroup>
                  {recent.map((r) => (
                    <li key={r.id} className="space-y-1 px-4 py-2.5 text-sm">
                      <p className="flex items-baseline gap-2 text-xs text-muted">
                        <ThumbsDown className="size-3 shrink-0 translate-y-0.5 text-danger" aria-hidden />
                        <span className="font-medium text-fg">{r.user.name}</span>
                        <span>· {relativeTime(r.createdAt)}</span>
                        <button
                          type="button"
                          onClick={() => router.history.push(`/chat/${r.channelId}?message=${r.messageId}`)}
                          className="ml-auto shrink-0 rounded underline-offset-2 hover:text-fg hover:underline"
                        >
                          {t('learn.reply')}
                        </button>
                      </p>
                      {r.reasons.length > 0 && <p className="text-xs">{r.reasons.map((x) => t(`reason.${x}`)).join(' · ')}</p>}
                      {r.comment && <p className="break-words whitespace-pre-wrap">{r.comment}</p>}
                    </li>
                  ))}
                </ListGroup>
              )
            );
          })()}
        </>
      )}
    </ListSection>
  );
}

// ---- reply style ------------------------------------------------------------------------------

export function useReplyStyle(): [AgentReplyStyle | null, (s: AgentReplyStyle | null) => void] {
  const { settings, updateSettings } = useSession();
  const style = agentReplyStyleOf(settings);
  const set = (s: AgentReplyStyle | null) =>
    // null removes the key (the server strips nulls) = back to the agent's own style
    void updateSettings({ agentReplyStyle: s } as Record<string, unknown>).catch((err: unknown) =>
      toast.error(t('style.saveFailed'), { description: err instanceof Error ? err.message : String(err) }),
    );
  return [style, set];
}

const styleOptions = (): { id: AgentReplyStyle | null; label: string; hint: string }[] => [
  { id: null, label: t('style.default'), hint: t('style.defaultHint') },
  ...AGENT_REPLY_STYLES.map((s) => ({ id: s, label: t(`style.${s}`), hint: t(`style.${s}Hint`) })),
];

/** Settings → Overview and profile: how agents answer me (a flat section, D69) */
export function ReplyStyleSettingsCard() {
  const [style, setStyle] = useReplyStyle();
  const options = useMemo(() => styleOptions(), []);
  return (
    <ListSection title={t('style.title')} description={t('style.description')}>
      <div role="radiogroup" aria-label={t('style.label')} className="grid gap-2 sm:grid-cols-3">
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
    </ListSection>
  );
}
