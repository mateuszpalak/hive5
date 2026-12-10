import {
  ciCheckApplies,
  countedHumanApprovers,
  parseCiCheckRef,
  isGateCardSatisfied,
  roleAtLeast,
  type GateApprovalRecord,
  type GateCiRepo,
  type GateRequirement,
  type GateRequirementKind,
  type GateRequirementSource,
  type GateRequirementState,
  type GateRuleSet,
  type Id,
  type IsoDate,
  type OrgRole,
} from '@hive/contracts';
import { z } from 'zod';

export type GateCardRequirementKind = GateRequirementKind;
export type GateCardRequirement = GateRequirement;

export interface GateCard {
  requirements: GateCardRequirement[];
  satisfied: boolean;
  evaluatedAt: IsoDate;
  countedApproverIds: Id[];
}

export interface GateRuleLevels {
  org: GateRuleSet | null;
  project: GateRuleSet | null;
  workflow: GateRuleSet;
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
  decision: 'approve' | 'reject';
  comment: string | null;
  at: IsoDate;
}

export interface GateDecision {
  userId: Id;
  decision: 'approve' | 'reject';
  comment: string | null;
  at: IsoDate;
}

export type GateAuthorReason = 'starter' | 'assignee';
export interface GateAuthor {
  userId: Id;
  reason: GateAuthorReason;
  viaAgentName?: string;
}

export type CiCheckState = 'success' | 'failure' | 'pending';
export interface CiStatus {
  configured: boolean;
  repo: string | null;
  ref: string | null;
  checks: { name: string; state: CiCheckState; url?: string | null }[];
  error?: string;
}

export interface GateEvalInput {
  approverIds: Id[];
  mode: 'any' | 'all';
  minApprovals: number | null;
  requiredArtifacts: string[];
  levels: GateRuleLevels;
  checklist: ChecklistItem[];
  decisions: GateDecision[];
  agentOpinions: AgentOpinion[];
  authors: GateAuthor[];
  roles: ReadonlyMap<Id, OrgRole>;
  names: ReadonlyMap<Id, string>;
  artifacts: ReadonlySet<string>;
  ci: CiStatus | null;
  hasCiTarget: boolean;
  ciRepo?: GateCiRepo | null;
  knownCiRepos?: readonly string[] | null;
  now?: IsoDate;
}

export const ORG_ROLE_VALUES = ['member', 'admin', 'owner'] as const satisfies readonly OrgRole[];

export const gateRuleSetSchema = z
  .object({
    minApprovals: z.number().int().min(1).max(20).optional(),
    requiredRoles: z.array(z.enum(ORG_ROLE_VALUES)).max(3).optional(),
    requiredUserIds: z.array(z.string().uuid()).max(50).optional(),
    requiredChecks: z.array(z.string().trim().min(1).max(200)).max(30).optional(),
    requiredArtifacts: z.array(z.string().trim().min(1).max(80)).max(30).optional(),
    independentReview: z.boolean().optional(),
  })
  .strict();

const uniq = <T>(xs: readonly T[]): T[] => [...new Set(xs)];

export function cleanRuleSet(raw: unknown): GateRuleSet {
  const pre: Record<string, unknown> = raw && typeof raw === 'object' && !Array.isArray(raw) ? { ...(raw as Record<string, unknown>) } : {};
  for (const k of ['requiredChecks', 'requiredArtifacts'] as const) {
    if (Array.isArray(pre[k])) pre[k] = (pre[k] as unknown[]).map((v) => (typeof v === 'string' ? v.trim() : v)).filter((v) => v !== '');
  }
  const parsed = gateRuleSetSchema.safeParse(pre);
  if (!parsed.success) return {};
  const r = parsed.data;
  const out: GateRuleSet = {};
  if (r.minApprovals) out.minApprovals = r.minApprovals;
  if (r.requiredRoles?.length) out.requiredRoles = uniq(r.requiredRoles);
  if (r.requiredUserIds?.length) out.requiredUserIds = uniq(r.requiredUserIds);
  if (r.requiredChecks?.length) out.requiredChecks = uniq(r.requiredChecks.map((c) => c.trim()).filter(Boolean));
  if (r.requiredArtifacts?.length) out.requiredArtifacts = uniq(r.requiredArtifacts.map((c) => c.trim()).filter(Boolean));
  if (r.independentReview !== undefined) out.independentReview = r.independentReview;
  return out;
}

const strList = (v: unknown): string[] => (Array.isArray(v) ? v : typeof v === 'string' ? v.split(/[\n,]/) : []).map((x) => (typeof x === 'string' ? x.trim() : '')).filter(Boolean);

