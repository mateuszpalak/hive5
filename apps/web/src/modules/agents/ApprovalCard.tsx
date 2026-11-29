import { useId, useState } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { Ban, Check, CheckCircle2, ChevronRight, ExternalLink, Hand, OctagonPause, ShieldCheck, X, XCircle } from 'lucide-react';
import { approvalRisk, type ApprovalRisk } from '@hive/contracts';
import { useSession } from '@/shell';
import { Badge, Button, cn, HoldButton, Markdown, RiskChips, Textarea, toast } from '@/ui';
import { useAgents, useDecideApproval, type LessonScope } from './api';
import { AgentAvatar } from './components';
import { AlwaysAllowPanel, useCanAlwaysAllow } from './permission-rules';
import { pretty, relativeTime } from './format';
import type { AgentApproval } from './types';

/** Plain-language name of the tool an agent wants to use. */
export function toolLabel(tool: string | null): string | null {
  if (!tool) return null;
  switch (tool) {
    case 'Bash':
      return 'Polecenie w terminalu';
    case 'Write':
      return 'Zapis pliku';
    case 'Edit':
    case 'MultiEdit':
      return 'Edycja pliku';
    case 'NotebookEdit':
      return 'Edycja notatnika';
    case 'WebFetch':
      return 'Pobranie strony z internetu';
    case 'WebSearch':
      return 'Wyszukiwanie w internecie';
  }
  const m = /^mcp__(.+?)__(.+)$/.exec(tool);
  if (!m) return `Narzędzie ${tool}`;
  const name = m[2]!.replace(/_/g, ' ');
  return m[1] === 'hive' ? `Hive5: ${name}` : `${m[1]}: ${name}`;
}

/** Server-computed risk (chat cards, where arguments can be withheld) or derived from the call. */
export function riskOf(a: Pick<AgentApproval, 'kind' | 'tool' | 'input' | 'title' | 'detail' | 'risk'>): ApprovalRisk {
  return a.risk ?? approvalRisk(a);
}

/** Who may decide: the person the agent acts for, or an org admin (same rule as the server). */
export function useCanDecide(approval: Pick<AgentApproval, 'actingUserId'>): boolean {
  const { user, hasRole } = useSession();
  return approval.actingUserId === user.id || hasRole('admin');
}

const LESSON_DONE: Record<LessonScope, string> = {
  shared: 'Powód zapisany jako lekcja we wspólnej pamięci agenta.',
  suggested: 'Powód trafił do właściciela agenta jako sugestia lekcji — agent użyje jej po zatwierdzeniu.',
};

/**
 * An agent's request for a human decision (ask-first tool call or `request_approval`), the same
 * card everywhere: in the chat conversation, on the run and agent pages and the agents overview.
 * Risk traits are chips; a high-risk call is approved by press-and-hold. Rejecting asks for an
 * optional reason, which goes back to the agent and is kept as a lesson in memory (server
 * lessons.ts). Once decided the card shrinks to a one-line outcome.
 */
