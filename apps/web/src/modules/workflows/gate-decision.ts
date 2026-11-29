import type { CelebrationKind } from '@/ui/celebrate';
import { approveBlockReason, cardProgress } from './gate-logic';
import type { Approval, GateAccess, RunDetail } from './types';

/**
 * One source of truth for deciding on a gate (PLAN §15.1 p.12): who may decide, why approving is
 * blocked, what the gate still waits for and what a recorded vote actually did. Used by the gate
 * card on the run page and by the summaries in „Do zatwierdzenia” — so no surface can approve
 * past the rules card, the checklist or missing artifacts.
 */

export interface DecisionViewer {
  userId: string;
  isAdmin: boolean;
}

export interface GateDecisionState {
  /** the viewer may vote on this gate now */
  mayDecide: boolean;
  /** why „Zatwierdź” is disabled (null = enabled) */
  blockReason: string | null;
  missingArtifacts: string[];
}

export function gateDecisionState(input: { approval: Approval; access: GateAccess | undefined; artifactNames: string[]; viewer: DecisionViewer; current: boolean }): GateDecisionState {
  const { approval, access, viewer } = input;
  const have = new Set(input.artifactNames);
  const missingArtifacts = approval.requiredArtifacts.filter((a) => !have.has(a));
  const isApprover = approval.approverIds.includes(viewer.userId) || (approval.deciderIds ?? []).includes(viewer.userId);
  const alreadyVoted = approval.decisions.some((d) => d.userId === viewer.userId);
  // the server tells whether (and why not) the viewer may decide — fallback for older servers
  const mayDecide = input.current && approval.status === 'pending' && (access ? access.canDecide : (isApprover || viewer.isAdmin) && !alreadyVoted);
  return { mayDecide, blockReason: approveBlockReason({ access, missingArtifacts }), missingArtifacts };
}

/** How many human approvals the approvers rule needs (mirror of the server's approversNeeded). */
export function approvalsNeeded(approval: Pick<Approval, 'mode' | 'minApprovals' | 'approverIds'>): number {
  if (approval.mode === 'all') return Math.max(1, approval.approverIds.length);
  return Math.max(1, Math.min(approval.minApprovals ?? 1, Math.max(1, approval.approverIds.length)));
}

/** Approvals that count (server card when present, otherwise plain approve votes). */
function countedIds(approval: Approval): string[] {
  if (approval.card) return approval.card.countedApproverIds;
  return [...new Set(approval.decisions.filter((d) => d.decision === 'approve').map((d) => d.userId))];
}

/** How many more approvals the approvers rule needs (0 = met). */
export function approvalsMissing(approval: Approval): number {
  if (approval.status !== 'pending') return 0;
  if (approval.card?.requirements.find((r) => r.id === 'approvers')?.state === 'met') return 0;
  const counted = new Set(countedIds(approval));
  return Math.max(0, approvalsNeeded(approval) - approval.approverIds.filter((id) => counted.has(id)).length);
}

/** Designated approvers the gate still waits for (empty when enough of them approved). */
export function waitingOn(approval: Approval): string[] {
  if (approvalsMissing(approval) === 0) return [];
  const counted = new Set(countedIds(approval));
  return approval.approverIds.filter((id) => !counted.has(id) && !approval.decisions.some((d) => d.userId === id));
}

export function plural(n: number, one: string, few: string, many: string): string {
  if (n === 1) return one;
  const d = n % 10;
  const t = n % 100;
  return d >= 2 && d <= 4 && (t < 12 || t > 14) ? few : many;
}

const people = (n: number) => `${n} ${plural(n, 'osobę', 'osoby', 'osób')}`;
const firstName = (name: string) => name.split(/\s+/)[0] ?? name;

/** Requirements of the card that are not met yet, except the approvals rule itself. */
function otherOpenRequirements(approval: Approval): number {
  return (approval.card?.requirements ?? []).filter((r) => r.state !== 'met' && r.id !== 'approvers').length;
}

