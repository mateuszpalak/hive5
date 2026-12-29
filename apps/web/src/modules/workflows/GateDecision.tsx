import { CheckCircle2, CircleHelp, XCircle } from 'lucide-react';
import type { ReactNode } from 'react';
import type { Id } from '@hive/contracts';
import { useSession } from '@/shell';
import { Badge, cn, toast } from '@/ui';
import { useDecideGate, useRefreshGate, useSetGateCriterion } from './api';
import { gateDecisionState, voteFeedback } from './gate-decision';
import type { GateDocument } from './document-review/use-gate-document';
import { hasCiRequirement } from './gate-logic';
import { AgentOpinions, GateRulesCard } from './GateRulesCard';
import { formatDateTime } from './meta';
import type { Approval, Catalog, RunDetail } from './types';
import { workflowsMessages } from './messages';
import { GateActions } from './run/gate-actions';
import { runMessages } from './run/run-messages';
import { errorMessage } from '@hive/contracts';

export { GATE_SHORTCUTS } from './run/gate-actions';

const { t: tr } = workflowsMessages;
const { t: rt } = runMessages;

export function GateHelp({ className }: { className?: string }) {
  return (
    <details className={cn('group text-sm', className)}>
      <summary className="inline-flex cursor-pointer list-none items-center gap-1 rounded-sm text-xs font-medium text-muted hover:text-ink focus-visible:outline-2 focus-visible:outline-honey [&::-webkit-details-marker]:hidden">
        <CircleHelp className="size-3.5" aria-hidden />
        {tr('whatIsAGate')}
      </summary>
      <p className="mt-1.5 max-w-prose rounded-md bg-raised px-3 py-2 text-xs leading-relaxed text-muted">{tr('aGateIsACheckpoint')}</p>
    </details>
  );
}

const SECTION = 'text-sm font-medium text-ink';

interface GateDecisionCardProps {
  detail: RunDetail;
  approval: Approval;
  catalog: Catalog | undefined;
  current: boolean;
  evidence?: ReactNode;
  document?: GateDocument;
}

export function GateDecisionCard({ detail, approval, catalog, current, evidence, document }: GateDecisionCardProps) {
  const { user, hasRole } = useSession();
  const decide = useDecideGate(detail.run.id);
  const tick = useSetGateCriterion(detail.run.id);
  const refresh = useRefreshGate(detail.run.id);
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

  const submit = async (decision: 'approve' | 'reject', comment: string): Promise<boolean> => {
    try {
      const next = await decide.mutateAsync({
        nodeId: approval.nodeId,
        decision,
        ...(comment ? { comment } : {}),
        ...(decision === 'approve' && checklist.length ? { checkedCriteria: checklist.filter((c) => c.checkedBy).map((c) => c.id) } : {}),
      });
      const fb = voteFeedback(
        decision,
        next?.approvals?.find((a) => a.id === approval.id),
        memberName,
      );
      toast[fb.tone](fb.title, { description: fb.description });
      return true;
    } catch (err) {
      toast.error(tr('couldNotSaveTheDecision'), { description: errorMessage(err) });
      return false;
    }
  };

  const onTick = (itemId: string, checked: boolean) =>
    void tick.mutateAsync({ nodeId: approval.nodeId, itemId, checked }).catch((err: Error) => toast.error(tr('couldNotSaveTheCriterion'), { description: err.message }));

  return (
    <section className="space-y-4" data-testid="gate-decision">
      {document?.view(mayDecide)}
      {evidence}
      <div className="flex flex-wrap items-center gap-2">
        <Badge tone={approval.status === 'approved' ? 'success' : approval.status === 'rejected' ? 'danger' : approval.status === 'pending' ? 'waiting' : 'neutral'}>
          {approval.status === 'approved' ? tr('gatePassed') : approval.status === 'rejected' ? tr('gateRejected') : approval.status === 'pending' ? tr('waitingForADecision') : tr('closed')}
        </Badge>
        {approval.status === 'pending' && <GateHelp className="ml-auto" />}
      </div>
      {approval.criteria && checklist.length === 0 && (
        <div>
          <h3 className={SECTION}>{tr('acceptanceCriteria')}</h3>
          <p className="mt-1 text-sm whitespace-pre-wrap">{approval.criteria}</p>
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
            <h3 className={SECTION}>{tr('requiredArtifacts')}</h3>
            <ul className="mt-1.5">
              {approval.requiredArtifacts.map((a) => (
                <li key={a} className="flex items-center gap-2 border-t border-line py-1.5 text-sm">
                  {have.has(a) ? <CheckCircle2 className="size-3.5 text-done" aria-hidden /> : <XCircle className="size-3.5 text-danger" aria-hidden />}
                  <span className="font-mono text-xs">{a}</span>
                </li>
              ))}
            </ul>
          </div>
        )
      )}
      {approval.card ? (
        (approval.deciderIds ?? []).length > 0 && <p className="text-small text-muted">{rt('othersCanDecide', { names: (approval.deciderIds ?? []).map(memberName).join(', ') })}</p>
      ) : (
        <p className="text-small text-muted">
          {tr('approversList', { names: approval.approverIds.map(memberName).join(', ') || '–' })}
          {approval.mode === 'all' ? tr('approversAll') : approval.minApprovals && approval.minApprovals > 1 ? tr('approversRequired', { count: approval.minApprovals }) : ''}
          {(approval.deciderIds ?? []).length > 0 && <> {tr('othersWhoCanDecide', { value: (approval.deciderIds ?? []).map(memberName).join(', ') })}</>}
        </p>
      )}
      <AgentOpinions opinions={approval.agentOpinions ?? []} memberName={memberName} />
      {detail.artifacts.length > 0 && (
        <div>
          <h3 className={SECTION}>{rt('artifacts')}</h3>
          <div className="mt-1.5 flex flex-wrap gap-1.5">
            {detail.artifacts.map((a) => (
              <span key={a.id} title={a.title} className="inline-flex h-6 max-w-full items-center truncate rounded-sm border border-line px-2 font-mono text-xs text-ink">
                {a.name}
              </span>
            ))}
          </div>
        </div>
      )}
      {approval.decisions.length > 0 && (
        <div>
          <h3 className={SECTION}>{rt('votes')}</h3>
          <ul className="mt-1.5">
            {approval.decisions.map((d, i) => (
              <li key={i} className="border-t border-line py-1.5 text-sm">
                <Badge tone={d.decision === 'approve' ? 'success' : 'danger'}>{d.decision === 'approve' ? tr('approved2') : tr('rejected2')}</Badge> {memberName(d.userId)}{' '}
                <span className="font-mono text-xs text-subtle">{formatDateTime(d.at)}</span>
                {approval.card && d.decision === 'approve' && approval.status === 'pending' && !approval.card.countedApproverIds.includes(d.userId) && (
                  <span className="ml-1 text-xs text-muted">{tr('doesNotCountTheAuthor')}</span>
                )}
                {d.comment && <p className="mt-0.5 whitespace-pre-wrap text-muted">{tr('text', { comment: d.comment })}</p>}
              </li>
            ))}
          </ul>
        </div>
      )}
      {mayDecide && (
        <GateActions
          blockReason={blockReason}
          note={approval.card && !approval.card.satisfied ? tr('yourVoteWillBeRecorded') : null}
          pending={decide.isPending}
          onSubmit={submit}
          {...(document ? { answers: document.answers } : {})}
        />
      )}
      {current && !mayDecide && approval.status === 'pending' && <p className="text-small text-muted">{access?.reason ?? tr('youAreNotAnApprover')}</p>}
    </section>
  );
}
