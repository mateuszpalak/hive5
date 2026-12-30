import { useId, useState } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { Ban, Check, CheckCircle2, ChevronRight, ExternalLink, OctagonPause, ShieldCheck, X, XCircle } from 'lucide-react';
import { approvalRisk, type ApprovalRisk, errorMessage } from '@hive/contracts';
import { lazyRecord, useSession } from '@/shell';
import { Badge, Button, cn, HoldButton, Markdown, RiskChips, Textarea, toast } from '@/ui';
import { useAgents, useDecideApproval, type LessonScope } from './api';
import { AgentAvatar } from './components';
import { AlwaysAllowPanel, useCanAlwaysAllow } from './permission-rules';
import { pretty, relativeTime } from './format';
import type { AgentApproval } from './types';
import { runMessages } from './run.messages';

const { t } = runMessages;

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

export function riskOf(a: Pick<AgentApproval, 'kind' | 'tool' | 'input' | 'title' | 'detail' | 'risk'>): ApprovalRisk {
  return a.risk ?? approvalRisk(a);
}

export function useCanDecide(approval: Pick<AgentApproval, 'actingUserId'>): boolean {
  const { user, hasRole } = useSession();
  return approval.actingUserId === user.id || hasRole('admin');
}

function commandOf(input: unknown): string | null {
  if (!input || typeof input !== 'object') return null;
  const command = (input as Record<string, unknown>)['command'];
  return typeof command === 'string' && command.trim() ? command : null;
}

const LESSON_DONE: Readonly<Record<LessonScope, string>> = lazyRecord(['shared', 'suggested'], (s) => t(`lesson.${s}`));

export function ApprovalCard({
  approval,
  showAgent = false,
  compact = false,
  inChat = false,
  bare = false,
  stateShown = false,
  onDecided,
}: {
  approval: AgentApproval;
  showAgent?: boolean;
  compact?: boolean;
  inChat?: boolean;
  bare?: boolean;
  stateShown?: boolean;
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
  const stop = approval.stopRule ?? null;
  const high = risk.level === 'high' || stop !== null;
  const isOwner = Boolean(agent && (agent.ownerId ?? agent.authorId) === user.id);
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
        onError: (err) => toast.error(t('decisionFailed'), { description: errorMessage(err) }),
      },
    );
  };

  const label = toolLabel(approval.tool);
  const hasInput = approval.kind === 'tool' && approval.input !== null && approval.input !== undefined;
  const command = hasInput && !compact ? commandOf(approval.input) : null;
  const detailInline = Boolean(approval.detail) && !compact && !inChat && approval.detail.trim() !== command?.trim();
  const collapsible = (hasInput || (Boolean(approval.detail) && inChat)) && !compact;

  return (
    <section
      aria-label={t(approval.kind === 'tool' ? 'approval.labelTool' : 'approval.labelDecision', { title: approvalTitle(approval) })}
      className={cn(!bare && 'card-quiet', !bare && (inChat ? 'p-3' : 'p-4'))}
    >
      <div className="flex items-start gap-3">
        {!bare && showAgent && agent && <AgentAvatar agent={agent} size="sm" />}
        <div className="min-w-0 flex-1 space-y-2.5">
          <ApprovalHead approval={approval} agentName={showAgent ? agent?.name : undefined} label={label} canDecide={canDecide} high={high} command={command} stateShown={stateShown} />
          <RiskChips risk={risk} />
          {detailInline && (
            <div className="max-h-64 overflow-y-auto rounded-lg bg-fill p-3 text-sm scrollbar-thin">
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
                  <div className="max-h-56 overflow-y-auto rounded-lg bg-fill p-3 scrollbar-thin">
                    <Markdown>{approval.detail}</Markdown>
                  </div>
                )}
                {hasInput && <pre className="max-h-48 overflow-auto rounded-lg bg-fill p-2 font-mono text-xs scrollbar-thin">{pretty(approval.input)}</pre>}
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
              <Button size="sm" variant="secondary" icon={<X className="size-4" />} disabled={decide.isPending} onClick={() => setRejecting(true)}>
                {t('approval.rejectMore')}
              </Button>
              {canAlwaysAllow && (
                <Button size="sm" variant="secondary" icon={<ShieldCheck className="size-4" />} disabled={decide.isPending} onClick={() => setAlwaysAllow(true)}>
                  {t('approval.alwaysAllow')}
                </Button>
              )}
              {showAgent && (
                <Button size="sm" variant="ghost" icon={<ExternalLink className="size-4" />} onClick={() => void navigate({ to: '/agents/runs/$runId', params: { runId: approval.runId } })}>
                  {t('run')}
                </Button>
              )}
              <span className="flex-1" aria-hidden />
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
            </div>
          )}
        </div>
      </div>
    </section>
  );
}

function ApprovalHead({
  approval,
  agentName,
  label,
  canDecide,
  high,
  command,
  stateShown,
}: {
  approval: AgentApproval;
  agentName: string | undefined;
  label: string | null;
  canDecide: boolean;
  high: boolean;
  command: string | null;
  stateShown: boolean;
}) {
  const stop = approval.stopRule ?? null;
  return (
    <>
      <div>
        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
          {!stateShown && <Badge tone="waiting">{canDecide ? t('approval.waitingForYou') : t('approval.waiting')}</Badge>}
          <p className="min-w-32 flex-1 font-medium break-words text-ink">
            <span className="sr-only">{approval.kind === 'tool' ? t('approval.asksTool') : t('approval.asksDecision')}: </span>
            {approvalTitle(approval)}
          </p>
          <span className="flex shrink-0 items-center gap-1.5 text-xs text-subtle max-sm:w-full">
            {agentName && <span>{agentName}</span>}
            {label && approval.kind === 'tool' && <span>{label}</span>}
            <span>{relativeTime(approval.createdAt)}</span>
          </span>
        </div>
        {(stop || high) && (
          <div className="mt-1.5 flex flex-wrap gap-1">
            {stop ? (
              <Badge tone="danger" title={stop.description} className="max-w-full whitespace-normal">
                <OctagonPause aria-hidden />
                {t('approval.stopRule', { label: stop.label })}
              </Badge>
            ) : (
              <Badge tone="danger">{t('approval.highRisk')}</Badge>
            )}
          </div>
        )}
        {stop && (
          <p className="mt-1.5 text-xs text-muted">
            {stop.description} {t('approval.stopHint')}
          </p>
        )}
      </div>
      {command && (
        <p className="rounded-sm border border-line bg-panel px-2.5 py-2 font-mono text-small break-all text-ink">
          <span className="text-subtle" aria-hidden>
            ${' '}
          </span>
          {command}
        </p>
      )}
    </>
  );
}

function approvalTitle(approval: AgentApproval): string {
  return approval.title || t('approval.hiddenTitle');
}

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
    <p className="card-quiet flex min-w-0 items-center gap-2 px-3 py-1.5 text-sm text-muted" title={approval.comment ?? undefined}>
      <span className="shrink-0" aria-hidden>
        {what.icon}
      </span>
      <span className="min-w-0 truncate">
        <span className="font-medium text-fg">{what.text}</span>
        {who && approval.status !== 'cancelled' ? ` (${who})` : ''}: {agentName ? `${agentName} · ` : ''}
        {approvalTitle(approval)}
        {approval.status === 'rejected' && approval.comment ? t('outcome.reason', { reason: approval.comment }) : ''}
      </span>
      {approval.decidedAt && <span className="ml-auto shrink-0 text-xs text-subtle">{relativeTime(approval.decidedAt)}</span>}
    </p>
  );
}