/** One-line summary for lists: „2 z 6 wymagań spełnionych · czeka na: Bartka, Cezarego”. */
export function gateSummary(approval: Approval, memberName: (id: string) => string, viewerId?: string): { progress: string | null; waiting: string | null } {
  const progress = approval.card
    ? (() => {
        const { met, total } = cardProgress(approval.card);
        return `${met} z ${total} ${plural(total, 'wymagania', 'wymagań', 'wymagań')} ${plural(met, 'spełnione', 'spełnione', 'spełnionych')}`;
      })()
    : null;
  const all = waitingOn(approval);
  const mine = viewerId !== undefined && all.includes(viewerId);
  const ids = all.filter((id) => id !== viewerId);
  const shown = ids.slice(0, 3).map((id) => firstName(memberName(id)));
  const others = ids.length
    ? `${shown.join(', ')}${ids.length > shown.length ? ` i ${ids.length - shown.length} ${plural(ids.length - shown.length, 'inna osoba', 'inne osoby', 'innych osób')}` : ''}`
    : '';
  const waiting = mine ? `potrzebny Twój głos${others ? ` · czekają też: ${others}` : ''}` : others ? `czeka na: ${others}` : null;
  return { progress, waiting };
}

export interface VoteFeedback {
  tone: 'success' | 'info';
  title: string;
  description: string;
}

/**
 * What the vote really did, read from the gate after the server recorded it. Never says
 * „Zatwierdzono” when the gate still waits for other people or requirements.
 */
export function voteFeedback(decision: 'approve' | 'reject', after: Approval | undefined, memberName: (id: string) => string = () => 'osoba'): VoteFeedback {
  const title = after?.title ?? 'Bramka';
  if (!after) return { tone: 'info', title: 'Twój głos zapisany', description: title };
  if (after.status === 'approved') return { tone: 'success', title: 'Bramka przepuszczona', description: `${title} — przebieg idzie dalej.` };
  if (after.status === 'rejected') return { tone: 'info', title: 'Bramka odrzucona', description: `${title} — przebieg wraca do poprawek.` };
  if (decision === 'reject') return { tone: 'info', title: 'Twój sprzeciw zapisany', description: `${title} — czeka na decyzję pozostałych osób.` };
  const missing = approvalsMissing(after);
  const waiting = waitingOn(after).map((id) => firstName(memberName(id)));
  const parts: string[] = [];
  if (missing > 0) parts.push(`czeka jeszcze na ${people(missing)}${waiting.length && waiting.length <= 3 ? ` (${waiting.join(', ')})` : ''}`);
  const other = otherOpenRequirements(after);
  if (other > 0) parts.push(`${missing > 0 ? 'i ' : 'brakuje jeszcze: '}${other} ${plural(other, 'wymaganie', 'wymagania', 'wymagań')} na karcie`);
  return { tone: 'info', title: 'Twój głos zapisany', description: parts.length ? `${title} — ${parts.join(' ')}.` : `${title} — bramka sprawdza pozostałe wymagania.` };
}

export interface CelebrationSnapshot {
  runStatus: RunDetail['run']['status'];
  gates: Record<string, Approval['status']>;
}

export function celebrationSnapshot(detail: Pick<RunDetail, 'run' | 'approvals'>): CelebrationSnapshot {
  return { runStatus: detail.run.status, gates: Object.fromEntries(detail.approvals.map((a) => [a.id, a.status])) };
}

/**
 * The moment worth a bee between two observed states of a run: the run reached „Zakończony”, or a
 * gate that was open actually passed. Nothing on first load, nothing for a vote that only counted.
 */
export function celebrationFor(prev: CelebrationSnapshot | null, next: CelebrationSnapshot): CelebrationKind | null {
  if (!prev) return null;
  if (next.runStatus === 'succeeded' && prev.runStatus !== 'succeeded') return 'run-succeeded';
  for (const [id, status] of Object.entries(next.gates)) if (status === 'approved' && prev.gates[id] === 'pending') return 'gate-opened';
  return null;
}
