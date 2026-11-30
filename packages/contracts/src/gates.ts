import type { Actor, ApprovalDecision, Id, IsoDate, OrgRole } from './domain.ts';

/**
 * PLAN §15.1 p.12 (rules card on a workflow gate and on a PR) and p.3a (agent approvals).
 *
 * THE RULE: an approval given by an agent never satisfies a required HUMAN approval. An agent's
 * approval is attributed to its owner — so it also cannot be the independent review of work done
 * by that owner (or by the owner's agents).
 */

export type GateRequirementSource = 'org' | 'project' | 'workflow';
export type GateRequirementState = 'met' | 'pending' | 'failed';

export type GateRequirementKind =
  /** at least N distinct human approvals */
  | 'min_approvals'
  /** an approval from someone with this org role (or higher) */
  | 'required_role'
  /** an approval from a specific person */
  | 'required_user'
  /** a CI check must pass (PR gates) */
  | 'ci_check'
  /** required artifact produced by an earlier step */
  | 'required_artifact'
  /** „brak akceptacji agenta zamiast człowieka” — always enforced, shown for transparency */
  | 'no_agent_substitute'
  /** the approver must not be the author of the work (nor the owner of the authoring agent) */
  | 'independent_review'
  /** one item of the gate's acceptance-criteria checklist, ticked by a person */
  | 'criteria';

export interface GateRequirement {
  /** stable id inside the card, e.g. "min_approvals", "role:admin", "user:<id>", "ci:build" */
  id: string;
  kind: GateRequirementKind;
  /** Polish label, e.g. „Min. 2 akceptacje”, „Check CI: build” */
  label: string;
  source: GateRequirementSource;
  state: GateRequirementState;
  /** e.g. „1 z 2”, „czeka na: Jan”, „Akceptacja agenta Reviewer nie liczy się jako ludzka” */
  detail?: string;
}

export interface GateRulesCard {
  requirements: GateRequirement[];
  /** every requirement is `met` — only then may the gate pass */
  satisfied: boolean;
  evaluatedAt: IsoDate;
}

export const GATE_REQUIREMENT_SOURCE_LABELS: Record<GateRequirementSource, string> = {
  org: 'Organizacja',
  project: 'Projekt',
  workflow: 'Workflow',
};

export const GATE_REQUIREMENT_STATE_LABELS: Record<GateRequirementState, string> = {
  met: 'Spełnione',
  pending: 'Oczekuje',
  failed: 'Niespełnione',
};

/** Rules configured at one level (org settings, project settings, workflow approval node). */
export interface GateRuleSet {
  minApprovals?: number;
  requiredRoles?: OrgRole[];
  requiredUserIds?: Id[];
  requiredChecks?: string[];
  requiredArtifacts?: string[];
  /**
   * approver must differ from the author of the work. Off unless a level (org / project / node)
   * turns it on — on by default would deadlock single-person orgs where the starter is the only
   * possible approver.
   */
  independentReview?: boolean;
}

export interface GateApprovalRecord {
  actor: Actor;
  /** agents: the agent's owner (the approval is attributed to them) */
  agentOwnerId?: Id | null;
  decision: ApprovalDecision;
  comment?: string;
  at: IsoDate;
}

export function isGateCardSatisfied(requirements: readonly Pick<GateRequirement, 'state'>[]): boolean {
  return requirements.every((r) => r.state === 'met');
}

/** The person an approval is attributed to (agent → its owner; null = owner unknown / system). */
export function attributedApprover(a: Pick<GateApprovalRecord, 'actor' | 'agentOwnerId'>): Id | null {
  if (a.actor.kind === 'user') return a.actor.id;
  if (a.actor.kind === 'agent') return a.agentOwnerId ?? null;
  return null;
}

/**
 * Distinct humans whose approval counts toward required human approvals:
 * - only `approve` decisions given by a USER (agent approvals never count, p.3a);
 * - with independent review, authors of the work are excluded (`authorUserIds` must contain the
 *   human authors AND the owners of agents that did the work);
 * - a later `reject` by the same person withdraws their approval.
 */