export function workflowRulesFromConfig(config: Record<string, unknown>): GateRuleSet {
  const roles = strList(config['requiredRoles']).filter((r): r is OrgRole => (ORG_ROLE_VALUES as readonly string[]).includes(r));
  const users = strList(config['requiredUsers'] ?? config['requiredUserIds']).filter((u) => /^[0-9a-f-]{36}$/i.test(u));
  const checks = strList(config['requiredChecks']);
  const out: GateRuleSet = {};
  if (roles.length) out.requiredRoles = uniq(roles);
  if (users.length) out.requiredUserIds = uniq(users);
  if (checks.length) out.requiredChecks = uniq(checks);
  if (config['independentReview'] === true || config['independentReview'] === 'true') out.independentReview = true;
  return out;
}

const SOURCE_ORDER: GateRequirementSource[] = ['org', 'project', 'workflow'];

interface Sourced<T> {
  value: T;
  source: GateRequirementSource;
}

export interface EffectiveRules {
  minApprovals: Sourced<number> | null;
  roles: Sourced<OrgRole>[];
  users: Sourced<Id>[];
  checks: Sourced<string>[];
  artifacts: Sourced<string>[];
  independentReview: GateRequirementSource | null;
}

export function mergeRuleLevels(levels: GateRuleLevels, nodeArtifacts: readonly string[] = []): EffectiveRules {
  const sets: [GateRequirementSource, GateRuleSet | null][] = SOURCE_ORDER.map((s) => [s, levels[s]]);
  let minApprovals: Sourced<number> | null = null;
  for (const [source, set] of sets) {
    if (source === 'workflow' || !set?.minApprovals) continue;
    if (!minApprovals || set.minApprovals > minApprovals.value) minApprovals = { value: set.minApprovals, source };
  }
  const collect = <T>(pick: (s: GateRuleSet) => readonly T[] | undefined, extra: [GateRequirementSource, readonly T[]][] = []): Sourced<T>[] => {
    const out = new Map<T, GateRequirementSource>();
    for (const [source, set] of sets) for (const v of (set && pick(set)) ?? []) if (!out.has(v)) out.set(v, source);
    for (const [source, list] of extra) for (const v of list) if (!out.has(v)) out.set(v, source);
    return [...out.entries()].map(([value, source]) => ({ value, source }));
  };
  const independent = sets.find(([, set]) => set?.independentReview === true)?.[0] ?? null;
  return {
    minApprovals,
    roles: collect((s) => s.requiredRoles),
    users: collect((s) => s.requiredUserIds),
    checks: collect((s) => s.requiredChecks),
    artifacts: collect((s) => s.requiredArtifacts, [['workflow', nodeArtifacts]]),
    independentReview: independent,
  };
}

const LIST_ITEM = /^\s*(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s*)?(.+?)\s*$/;

export function parseCriteriaChecklist(criteria: string): ChecklistItem[] {
  const items: ChecklistItem[] = [];
  for (const line of criteria.split(/\r?\n/)) {
    const m = LIST_ITEM.exec(line);
    if (m?.[1]) items.push({ id: `c${items.length + 1}`, label: m[1].slice(0, 300), checkedBy: null, checkedAt: null });
    if (items.length >= 30) break;
  }
  return items;
}

export function approvalsWord(n: number): string {
  return n === 1 ? 'approval' : 'approvals';
}

const ROLE_GENITIVE: Record<OrgRole, string> = { owner: 'an organization owner', admin: 'an admin', member: 'a team member' };
const AUTHOR_REASON: Record<GateAuthorReason, string> = { starter: 'started the run', assignee: 'assigned to the task' };

const isAdminRole = (r: OrgRole | undefined) => r === 'admin' || r === 'owner';

export function gateDeciders(input: Pick<GateEvalInput, 'approverIds' | 'levels' | 'roles'>): Set<Id> {
  const rules = mergeRuleLevels(input.levels);
  const out = new Set<Id>(input.approverIds);
  for (const u of rules.users) if (input.roles.has(u.value)) out.add(u.value);
  for (const [id, role] of input.roles) {
    if (isAdminRole(role) || rules.roles.some((r) => roleAtLeast(role, r.value))) out.add(id);
  }
  return out;
}

export function excludedAuthors(input: Pick<GateEvalInput, 'levels' | 'authors'>): Set<Id> {
  return mergeRuleLevels(input.levels).independentReview ? new Set(input.authors.map((a) => a.userId)) : new Set();
}

export function approversNeeded(input: Pick<GateEvalInput, 'approverIds' | 'mode' | 'minApprovals'>): number {
  if (input.mode === 'all') return input.approverIds.length;
  return Math.max(1, Math.min(input.minApprovals ?? 1, input.approverIds.length));
}

