import { z } from 'zod';
import { ORG_ROLES, type Actor } from './identity.ts';
import type { ApprovalDecision } from './workflows.ts';
import type { Id, IsoDate } from './primitives.ts';

export type GateRequirementSource = 'org' | 'project' | 'workflow';
export type GateRequirementState = 'met' | 'pending' | 'failed';

export type GateRequirementKind = 'min_approvals' | 'required_role' | 'required_user' | 'ci_check' | 'required_artifact' | 'no_agent_substitute' | 'independent_review' | 'criteria';

export interface GateRequirement {
  id: string;
  kind: GateRequirementKind;
  label: string;
  source: GateRequirementSource;
  state: GateRequirementState;
  detail?: string;
}

export interface GateRulesCard {
  requirements: GateRequirement[];
  satisfied: boolean;
  evaluatedAt: IsoDate;
}

export const GATE_REQUIREMENT_SOURCE_LABELS: Record<GateRequirementSource, string> = {
  org: 'Organizacja',
  project: 'Projekt',
  workflow: 'Workflow',
};

export const GATE_REQUIREMENT_STATE_LABELS: Record<GateRequirementState, string> = {
  met: 'Met',
  pending: 'Pending',
  failed: 'Not met',
};

export const gateRuleSetSchema = z
  .object({
    minApprovals: z.number().int().min(1).max(20).optional(),
    requiredRoles: z.array(z.enum(ORG_ROLES)).max(3).optional(),
    requiredUserIds: z.array(z.string().uuid()).max(50).optional(),
    requiredChecks: z.array(z.string().trim().min(1).max(200)).max(30).optional(),
    requiredArtifacts: z.array(z.string().trim().min(1).max(80)).max(30).optional(),
    independentReview: z.boolean().optional(),
  })
  .strict();
export type GateRuleSet = z.infer<typeof gateRuleSetSchema>;

export interface GateApprovalRecord {
  actor: Actor;
  agentOwnerId?: Id | null;
  decision: ApprovalDecision;
  comment?: string;
  at: IsoDate;
}

export function isGateCardSatisfied(requirements: readonly Pick<GateRequirement, 'state'>[]): boolean {
  return requirements.every((r) => r.state === 'met');
}

export function attributedApprover(a: Pick<GateApprovalRecord, 'actor' | 'agentOwnerId'>): Id | null {
  if (a.actor.kind === 'user') return a.actor.id;
  if (a.actor.kind === 'agent') return a.agentOwnerId ?? null;
  return null;
}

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

export function agentApprovals(approvals: readonly GateApprovalRecord[]): GateApprovalRecord[] {
  return approvals.filter((a) => a.actor.kind === 'agent' && a.decision === 'approve');
}

export interface CiCheckRef {
  name: string;
  repo: string | null;
}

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

export interface GateCiRepo {
  name: string;
  aliases: string[];
}

export function ciCheckApplies(ref: CiCheckRef, repo: GateCiRepo | null | undefined): boolean {
  if (!ref.repo || !repo) return true;
  return repo.aliases.includes(ref.repo.toLowerCase());
}

export type CiCheckState = 'success' | 'failure' | 'pending';

export interface CiCheck {
  name: string;
  state: CiCheckState;
  url?: string | null;
}

export interface CiChecksResult {
  configured: boolean;
  repo: string | null;
  ref: string | null;
  checks: CiCheck[];
  error?: string;
}

export interface CiChecksQuery {
  repo?: string;
  ref?: string;
  pullNumber?: number;
  projectId?: Id;
  repoId?: Id;
}

export interface GateCard extends GateRulesCard {
  countedApproverIds: Id[];
}

export interface ApprovalDecisionEntry {
  userId: Id;
  decision: ApprovalDecision;
  comment: string | null;
  at: IsoDate;
}

export interface ChecklistItem {
  id: string;
  label: string;
  checkedBy: Id | null;
  checkedAt: IsoDate | null;
}

export interface AgentOpinion {
  agentId: Id;
  agentName: string;
  ownerId: Id | null;
  decision: ApprovalDecision;
  comment: string | null;
  at: IsoDate;
}

export interface GateRulesRow {
  orgId: Id;
  projectId: Id | null;
  rules: GateRuleSet;
  updatedBy: Id | null;
  updatedAt: IsoDate;
}

export interface GateRulesResponse {
  org: GateRulesRow | null;
  projects: GateRulesRow[];
  canEdit: boolean;
}
