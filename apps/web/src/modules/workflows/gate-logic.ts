import { GATE_REQUIREMENT_SOURCE_LABELS, GATE_REQUIREMENT_STATE_LABELS, RUN_TRIGGER_LABELS, type GateRequirementState, type GateRuleSet, type OrgRole, type RunProvenance } from '@hive/contracts';
import type { Approval, GateCard, GateCardRequirement } from './types';

/** Pure helpers of the gate rules card and run provenance UI (PLAN §15.1 p.3, p.12). */

export const SOURCE_LABEL = GATE_REQUIREMENT_SOURCE_LABELS;
export const STATE_LABEL = GATE_REQUIREMENT_STATE_LABELS;

export const STATE_TONE: Record<GateRequirementState, 'success' | 'warning' | 'danger'> = { met: 'success', pending: 'warning', failed: 'danger' };

export const ROLE_OPTIONS: { value: OrgRole; label: string }[] = [
  { value: 'member', label: 'Członek zespołu' },
  { value: 'admin', label: 'Administrator' },
  { value: 'owner', label: 'Właściciel organizacji' },
];

/** Requirements grouped for display: the agent rule first, then the rest in server order. */
export function orderedRequirements(card: GateCard): GateCardRequirement[] {
  return [...card.requirements].sort((a, b) => Number(b.kind === 'no_agent_substitute') - Number(a.kind === 'no_agent_substitute'));
}

export function cardProgress(card: Pick<GateCard, 'requirements'>): { met: number; total: number; failed: number } {
  return {
    met: card.requirements.filter((r) => r.state === 'met').length,
    failed: card.requirements.filter((r) => r.state === 'failed').length,
    total: card.requirements.length,
  };
}

/** Headline of the card: „Bramka zablokowana: 2 z 5 wymagań spełnione”. */
export function cardHeadline(card: Pick<GateCard, 'requirements' | 'satisfied'>, status: Approval['status']): string {
  if (status === 'approved') return 'Bramka zatwierdzona — wszystkie wymagania spełnione';
  if (status === 'rejected') return 'Bramka odrzucona';
  if (status === 'cancelled') return 'Bramka zamknięta';
  const { met, total } = cardProgress(card);
  return card.satisfied ? 'Wszystkie wymagania spełnione' : `Bramka zablokowana: ${met} z ${total} wymagań spełnionych`;
}

export function hasCiRequirement(card: Pick<GateCard, 'requirements'> | null | undefined): boolean {
  return !!card?.requirements.some((r) => r.kind === 'ci_check');
}

/**
 * Why the „Zatwierdź” button is disabled for the viewer (null = enabled). Uses the server's
 * explanation when there is one (independent review, not an approver, already decided).
 */
export function approveBlockReason(input: { access: { canApprove: boolean; reason: string | null } | undefined; missingArtifacts: string[] }): string | null {
  if (input.access && !input.access.canApprove) return input.access.reason ?? 'Nie możesz zatwierdzić tej bramki.';
  if (input.missingArtifacts.length) return `Brakuje artefaktów: ${input.missingArtifacts.join(', ')} — zatwierdzenie będzie możliwe po ich dodaniu.`;
  return null;
}

// ---------------------------------------------------------------------------------------------
// provenance
// ---------------------------------------------------------------------------------------------

export interface ProvenanceView {
  label: string;
  detail: string | null;
  trusted: boolean;
}

/** „Webhook · github:pull_request.opened” + whether the run acts with the owner's authority. */
export function provenanceView(p: RunProvenance | null | undefined, names: { actor?: string | undefined } = {}): ProvenanceView {
  if (!p) return { label: 'Nieznana przyczyna (przebieg sprzed v3)', detail: null, trusted: true };
  const label = RUN_TRIGGER_LABELS[p.kind];
  const who = p.kind === 'user' || p.kind === 'agent' ? names.actor : undefined;
  const source = p.sourceId && !/^[0-9a-f-]{36}$/i.test(p.sourceId) ? p.sourceId : undefined;
  const detail = [who, source].filter(Boolean).join(' · ') || null;
  return { label, detail, trusted: p.onBehalfOfOwner };
}

export const AUTHORITY_TEXT = {
  trusted: 'Działa z uprawnieniami właściciela',
  untrusted: 'Bez uprawnień właściciela — kroki agentów działają na serwerze, z najmniejszymi uprawnieniami',
} as const;

// ---------------------------------------------------------------------------------------------
// rule set form (Ustawienia → Reguły bramek)
// ---------------------------------------------------------------------------------------------

export interface RuleForm {
  minApprovals: string;
  requiredRoles: OrgRole[];
  requiredUserIds: string[];
  requiredChecks: string;
  requiredArtifacts: string;
  independentReview: boolean;
}

const splitList = (v: string): string[] => [
  ...new Set(
    v
      .split(/[\n,]/)
      .map((x) => x.trim())
      .filter(Boolean),
  ),
];

export function formFromRules(rules: GateRuleSet | null | undefined): RuleForm {
  return {
    minApprovals: rules?.minApprovals ? String(rules.minApprovals) : '',
    requiredRoles: rules?.requiredRoles ?? [],
    requiredUserIds: rules?.requiredUserIds ?? [],
    requiredChecks: (rules?.requiredChecks ?? []).join(', '),
    requiredArtifacts: (rules?.requiredArtifacts ?? []).join(', '),
    independentReview: rules?.independentReview === true,
  };
}

export function rulesFromForm(form: RuleForm): { rules: GateRuleSet; error: string | null } {
  const rules: GateRuleSet = {};
  let error: string | null = null;
  if (form.minApprovals.trim()) {
    const n = Number(form.minApprovals);
    if (!Number.isInteger(n) || n < 1 || n > 20) error = 'Liczba akceptacji musi być liczbą całkowitą od 1 do 20';
    else rules.minApprovals = n;
  }
  if (form.requiredRoles.length) rules.requiredRoles = [...new Set(form.requiredRoles)];
  if (form.requiredUserIds.length) rules.requiredUserIds = [...new Set(form.requiredUserIds)];
  const checks = splitList(form.requiredChecks);
  if (checks.length) rules.requiredChecks = checks;
  const artifacts = splitList(form.requiredArtifacts);
  if (artifacts.length) rules.requiredArtifacts = artifacts;
  if (form.independentReview) rules.independentReview = true;
  return { rules, error };
}

/** One line per rule for summaries („Min. 2 akceptacje · Checki CI: build”). */
export function rulesSummary(rules: GateRuleSet | null | undefined, memberName: (id: string) => string = (id) => id): string[] {
  if (!rules) return [];
  const out: string[] = [];
  if (rules.minApprovals) out.push(`Co najmniej ${rules.minApprovals} ${rules.minApprovals === 1 ? 'akceptacja' : rules.minApprovals < 5 ? 'akceptacje' : 'akceptacji'} ludzi`);
  if (rules.requiredRoles?.length) out.push(`Wymagane role: ${rules.requiredRoles.map((r) => ROLE_OPTIONS.find((o) => o.value === r)?.label ?? r).join(', ')}`);
  if (rules.requiredUserIds?.length) out.push(`Wymagane osoby: ${rules.requiredUserIds.map(memberName).join(', ')}`);
  if (rules.requiredChecks?.length) out.push(`Checki CI: ${rules.requiredChecks.join(', ')}`);
  if (rules.requiredArtifacts?.length) out.push(`Artefakty: ${rules.requiredArtifacts.join(', ')}`);
  if (rules.independentReview) out.push('Niezależne review');
  return out;
}
