import type { CelebrationKind } from '@/ui/celebrate';
import { approveBlockReason, cardProgress } from './gate-logic';
import { workflowsMessages } from './messages';
import type { Approval, GateAccess, RunDetail } from './types';

const { t } = workflowsMessages;

export interface DecisionViewer {
  userId: string;
  isAdmin: boolean;
}

export interface GateDecisionState {
  mayDecide: boolean;
  blockReason: string | null;
  missingArtifacts: string[];
}

export function gateDecisionState(input: { approval: Approval; access: GateAccess | undefined; artifactNames: string[]; viewer: DecisionViewer; current: boolean }): GateDecisionState {
  const { approval, access, viewer } = input;
  const have = new Set(input.artifactNames);
  const missingArtifacts = approval.requiredArtifacts.filter((a) => !have.has(a));
  const isApprover = approval.approverIds.includes(viewer.userId) || (approval.deciderIds ?? []).includes(viewer.userId);
  const alreadyVoted = approval.decisions.some((d) => d.userId === viewer.userId);
  const mayDecide = input.current && approval.status === 'pending' && (access ? access.canDecide : (isApprover || viewer.isAdmin) && !alreadyVoted);
  return { mayDecide, blockReason: approveBlockReason({ access, missingArtifacts }), missingArtifacts };
}

export function approvalsNeeded(approval: Pick<Approval, 'mode' | 'minApprovals' | 'approverIds'>): number {
  if (approval.mode === 'all') return Math.max(1, approval.approverIds.length);
  return Math.max(1, Math.min(approval.minApprovals ?? 1, Math.max(1, approval.approverIds.length)));
}

function countedIds(approval: Approval): string[] {
  if (approval.card) return approval.card.countedApproverIds;
  return [...new Set(approval.decisions.filter((d) => d.decision === 'approve').map((d) => d.userId))];
}

export function approvalsMissing(approval: Approval): number {
  if (approval.status !== 'pending') return 0;
  if (approval.card?.requirements.find((r) => r.id === 'approvers')?.state === 'met') return 0;
  const counted = new Set(countedIds(approval));
  return Math.max(0, approvalsNeeded(approval) - approval.approverIds.filter((id) => counted.has(id)).length);
}

export function waitingOn(approval: Approval): string[] {
  if (approvalsMissing(approval) === 0) return [];
  const counted = new Set(countedIds(approval));
  return approval.approverIds.filter((id) => !counted.has(id) && !approval.decisions.some((d) => d.userId === id));
}

const people = (n: number) => t('gate.people', { count: n });
const firstName = (name: string) => name.split(/\s+/)[0] ?? name;

function otherOpenRequirements(approval: Approval): number {
  return (approval.card?.requirements ?? []).filter((r) => r.state !== 'met' && r.id !== 'approvers').length;
}

export function gateSummary(approval: Approval, memberName: (id: string) => string, viewerId?: string): { progress: string | null; waiting: string | null } {
  const progress = approval.card
    ? (() => {
        const { met, total } = cardProgress(approval.card);
        return t('gate.progress', { met, total, requirements: t('gate.requirementsWord', { count: total }), metWord: t('gate.metWord', { count: met }) });
      })()
    : null;
  const all = waitingOn(approval);
  const mine = viewerId !== undefined && all.includes(viewerId);
  const ids = all.filter((id) => id !== viewerId);
  const shown = ids.slice(0, 3).map((id) => firstName(memberName(id)));
  const others = ids.length
    ? ids.length > shown.length
      ? t('gate.namesAndOthers', { names: shown.join(', '), others: t('gate.otherPeople', { count: ids.length - shown.length }) })
      : shown.join(', ')
    : '';
  const waiting = mine ? (others ? t('gate.yourVoteAlsoWaiting', { others }) : t('gate.yourVoteNeeded')) : others ? t('gate.waitingFor', { others }) : null;
  return { progress, waiting };
}

export interface VoteFeedback {
  tone: 'success' | 'info';
  title: string;
  description: string;
}

export function voteFeedback(decision: 'approve' | 'reject', after: Approval | undefined, memberName: (id: string) => string = () => t('gate.someone')): VoteFeedback {
  const title = after?.title ?? t('gate.gate');
  if (!after) return { tone: 'info', title: t('gate.voteSaved'), description: title };
  if (after.status === 'approved') return { tone: 'success', title: t('gate.passed'), description: t('gate.passedDescription', { title }) };
  if (after.status === 'rejected') return { tone: 'info', title: t('gate.rejected'), description: t('gate.rejectedDescription', { title }) };
  if (decision === 'reject') return { tone: 'info', title: t('gate.objectionSaved'), description: t('gate.objectionDescription', { title }) };
  const missing = approvalsMissing(after);
  const waiting = waitingOn(after).map((id) => firstName(memberName(id)));
  const parts: string[] = [];
  if (missing > 0)
    parts.push(waiting.length && waiting.length <= 3 ? t('gate.stillWaitingNamed', { people: people(missing), names: waiting.join(', ') }) : t('gate.stillWaiting', { people: people(missing) }));
  const other = otherOpenRequirements(after);
  if (other > 0) parts.push(missing > 0 ? t('gate.andRequirements', { count: other }) : t('gate.missingRequirements', { count: other }));
  return { tone: 'info', title: t('gate.voteSaved'), description: parts.length ? t('gate.voteDescription', { title, parts: parts.join(' ') }) : t('gate.checkingRest', { title }) };
}

export interface CelebrationSnapshot {
  runStatus: RunDetail['run']['status'];
  gates: Record<string, Approval['status']>;
}

export function celebrationSnapshot(detail: Pick<RunDetail, 'run' | 'approvals'>): CelebrationSnapshot {
  return { runStatus: detail.run.status, gates: Object.fromEntries(detail.approvals.map((a) => [a.id, a.status])) };
}

export function celebrationFor(prev: CelebrationSnapshot | null, next: CelebrationSnapshot): CelebrationKind | null {
  if (!prev) return null;
  if (next.runStatus === 'succeeded' && prev.runStatus !== 'succeeded') return 'run-succeeded';
  for (const [id, status] of Object.entries(next.gates)) if (status === 'approved' && prev.gates[id] === 'pending') return 'gate-opened';
  return null;
}