export function evaluateGate(input: GateEvalInput): GateCard {
  const rules = mergeRuleLevels(input.levels, input.requiredArtifacts);
  const name = (id: Id | null | undefined) => (id ? (input.names.get(id) ?? 'User') : 'unknown person');
  const authors = rules.independentReview ? input.authors : [];
  const authorIds = new Set(authors.map((a) => a.userId));
  const records: GateApprovalRecord[] = input.decisions.map((d) => ({ actor: { kind: 'user', id: d.userId }, decision: d.decision, at: d.at }));
  const counted = countedHumanApprovers(records, { authorUserIds: [...authorIds], independentReview: rules.independentReview !== null });
  const countedSet = new Set(counted);
  const approvedByAuthor = [...new Set(input.decisions.filter((d) => d.decision === 'approve' && authorIds.has(d.userId)).map((d) => d.userId))];
  const agentApprovals = input.agentOpinions.filter((o) => o.decision === 'approve');
  const reqs: GateCardRequirement[] = [];
  const push = (r: Omit<GateCardRequirement, 'detail'> & { detail?: string | undefined }) => {
    const { detail, ...rest } = r;
    reqs.push(detail ? { ...rest, detail } : rest);
  };

  {
    const agents = agentApprovals.map((o) => `${o.agentName}${o.ownerId ? ` (on behalf of: ${name(o.ownerId)})` : ''}`);
    const onlyAgents = agentApprovals.length > 0 && counted.length === 0;
    push({
      id: 'no_agent_substitute',
      kind: 'no_agent_substitute',
      label: 'No agent approval instead of a human',
      source: 'org',
      state: onlyAgents ? 'pending' : 'met',
      detail: agents.length
        ? `The approval of the agent ${agents.join(', ')} does not count as human approval${onlyAgents ? '; a person decision is needed' : ''}`
        : 'Only people approve the gate; an agent decision is only an opinion',
    });
  }

  {
    const needed = approversNeeded(input);
    const approverSet = new Set(input.approverIds);
    const fromApprovers = input.approverIds.filter((id) => countedSet.has(id));
    const override = counted.find((id) => !approverSet.has(id) && isAdminRole(input.roles.get(id)));
    const label =
      input.mode === 'all' && input.approverIds.length > 1
        ? `Approval of all designated people (${input.approverIds.length})`
        : needed > 1
          ? `At least ${needed} ${approvalsWord(needed)} of designated people`
          : 'Approval of the designated person';
    const blockedAuthors = input.approverIds.filter((id) => authorIds.has(id));
    const possible = input.approverIds.length - blockedAuthors.length >= needed;
    const parts = [`${Math.min(fromApprovers.length, needed)} of ${needed}`, `approvers: ${input.approverIds.map(name).join(', ') || 'none'}`];
    if (!possible && !override) parts.push(`the author of the work (${blockedAuthors.map(name).join(', ')}) cannot approve; an admin is needed`);
    push({
      id: 'approvers',
      kind: 'min_approvals',
      label,
      source: 'workflow',
      state: override || fromApprovers.length >= needed ? 'met' : 'pending',
      detail: override ? `Approved by an admin: ${name(override)}` : parts.join(' · '),
    });
  }

  if (rules.minApprovals) {
    const n = rules.minApprovals.value;
    push({
      id: 'min_approvals',
      kind: 'min_approvals',
      label: `At least ${n} human ${approvalsWord(n)}`,
      source: rules.minApprovals.source,
      state: counted.length >= n ? 'met' : 'pending',
      detail: `${Math.min(counted.length, n)} of ${n}${counted.length ? ` · ${counted.map(name).join(', ')}` : ''}`,
    });
  }

  for (const r of rules.roles) {
    const by = counted.find((id) => {
      const role = input.roles.get(id);
      return role ? roleAtLeast(role, r.value) : false;
    });
    push({
      id: `role:${r.value}`,
      kind: 'required_role',
      label: `Approval of ${ROLE_GENITIVE[r.value]}`,
      source: r.source,
      state: by ? 'met' : 'pending',
      detail: by
        ? `Approved by: ${name(by)}`
        : r.value === 'owner'
          ? 'Waiting for an organization owner'
          : r.value === 'admin'
            ? 'Waiting for an admin or an organization owner'
            : 'Waiting for any team member',
    });
  }

  for (const u of rules.users) {
    const isAuthor = authorIds.has(u.value);
    const member = input.roles.has(u.value);
    push({
      id: `user:${u.value}`,
      kind: 'required_user',
      label: `Approval: ${name(u.value)}`,
      source: u.source,
      state: countedSet.has(u.value) ? 'met' : isAuthor || !member ? 'failed' : 'pending',
      detail: countedSet.has(u.value)
        ? 'Approved'
        : isAuthor
          ? `${name(u.value)} is the author of the work; with an independent review they cannot approve it`
          : !member
            ? 'This person is no longer a member of the organization; an admin has to change the rule'
            : `Waiting for: ${name(u.value)}`,
    });
  }

  if (rules.independentReview) {
    const who = authors.map((a) => `${name(a.userId)} (${a.viaAgentName ? `through the agent ${a.viaAgentName}` : AUTHOR_REASON[a.reason]})`);
    const ownAgents = agentApprovals.filter((o) => o.ownerId && authorIds.has(o.ownerId)).map((o) => o.agentName);
    const notes = [
      who.length ? `Author of the work: ${uniq(who).join(', ')}; their approval does not count` : 'Author of the work unknown',
      approvedByAuthor.length ? `skipped approval: ${approvedByAuthor.map(name).join(', ')}` : '',
      ownAgents.length ? `the agent ${ownAgents.join(', ')} acts for the author, so it does not give an independent review` : '',
    ].filter(Boolean);
    push({
      id: 'independent_review',
      kind: 'independent_review',
      label: 'Independent review (approved by someone other than the author)',
      source: rules.independentReview,
      state: counted.length > 0 ? 'met' : 'pending',
      detail: notes.join(' · '),
    });
  }

  for (const item of input.checklist) {
    push({
      id: `criteria:${item.id}`,
      kind: 'criteria',
      label: item.label,
      source: 'workflow',
      state: item.checkedBy ? 'met' : 'pending',
      detail: item.checkedBy ? `Confirmed by: ${name(item.checkedBy)}` : 'To be confirmed by an approver',
    });
  }

  for (const a of rules.artifacts) {
    push({
      id: `artifact:${a.value}`,
      kind: 'required_artifact',
      label: `Artifact: ${a.value}`,
      source: a.source,
      state: input.artifacts.has(a.value) ? 'met' : 'pending',
      detail: input.artifacts.has(a.value) ? 'Added' : 'Not created yet',
    });
  }

  const adminWaiver = counted.find((id) => isAdminRole(input.roles.get(id)));
  for (const c of rules.checks) {
    const parsed = parseCiCheckRef(c.value);
    const ref = parsed.repo && input.knownCiRepos && !input.knownCiRepos.includes(parsed.repo.toLowerCase()) ? { name: c.value.trim(), repo: null } : parsed;
    if (!ciCheckApplies(ref, input.ciRepo)) continue;
    const label = ref.repo ? `Check CI: ${ref.name} (${ref.repo})` : `Check CI: ${c.value}`;
    if (c.source !== 'workflow' && !input.hasCiTarget) {
      push({
        id: `ci:${c.value}`,
        kind: 'ci_check',
        label,
        source: c.source,
        state: adminWaiver ? 'met' : 'pending',
        detail: adminWaiver
          ? `No commit or pull request to check; the requirement was waived by an admin: ${name(adminWaiver)}`
          : 'No commit or pull request to check (link the task to a PR or run it from the GitHub integration); an admin can waive this requirement by approving the gate',
      });
      continue;
    }
    const { state, detail } = ciState(input.ci, ref.name);
    push({ id: `ci:${c.value}`, kind: 'ci_check', label, source: c.source, state, ...(detail ? { detail } : {}) });
  }

  return { requirements: reqs, satisfied: isGateCardSatisfied(reqs), evaluatedAt: input.now ?? new Date().toISOString(), countedApproverIds: counted };
}

