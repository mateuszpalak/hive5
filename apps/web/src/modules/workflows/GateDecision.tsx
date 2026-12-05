import { useEffect, useRef, useState } from 'react';
import { CheckCircle2, CircleHelp, ShieldCheck, XCircle } from 'lucide-react';
import type { Id } from '@hive/contracts';
import { useSession, detectMac, isEditableTarget, isModalOpen, matchesShortcut, shortcutKeys } from '@/shell';
import { Badge, Button, cn, Textarea, toast } from '@/ui';
import { useDecideGate, useRefreshGate, useSetGateCriterion } from './api';
import { gateDecisionState, voteFeedback } from './gate-decision';
import { hasCiRequirement } from './gate-logic';
import { AgentOpinions, GateRulesCard } from './GateRulesCard';
import { formatDateTime } from './meta';
import type { Approval, Catalog, RunDetail } from './types';
import { workflowsMessages } from './messages';

const { t: tr } = workflowsMessages;

const IS_MAC = detectMac();

/** Gate decision shortcuts (shown on the card; bare letters never fire while typing). */
export const GATE_SHORTCUTS = { approve: 'mod+enter', reject: 'r', back: 'escape' } as const;

/** "What is a gate?": one short explanation, opened on demand where gates first appear. */
export function GateHelp({ className }: { className?: string }) {
  return (
    <details className={cn('group text-sm', className)}>
      <summary className="inline-flex cursor-pointer list-none items-center gap-1 rounded-md text-xs font-medium text-muted hover:text-fg focus-visible:outline-2 focus-visible:outline-ring [&::-webkit-details-marker]:hidden">
        <CircleHelp className="size-3.5" aria-hidden />
        {tr('whatIsAGate')}
      </summary>
      <p className="mt-1.5 max-w-prose rounded-lg bg-fill px-3 py-2 text-xs leading-relaxed text-muted">{tr('aGateIsACheckpoint')}</p>
    </details>
  );
}

function Keys({ keys }: { keys: string }) {
  return (
    <span className="inline-flex items-center gap-0.5" aria-hidden>
      {shortcutKeys(keys, IS_MAC).map((k, i) => (
        <kbd key={i} className="min-w-5 rounded border border-border bg-surface-2 px-1 py-px text-center font-sans text-[11px] leading-4 text-muted">
          {k === 'Enter' ? '↵' : k}
        </kbd>
      ))}
    </span>
  );
}

/**
 * The gate card with its decision: rules card (checklist ticking, CI refresh), approvers, agent
 * opinions, decisions so far and (for people who may decide) comment, approve and reject.
 * The only place a person votes on a gate; lists link here instead of approving in one click.
 */