export function ApprovalCard({
  approval,
  showAgent = false,
  compact = false,
  inChat = false,
  bare = false,
  onDecided,
}: {
  approval: AgentApproval;
  showAgent?: boolean;
  compact?: boolean;
  /** inside a chat conversation: details collapsed, tighter */
  inChat?: boolean;
  /** no card chrome of its own and no leading icon (inside another surface: the Notice Island) */
  bare?: boolean;
  /** after my decision was saved */
  onDecided?: (decision: 'approve' | 'reject') => void;
}) {
  const { user } = useSession();
  const navigate = useNavigate();
  const { data: agents } = useAgents();
  const agent = agents?.find((a) => a.id === approval.agentId);
  const decide = useDecideApproval();
  const canDecide = useCanDecide(approval);
  const [rejecting, setRejecting] = useState(false);
  const [alwaysAllow, setAlwaysAllow] = useState(false);
  const [reason, setReason] = useState('');
  const [keepLesson, setKeepLesson] = useState(true);
  const reasonId = useId();
  const risk = riskOf(approval);
  // PLQ-434: a stop rule always waits for a person — press-and-hold, never „Zawsze pozwalaj”
  const stop = approval.stopRule ?? null;
  const high = risk.level === 'high' || stop !== null;
  const isOwner = Boolean(agent && (agent.ownerId ?? agent.authorId) === user.id);
  // PLQ-428: never offered for high-risk calls (they always ask)
  const canAlwaysAllow = useCanAlwaysAllow(approval, high);

  if (approval.status !== 'pending') return <ApprovalOutcomeLine approval={approval} agentName={showAgent || inChat ? agent?.name : undefined} />;

  const submit = (decision: 'approve' | 'reject') => {
    const comment = decision === 'reject' ? reason.trim() : '';
    decide.mutate(
      { id: approval.id, decision, ...(comment ? { comment } : {}), ...(comment && !keepLesson ? { lesson: false } : {}) },
      {
        onSuccess: ({ lesson }) => {
          setRejecting(false);
          onDecided?.(decision);
          toast.success(decision === 'approve' ? 'Zatwierdzono' : 'Odrzucono', lesson ? { description: LESSON_DONE[lesson] } : undefined);
        },
        onError: (err) => toast.error('Nie udało się zapisać decyzji', { description: (err as Error).message }),
      },
    );
  };

  const label = toolLabel(approval.tool);
  const hasInput = approval.kind === 'tool' && approval.input !== null && approval.input !== undefined;
  const detailInline = Boolean(approval.detail) && !compact && !inChat;
  const collapsible = (hasInput || (Boolean(approval.detail) && inChat)) && !compact;

  return (
    <section
      aria-label={`Prośba agenta o ${approval.kind === 'tool' ? 'zgodę' : 'decyzję'}: ${approval.title}`}
      // docs/DESIGN.md: a neutral card; waiting and high risk are chips, never a tint or a coloured border
      className={cn(!bare && 'rounded-xl border border-border bg-surface shadow-raised', !bare && (inChat ? 'p-3' : 'p-4'))}
    >
      <div className="flex items-start gap-3">
        {bare ? null : showAgent && agent ? <AgentAvatar agent={agent} size="sm" /> : <Hand className="mt-0.5 size-5 shrink-0 text-waiting-ink" aria-hidden />}
        <div className="min-w-0 flex-1 space-y-2">
          <div>
            <p className="text-xs text-muted">
              {showAgent && agent ? `${agent.name} · ` : ''}
              {approval.kind === 'tool' ? 'prosi o zgodę na operację' : 'prosi o decyzję'} · {relativeTime(approval.createdAt)}
            </p>
            <p className="font-medium break-words text-fg">{approval.title}</p>
            {label && approval.kind === 'tool' && <p className="text-xs text-muted">{label}</p>}
            <div className="mt-1.5 flex flex-wrap gap-1">
              <Badge tone="waiting">{canDecide ? 'Czeka na Ciebie' : 'Czeka na decyzję'}</Badge>
              {stop ? (
                <Badge tone="danger" title={stop.description} className="max-w-full whitespace-normal">
                  <OctagonPause aria-hidden />
                  Reguła zatrzymania: {stop.label}
                </Badge>
              ) : (
                high && <Badge tone="danger">Wysokie ryzyko</Badge>
              )}
            </div>
            {stop && <p className="mt-1.5 text-xs text-muted">{stop.description} Takie polecenie zawsze czeka na człowieka — także przy pełnym dostępie agenta; nie da się go zezwolić na stałe.</p>}
          </div>
          <RiskChips risk={risk} />
          {detailInline && (
            <div className="max-h-64 overflow-y-auto rounded-lg bg-surface-2 p-3 text-sm scrollbar-thin">
              <Markdown>{approval.detail}</Markdown>
            </div>
          )}
          {collapsible && (
            <details className="group/details text-sm">
              <summary className="inline-flex cursor-pointer list-none items-center gap-1 rounded text-muted select-none hover:text-fg [&::-webkit-details-marker]:hidden">
                <ChevronRight className="size-3.5 transition-transform group-open/details:rotate-90" aria-hidden />
                Szczegóły
              </summary>
              <div className="mt-1.5 space-y-2">
                {inChat && approval.detail && (
                  <div className="max-h-56 overflow-y-auto rounded-lg bg-surface-2 p-3 scrollbar-thin">
                    <Markdown>{approval.detail}</Markdown>
                  </div>
                )}
                {hasInput && <pre className="max-h-48 overflow-auto rounded-lg border border-border bg-surface-2 p-2 font-mono text-xs scrollbar-thin">{pretty(approval.input)}</pre>}
              </div>
            </details>
          )}

          {!canDecide ? (
            <p className="text-xs text-muted">Czeka na decyzję osoby, w imieniu której działa agent (albo administratora).</p>
          ) : alwaysAllow && canAlwaysAllow ? (
            <AlwaysAllowPanel approval={approval} onCancel={() => setAlwaysAllow(false)} onDone={() => onDecided?.('approve')} />
          ) : rejecting ? (
            <form
              className="space-y-2"
              onSubmit={(e) => {
                e.preventDefault();
                submit('reject');
              }}
              onKeyDown={(e) => {
                if (e.key === 'Escape') setRejecting(false);
                if (e.key === 'Enter' && (e.metaKey || e.ctrlKey)) submit('reject');
              }}
            >
              <label htmlFor={reasonId} className="block text-sm font-medium">
                Powód odmowy <span className="font-normal text-muted">(opcjonalnie)</span>
              </label>
              <Textarea
                id={reasonId}
                autoFocus
                value={reason}
                onChange={(e) => setReason(e.target.value)}
                maxLength={4000}
                placeholder="Np. nie wysyłaj niczego do klientów bez mojej zgody"
                className="min-h-16"
              />
              <label className={cn('flex items-start gap-2 text-sm', !reason.trim() && 'text-muted')}>
                <input type="checkbox" className="mt-0.5 size-4 accent-accent" checked={keepLesson} onChange={(e) => setKeepLesson(e.target.checked)} disabled={!reason.trim()} />
                <span>
                  Zapamiętaj jako lekcję
                  <span className="block text-xs text-muted">
                    {isOwner ? 'W pamięci agenta, wspólnej dla zespołu.' : 'Jako sugestia dla właściciela agenta: zacznie działać, gdy ją zatwierdzi.'} Agent dostanie powód od razu.
                  </span>
                </span>
              </label>
              <div className="flex flex-wrap items-center gap-2">
                <Button type="submit" size="sm" variant="outline" icon={<X className="size-4" />} loading={decide.isPending} className="text-danger">
                  Odrzuć
                </Button>
                <Button size="sm" variant="ghost" disabled={decide.isPending} onClick={() => setRejecting(false)}>
                  Anuluj
                </Button>
              </div>
            </form>
          ) : (
            <div className="flex flex-wrap items-center gap-2 pb-4 sm:pb-0">
              {high ? (
                <HoldButton
                  onConfirm={() => submit('approve')}
                  loading={decide.isPending && decide.variables?.decision === 'approve'}
                  disabled={decide.isPending}
                  variant={stop ? 'danger' : 'primary'}
                  hint={stop ? `Reguła zatrzymania (${stop.label}): przytrzymaj, aby zatwierdzić` : 'Wysokie ryzyko: przytrzymaj, aby zatwierdzić'}
                  confirmLabel="Na pewno zatwierdź"
                >
                  Przytrzymaj, aby zatwierdzić
                </HoldButton>
              ) : (
                <Button
                  size="sm"
                  variant="primary"
                  icon={<Check className="size-4" />}
                  loading={decide.isPending && decide.variables?.decision === 'approve'}
                  disabled={decide.isPending}
                  onClick={() => submit('approve')}
                >
                  Zatwierdź
                </Button>
              )}
              <Button size="sm" variant="outline" icon={<X className="size-4" />} disabled={decide.isPending} onClick={() => setRejecting(true)}>
                Odrzuć…
              </Button>
              {canAlwaysAllow && (
                <Button size="sm" variant="ghost" icon={<ShieldCheck className="size-4" />} disabled={decide.isPending} onClick={() => setAlwaysAllow(true)}>
                  Zawsze pozwalaj na…
                </Button>
              )}
              {showAgent && (
                <Button
                  size="sm"
                  variant="ghost"
                  className="ml-auto"
                  icon={<ExternalLink className="size-4" />}
                  onClick={() => void navigate({ to: '/agents/runs/$runId', params: { runId: approval.runId } })}
                >
                  Przebieg
                </Button>
              )}
            </div>
          )}
        </div>
      </div>
    </section>
  );
}