export function countedHumanApprovers(approvals: readonly GateApprovalRecord[], opts: { authorUserIds?: readonly Id[]; independentReview?: boolean } = {}): Id[] {
  const independent = opts.independentReview ?? true;
  const authors = new Set(opts.authorUserIds ?? []);
  const latest = new Map<Id, ApprovalDecision>();
  for (const a of [...approvals].sort((x, y) => x.at.localeCompare(y.at))) {
    if (a.actor.kind !== 'user') continue;
    latest.set(a.actor.id, a.decision);
  }
  return [...latest.entries()].filter(([id, d]) => d === 'approve' && !(independent && authors.has(id))).map(([id]) => id);
}

/** Agent approvals present on the gate (shown as „nie zastępuje akceptacji człowieka”). */
export function agentApprovals(approvals: readonly GateApprovalRecord[]): GateApprovalRecord[] {
  return approvals.filter((a) => a.actor.kind === 'agent' && a.decision === 'approve');
}

// ---------------------------------------------------------------------------------------------
// CI checks per repository (PLQ-457, D36)
// ---------------------------------------------------------------------------------------------

/**
 * A required CI check, optionally for one repository: `build` (any repository the gate checks) or
 * `build@payments` / `build@acme/payments` (only when the gate checks that repository; the part
 * after the last `@` is a project repository slug or a GitHub owner/name).
 */
export interface CiCheckRef {
  name: string;
  /** slug or owner/name as written; null = every repository */
  repo: string | null;
}

/** a repository reference after `@`: a project repository slug or a GitHub owner/name */
export const CI_CHECK_REPO_RE = /^(?:[a-z0-9][a-z0-9-]{0,62}|[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+)$/;

export function parseCiCheckRef(value: string): CiCheckRef {
  const v = value.trim();
  const at = v.lastIndexOf('@');
  if (at > 0 && at < v.length - 1) {
    const name = v.slice(0, at).trim();
    const repo = v.slice(at + 1).trim();
    if (name && CI_CHECK_REPO_RE.test(repo)) return { name, repo };
  }
  return { name: v, repo: null };
}

/** The repository a gate checks, with every name a `check@repo` rule may use for it. */
export interface GateCiRepo {
  /** display name */
  name: string;
  /** lowercased GitHub owner/name, repository slugs and ids */
  aliases: string[];
}

/** Does a check rule apply to the gate's repository? Unknown repository = it applies (never drops a rule). */
export function ciCheckApplies(ref: CiCheckRef, repo: GateCiRepo | null | undefined): boolean {
  if (!ref.repo || !repo) return true;
  return repo.aliases.includes(ref.repo.toLowerCase());
}

// ---------------------------------------------------------------------------------------------
// CI checks of a commit / PR (AutomationsService.ciChecks — GitHub check runs + statuses)
// ---------------------------------------------------------------------------------------------

export type CiCheckState = 'success' | 'failure' | 'pending';

export interface CiCheck {
  name: string;
  state: CiCheckState;
  url?: string | null;
}

export interface CiChecksResult {
  /** a GitHub integration with a token is configured (and enabled) for the org */
  configured: boolean;
  repo: string | null;
  /** commit SHA that was checked */
  ref: string | null;
  checks: CiCheck[];
  error?: string;
}

export interface CiChecksQuery {
  repo?: string;
  /** commit SHA or branch */
  ref?: string;
  /** pull request number — its head commit is checked when no ref is given */
  pullNumber?: number;
  /** project whose mapped repository is used when no repo is given */
  projectId?: Id;
  /**
   * PLQ-457 (D36): a project repository whose GitHub name is used when no repo is given (before
   * the project's primary repository). It must belong to the org and, with `projectId`, to that
   * project.
   */
  repoId?: Id;
}