export function GateDecisionCard({ detail, approval, catalog, current }: { detail: RunDetail; approval: Approval; catalog: Catalog | undefined; current: boolean }) {
  const { user, hasRole } = useSession();
  const decide = useDecideGate(detail.run.id);
  const tick = useSetGateCriterion(detail.run.id);
  const refresh = useRefreshGate(detail.run.id);
  const [comment, setComment] = useState('');
  const [rejecting, setRejecting] = useState(false);
  const commentRef = useRef<HTMLTextAreaElement>(null);
  const memberName = (id: Id) => catalog?.members.find((m) => m.id === id)?.name ?? tr('user');
  const { mayDecide, blockReason } = gateDecisionState({
    approval,
    access: detail.gateAccess?.[approval.id],
    artifactNames: detail.artifacts.map((a) => a.name),
    viewer: { userId: user.id, isAdmin: hasRole('admin') },
    current,
  });
  const access = detail.gateAccess?.[approval.id];
  const checklist = approval.checklist ?? [];
  const have = new Set(detail.artifacts.map((a) => a.name));

  const submit = async (decision: 'approve' | 'reject') => {
    if (decide.isPending) return;
    if (decision === 'approve' && blockReason) return;
    if (decision === 'reject' && !comment.trim()) return;
    try {
      const next = await decide.mutateAsync({
        nodeId: approval.nodeId,
        decision,
        ...(comment.trim() ? { comment: comment.trim() } : {}),
        // approving confirms the criteria ticked on the card (others stay open)
        ...(decision === 'approve' && checklist.length ? { checkedCriteria: checklist.filter((c) => c.checkedBy).map((c) => c.id) } : {}),
      });
      const fb = voteFeedback(
        decision,
        next?.approvals?.find((a) => a.id === approval.id),
        memberName,
      );
      toast[fb.tone](fb.title, { description: fb.description });
      setComment('');
      setRejecting(false);
    } catch (err) {
      toast.error(tr('couldNotSaveTheDecision'), { description: (err as Error).message });
    }
  };

  // keyboard: ⌘↵ / Ctrl+↵ approves (or sends the rejection), R starts a rejection, Esc goes back
  const live = useRef({ submit, rejecting, comment, blockReason });
  live.current = { submit, rejecting, comment, blockReason };
  useEffect(() => {
    if (!mayDecide) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || isModalOpen()) return;
      const s = live.current;
      const inOwnComment = e.target === commentRef.current;
      const typing = isEditableTarget(e.target);
      if (matchesShortcut(e, GATE_SHORTCUTS.approve, IS_MAC)) {
        if (typing && !inOwnComment) return;
        e.preventDefault();
        if (s.rejecting) {
          if (s.comment.trim()) void s.submit('reject');
          else commentRef.current?.focus();
        } else if (!s.blockReason) void s.submit('approve');
        return;
      }
      if (typing) return;
      if (!s.rejecting && matchesShortcut(e, GATE_SHORTCUTS.reject, IS_MAC)) {
        e.preventDefault();
        setRejecting(true);
        requestAnimationFrame(() => commentRef.current?.focus());
        return;
      }
      if (s.rejecting && matchesShortcut(e, GATE_SHORTCUTS.back, IS_MAC)) setRejecting(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [mayDecide]);

  const onTick = (itemId: string, checked: boolean) =>
    void tick.mutateAsync({ nodeId: approval.nodeId, itemId, checked }).catch((err: Error) => toast.error(tr('couldNotSaveTheCriterion'), { description: err.message }));

  return (
    // the quiet card (D70), like the gate summary in chat: pending ("waiting for a person", amber) and decided differ by the chip, never by a fill
    <section className="card-quiet space-y-3 p-3" data-testid="gate-decision">
      <div className="flex items-center gap-2">
        <span className="card-quiet-icon" aria-hidden>
          <ShieldCheck />
        </span>
        <span className="min-w-0 flex-1 font-medium">{approval.title}</span>
        <Badge tone={approval.status === 'approved' ? 'success' : approval.status === 'rejected' ? 'danger' : approval.status === 'pending' ? 'waiting' : 'neutral'}>
          {approval.status === 'approved' ? tr('gatePassed') : approval.status === 'rejected' ? tr('gateRejected') : approval.status === 'pending' ? tr('waitingForADecision') : tr('closed')}
        </Badge>
      </div>
      {approval.status === 'pending' && <GateHelp />}
      {approval.criteria && checklist.length === 0 && (
        <div>
          <div className="text-xs font-semibold text-subtle">{tr('acceptanceCriteria')}</div>
          <p className="mt-1 whitespace-pre-wrap text-sm">{approval.criteria}</p>
        </div>
      )}
      {approval.card ? (
        <GateRulesCard
          card={approval.card}
          status={approval.status}
          checklist={checklist}
          canTick={mayDecide}
          onTick={onTick}
          ticking={tick.isPending}
          {...(hasCiRequirement(approval.card)
            ? {
                onRefresh: () => void refresh.mutateAsync({ nodeId: approval.nodeId }).catch((err: Error) => toast.error(tr('couldNotRefresh'), { description: err.message })),
                refreshing: refresh.isPending,
              }
            : {})}
        />
      ) : (
        approval.requiredArtifacts.length > 0 && (
          <div>
            <div className="text-xs font-semibold text-subtle">{tr('requiredArtifacts')}</div>
            <ul className="mt-1 space-y-1">
              {approval.requiredArtifacts.map((a) => (
                <li key={a} className="flex items-center gap-1.5 text-sm">
                  {have.has(a) ? <CheckCircle2 className="size-4 text-success" /> : <XCircle className="size-4 text-danger" />}
                  <span className="font-mono text-[13px]">{a}</span>
                </li>
              ))}
            </ul>
          </div>
        )
      )}
      <div className="text-xs text-muted">
        {tr('approversList', { names: approval.approverIds.map(memberName).join(', ') || '–' })}
        {approval.mode === 'all' ? tr('approversAll') : approval.minApprovals && approval.minApprovals > 1 ? tr('approversRequired', { count: approval.minApprovals }) : ''}
        {(approval.deciderIds ?? []).length > 0 && <> {tr('othersWhoCanDecide', { value: (approval.deciderIds ?? []).map(memberName).join(', ') })}</>}
      </div>
      <AgentOpinions opinions={approval.agentOpinions ?? []} memberName={memberName} />
      {approval.decisions.length > 0 && (
        <ul className="space-y-1.5 border-t border-border-faint pt-2">
          {approval.decisions.map((d, i) => (
            <li key={i} className="text-sm">
              <Badge tone={d.decision === 'approve' ? 'success' : 'danger'}>{d.decision === 'approve' ? tr('approved2') : tr('rejected2')}</Badge> {memberName(d.userId)}{' '}
              <span className="text-xs text-subtle">{formatDateTime(d.at)}</span>
              {approval.card && d.decision === 'approve' && approval.status === 'pending' && !approval.card.countedApproverIds.includes(d.userId) && (
                <span className="ml-1 text-xs text-warning">{tr('doesNotCountTheAuthor')}</span>
              )}
              {d.comment && <p className="mt-0.5 whitespace-pre-wrap text-muted">{tr('text', { comment: d.comment })}</p>}
            </li>
          ))}
        </ul>
      )}
      {mayDecide && (
        <div className="space-y-2 border-t border-border-faint pt-3">
          <Textarea
            ref={commentRef}
            aria-label={rejecting ? tr('whatNeedsFixing') : tr('comment')}
            rows={rejecting ? 3 : 2}
            placeholder={rejecting ? tr('whatNeedsFixingRequired') : tr('commentOptional')}
            value={comment}
            onChange={(e) => setComment(e.target.value)}
          />
          {blockReason && !rejecting && <p className="text-xs text-danger">{blockReason}</p>}
          {!blockReason && !rejecting && approval.card && !approval.card.satisfied && <p className="text-xs text-muted">{tr('yourVoteWillBeRecorded')}</p>}
          <div className="flex flex-wrap items-center justify-end gap-2">
            {rejecting ? (
              <>
                <Button size="sm" variant="ghost" onClick={() => setRejecting(false)} aria-keyshortcuts="Escape">
                  {tr('back')}
                </Button>
                <Button
                  size="sm"
                  variant="danger"
                  disabled={!comment.trim()}
                  loading={decide.isPending}
                  onClick={() => void submit('reject')}
                  aria-keyshortcuts={IS_MAC ? 'Meta+Enter' : 'Control+Enter'}
                >
                  {tr('reject')}
                </Button>
              </>
            ) : (
              <>
                <Button size="sm" variant="outline" icon={<XCircle className="size-4" />} onClick={() => setRejecting(true)} aria-keyshortcuts="R">
                  {tr('reject2')}
                </Button>
                <Button
                  size="sm"
                  variant="primary"
                  icon={<CheckCircle2 className="size-4" />}
                  disabled={!!blockReason}
                  loading={decide.isPending}
                  onClick={() => void submit('approve')}
                  aria-keyshortcuts={IS_MAC ? 'Meta+Enter' : 'Control+Enter'}
                >
                  {tr('approve')}
                </Button>
              </>
            )}
          </div>
          <p className="hidden items-center justify-end gap-x-3 gap-y-1 text-[11px] text-subtle pointer-fine:flex pointer-fine:flex-wrap" data-testid="gate-shortcuts">
            {rejecting ? (
              <>
                <span className="inline-flex items-center gap-1">
                  <Keys keys={GATE_SHORTCUTS.approve} /> {tr('sendTheRejection')}
                </span>
                <span className="inline-flex items-center gap-1">
                  <Keys keys={GATE_SHORTCUTS.back} /> {tr('back2')}
                </span>
              </>
            ) : (
              <>
                {!blockReason && (
                  <span className="inline-flex items-center gap-1">
                    <Keys keys={GATE_SHORTCUTS.approve} /> {tr('approve2')}
                  </span>
                )}
                <span className="inline-flex items-center gap-1">
                  <Keys keys={GATE_SHORTCUTS.reject} /> {tr('reject3')}
                </span>
              </>
            )}
          </p>
        </div>
      )}
      {current && !mayDecide && approval.status === 'pending' && <p className="text-xs text-muted">{access?.reason ?? tr('youAreNotAnApprover')}</p>}
    </section>
  );
}
