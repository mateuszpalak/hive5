import { RUN_TRIGGER_KINDS, type GateRequirementSource, type GateRequirementState, type GateRuleSet, type OrgRole, type RunProvenance } from '@hive/contracts';
import { lazyRecord } from '@/shell';
import { workflowsMessages } from './messages';
import type { Approval, GateCard, GateCardRequirement } from './types';

const { t } = workflowsMessages;

/** Pure helpers of the gate rules card and run provenance UI (PLAN §15.1 p.3, p.12). */

/** web translations of `GATE_REQUIREMENT_SOURCE_LABELS` / `GATE_REQUIREMENT_STATE_LABELS` (PLQ-478) */
export const SOURCE_LABEL: Readonly<Record<GateRequirementSource, string>> = lazyRecord(['org', 'project', 'workflow'], (k) => t(`ruleSource.${k}`));
export const STATE_LABEL: Readonly<Record<GateRequirementState, string>> = lazyRecord(['met', 'pending', 'failed'], (k) => t(`ruleState.${k}`));
/** web translation of `RUN_TRIGGER_LABELS` */
const TRIGGER_LABEL = lazyRecord(RUN_TRIGGER_KINDS, (k) => t(`trigger.${k}`));

export const STATE_TONE: Record<GateRequirementState, 'success' | 'warning' | 'danger'> = { met: 'success', pending: 'warning', failed: 'danger' };

const ROLES = ['member', 'admin', 'owner'] as const satisfies readonly OrgRole[];
export const ROLE_OPTIONS: readonly { readonly value: OrgRole; readonly label: string }[] = ROLES.map((value) => ({
  value,
  get label() {
    return t(`role.${value}`);
  },
}));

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

/** Headline of the card: "Gate blocked: 2 of 5 requirements met". */
export function cardHeadline(card: Pick<GateCard, 'requirements' | 'satisfied'>, status: Approval['status']): string {
  if (status === 'approved') return t('card.approved');
  if (status === 'rejected') return t('card.rejected');
  if (status === 'cancelled') return t('card.closed');
  const { met, total } = cardProgress(card);
  return card.satisfied ? t('card.allMet') : t('card.blocked', { met, count: total });
}

export function hasCiRequirement(card: Pick<GateCard, 'requirements'> | null | undefined): boolean {
  return !!card?.requirements.some((r) => r.kind === 'ci_check');
}

/**
 * Why the "Approve" button is disabled for the viewer (null = enabled). Uses the server's
 * explanation when there is one (independent review, not an approver, already decided).
 */
export function approveBlockReason(input: { access: { canApprove: boolean; reason: string | null } | undefined; missingArtifacts: string[] }): string | null {
  if (input.access && !input.access.canApprove) return input.access.reason ?? t('block.cannotApprove');
  if (input.missingArtifacts.length) return t('block.missingArtifacts', { artifacts: input.missingArtifacts.join(', ') });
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

/** "Webhook · github:pull_request.opened" + whether the run acts with the owner's authority. */
export function provenanceView(p: RunProvenance | null | undefined, names: { actor?: string | undefined } = {}): ProvenanceView {
  if (!p) return { label: t('provenance.unknown'), detail: null, trusted: true };
  const label = TRIGGER_LABEL[p.kind];
  const who = p.kind === 'user' || p.kind === 'agent' ? names.actor : undefined;
  const source = p.sourceId && !/^[0-9a-f-]{36}$/i.test(p.sourceId) ? p.sourceId : undefined;
  const detail = [who, source].filter(Boolean).join(' · ') || null;
  return { label, detail, trusted: p.onBehalfOfOwner };
}

export const AUTHORITY_TEXT: Readonly<Record<'trusted' | 'untrusted', string>> = lazyRecord(['trusted', 'untrusted'], (k) => t(`authority.${k}`));

// ---------------------------------------------------------------------------------------------
// rule set form (Settings → Gate rules)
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
    if (!Number.isInteger(n) || n < 1 || n > 20) error = t('rules.minApprovalsInvalid');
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

/** One line per rule for summaries ("Min. 2 approvals · CI checks: build"). */
export function rulesSummary(rules: GateRuleSet | null | undefined, memberName: (id: string) => string = (id) => id): string[] {
  if (!rules) return [];
  const out: string[] = [];
  if (rules.minApprovals) out.push(t('rules.minApprovals', { count: rules.minApprovals }));
  if (rules.requiredRoles?.length) out.push(t('rules.roles', { roles: rules.requiredRoles.map((r) => ROLE_OPTIONS.find((o) => o.value === r)?.label ?? r).join(', ') }));
  if (rules.requiredUserIds?.length) out.push(t('rules.people', { people: rules.requiredUserIds.map(memberName).join(', ') }));
  if (rules.requiredChecks?.length) out.push(t('rules.checks', { checks: rules.requiredChecks.join(', ') }));
  if (rules.requiredArtifacts?.length) out.push(t('rules.artifacts', { artifacts: rules.requiredArtifacts.join(', ') }));
  if (rules.independentReview) out.push(t('rules.independentReview'));
  return out;
}
