import { useId, useState } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { Ban, Check, CheckCircle2, ChevronRight, ExternalLink, Hand, OctagonPause, ShieldCheck, X, XCircle } from 'lucide-react';
import { approvalRisk, type ApprovalRisk } from '@hive/contracts';
import { lazyRecord, useSession } from '@/shell';
import { Badge, Button, cn, HoldButton, Markdown, RiskChips, Textarea, toast } from '@/ui';
import { useAgents, useDecideApproval, type LessonScope } from './api';
import { AgentAvatar } from './components';
import { AlwaysAllowPanel, useCanAlwaysAllow } from './permission-rules';
import { pretty, relativeTime } from './format';
import type { AgentApproval } from './types';
import { runMessages } from './run.messages';

const { t } = runMessages;

/** Plain-language name of the tool an agent wants to use. */
export function toolLabel(tool: string | null): string | null {
  if (!tool) return null;
  switch (tool) {
    case 'Bash':
      return t('tool.Bash');
    case 'Write':
      return t('tool.Write');
    case 'Edit':
    case 'MultiEdit':
      return t('tool.Edit');
    case 'NotebookEdit':
      return t('tool.NotebookEdit');
    case 'WebFetch':
      return t('tool.WebFetch');
    case 'WebSearch':
      return t('tool.WebSearch');
  }
  const m = /^mcp__(.+?)__(.+)$/.exec(tool);
  if (!m) return t('tool.other', { tool });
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

const LESSON_DONE: Readonly<Record<LessonScope, string>> = lazyRecord(['shared', 'suggested'], (s) => t(`lesson.${s}`));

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
  // PLQ-434: a stop rule always waits for a person: press-and-hold, never "Always allow"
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
          toast.success(decision === 'approve' ? t('approved') : t('rejected'), lesson ? { description: LESSON_DONE[lesson] } : undefined);
        },
        onError: (err) => toast.error(t('decisionFailed'), { description: (err as Error).message }),
      },
    );
  };

  const label = toolLabel(approval.tool);
  const hasInput = approval.kind === 'tool' && approval.input !== null && approval.input !== undefined;
  const detailInline = Boolean(approval.detail) && !compact && !inChat;
  const collapsible = (hasInput || (Boolean(approval.detail) && inChat)) && !compact;

  return (
    <section
      aria-label={t(approval.kind === 'tool' ? 'approval.labelTool' : 'approval.labelDecision', { title: approval.title })}
      // docs/DESIGN.md: a neutral card; waiting and high risk are chips, never a tint or a coloured border
      className={cn(!bare && 'rounded-xl border border-border bg-surface shadow-raised', !bare && (inChat ? 'p-3' : 'p-4'))}
    >
      <div className="flex items-start gap-3">
        {bare ? null : showAgent && agent ? <AgentAvatar agent={agent} size="sm" /> : <Hand className="mt-0.5 size-5 shrink-0 text-waiting-ink" aria-hidden />}
        <div className="min-w-0 flex-1 space-y-2">
          <div>
            <p className="text-xs text-muted">
              {showAgent && agent ? `${agent.name} · ` : ''}
              {approval.kind === 'tool' ? t('approval.asksTool') : t('approval.asksDecision')} · {relativeTime(approval.createdAt)}
            </p>
            <p className="font-medium break-words text-fg">{approval.title}</p>
            {label && approval.kind === 'tool' && <p className="text-xs text-muted">{label}</p>}
            <div className="mt-1.5 flex flex-wrap gap-1">
              <Badge tone="waiting">{canDecide ? t('approval.waitingForYou') : t('approval.waiting')}</Badge>
              {stop ? (
                <Badge tone="danger" title={stop.description} className="max-w-full whitespace-normal">
                  <OctagonPause aria-hidden />
                  {t('approval.stopRule', { label: stop.label })}
                </Badge>
              ) : (
                high && <Badge tone="danger">{t('approval.highRisk')}</Badge>
              )}
            </div>
            {stop && (
              <p className="mt-1.5 text-xs text-muted">
                {stop.description} {t('approval.stopHint')}
              </p>
            )}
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
                {t('details')}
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
            <p className="text-xs text-muted">{t('approval.othersDecide')}</p>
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
                {t('approval.reason')} <span className="font-normal text-muted">{t('optional')}</span>
              </label>
              <Textarea id={reasonId} autoFocus value={reason} onChange={(e) => setReason(e.target.value)} maxLength={4000} placeholder={t('approval.reasonPlaceholder')} className="min-h-16" />
              <label className={cn('flex items-start gap-2 text-sm', !reason.trim() && 'text-muted')}>
                <input type="checkbox" className="mt-0.5 size-4 accent-accent" checked={keepLesson} onChange={(e) => setKeepLesson(e.target.checked)} disabled={!reason.trim()} />
                <span>
                  {t('approval.keepLesson')}
                  <span className="block text-xs text-muted">
                    {isOwner ? t('approval.lessonShared') : t('approval.lessonSuggested')} {t('approval.lessonNow')}
                  </span>
                </span>
              </label>
              <div className="flex flex-wrap items-center gap-2">
                <Button type="submit" size="sm" variant="outline" icon={<X className="size-4" />} loading={decide.isPending} className="text-danger">
                  {t('reject')}
                </Button>
                <Button size="sm" variant="ghost" disabled={decide.isPending} onClick={() => setRejecting(false)}>
                  {t('cancel')}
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
                  hint={stop ? t('approval.holdStop', { label: stop.label }) : t('approval.holdRisk')}
                  confirmLabel={t('approval.holdConfirm')}
                >
                  {t('approval.hold')}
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
                  {t('approve')}
                </Button>
              )}
              <Button size="sm" variant="outline" icon={<X className="size-4" />} disabled={decide.isPending} onClick={() => setRejecting(true)}>
                {t('approval.rejectMore')}
              </Button>
              {canAlwaysAllow && (
                <Button size="sm" variant="ghost" icon={<ShieldCheck className="size-4" />} disabled={decide.isPending} onClick={() => setAlwaysAllow(true)}>
                  {t('approval.alwaysAllow')}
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
                  {t('run')}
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
  const who = approval.decidedBy === user.id ? t('you') : null;
  const what =
    approval.status === 'approved' && approval.ruleId
      ? { icon: <ShieldCheck className="size-4 text-success" />, text: t('allowedByRule') }
      : approval.status === 'approved'
        ? { icon: <CheckCircle2 className="size-4 text-success" />, text: t('approved') }
        : approval.status === 'rejected'
          ? { icon: <XCircle className="size-4 text-danger" />, text: t('rejected') }
          : { icon: <Ban className="size-4 text-subtle" />, text: t('expired') };
  return (
    <p className="flex min-w-0 items-center gap-2 rounded-lg border border-border bg-surface-2/60 px-3 py-1.5 text-sm text-muted" title={approval.comment ?? undefined}>
      <span className="shrink-0" aria-hidden>
        {what.icon}
      </span>
      <span className="min-w-0 truncate">
        <span className="font-medium text-fg">{what.text}</span>
        {who && approval.status !== 'cancelled' ? ` (${who})` : ''}: {agentName ? `${agentName} · ` : ''}
        {approval.title}
        {approval.status === 'rejected' && approval.comment ? t('outcome.reason', { reason: approval.comment }) : ''}
      </span>
      {approval.decidedAt && <span className="ml-auto shrink-0 text-xs text-subtle">{relativeTime(approval.decidedAt)}</span>}
    </p>
  );
}