function ciState(ci: CiStatus | null, check: string): { state: GateRequirementState; detail?: string } {
  if (!ci) return { state: 'pending', detail: 'Checking the CI state…' };
  if (!ci.configured) return { state: 'pending', detail: 'The GitHub integration is not configured; CI cannot be checked' };
  if (!ci.repo || !ci.ref) return { state: 'pending', detail: 'No commit or pull request to check' };
  if (ci.error) return { state: 'pending', detail: `Could not get the CI state: ${ci.error}` };
  const found = ci.checks.find((c) => c.name.toLowerCase() === check.toLowerCase());
  const where = `${ci.repo}@${ci.ref.slice(0, 7)}`;
  if (!found) return { state: 'pending', detail: `The check was not reported yet (${where})` };
  if (found.state === 'success') return { state: 'met', detail: `Succeeded (${where})` };
  if (found.state === 'failure') return { state: 'failed', detail: `Failed (${where}); the gate waits until the check is green` };
  return { state: 'pending', detail: `In progress (${where})` };
}

export function waitingFor(card: GateCard): string[] {
  return card.requirements.filter((r) => r.state !== 'met').map((r) => r.label);
}

export function cardSummary(card: Pick<GateCard, 'requirements'>): { met: number; total: number } {
  return { met: card.requirements.filter((r) => r.state === 'met').length, total: card.requirements.length };
}

export function hasCiRequirements(card: Pick<GateCard, 'requirements'> | null | undefined): boolean {
  return !!card?.requirements.some((r) => r.kind === 'ci_check');
}