/** A decided approval: one line with the outcome, who decided and the reason. */
export function ApprovalOutcomeLine({ approval, agentName }: { approval: AgentApproval; agentName?: string | undefined }) {
  const { user } = useSession();
  const who = approval.decidedBy === user.id ? 'Ty' : null;
  const what =
    approval.status === 'approved' && approval.ruleId
      ? { icon: <ShieldCheck className="size-4 text-success" />, text: 'Dozwolone regułą' }
      : approval.status === 'approved'
        ? { icon: <CheckCircle2 className="size-4 text-success" />, text: 'Zatwierdzono' }
        : approval.status === 'rejected'
          ? { icon: <XCircle className="size-4 text-danger" />, text: 'Odrzucono' }
          : { icon: <Ban className="size-4 text-subtle" />, text: 'Prośba wygasła (przebieg się zakończył)' };
  return (
    <p className="flex min-w-0 items-center gap-2 rounded-lg border border-border bg-surface-2/60 px-3 py-1.5 text-sm text-muted" title={approval.comment ?? undefined}>
      <span className="shrink-0" aria-hidden>
        {what.icon}
      </span>
      <span className="min-w-0 truncate">
        <span className="font-medium text-fg">{what.text}</span>
        {who && approval.status !== 'cancelled' ? ` (${who})` : ''}: {agentName ? `${agentName} · ` : ''}
        {approval.title}
        {approval.status === 'rejected' && approval.comment ? ` · powód: ${approval.comment}` : ''}
      </span>
      {approval.decidedAt && <span className="ml-auto shrink-0 text-xs text-subtle">{relativeTime(approval.decidedAt)}</span>}
    </p>
  );
}
