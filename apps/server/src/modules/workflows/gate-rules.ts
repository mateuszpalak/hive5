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

/**
 * Gate rules card (PLAN §15.1 p.12) and agent safeguards on gates (p.3a) — pure evaluation.
 *
 * Rules come from three levels: organization and project defaults (admins, Ustawienia → Reguły
 * bramek) and the approval node itself (workflow). Levels only ADD requirements: the strictest
 * minimum wins, role/person/check/artifact lists are unions, independent review is on when any
 * level asks for it. A requirement's `source` is the most general level that imposes it (that is
 * where it has to be changed).
 *
 * THE AGENT RULE: an agent's decision is recorded as an opinion attributed to the agent's owner;
 * it never counts toward any human requirement and therefore never passes a gate on its own.
 * With independent review, people who did the work (run initiator, task assignee — for an agent
 * initiator/assignee: its owner) cannot satisfy the review either.
 */

/** Requirement kinds of a card (`criteria` = one item of the acceptance-criteria checklist). */
export type GateCardRequirementKind = GateRequirementKind;
export type GateCardRequirement = GateRequirement;

export interface GateCard {
  requirements: GateCardRequirement[];
  satisfied: boolean;
  evaluatedAt: IsoDate;
  /** humans whose approval counts (after excluding authors under independent review) */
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

/** Decision of an agent on a gate: shown on the card, never counted. */
export interface AgentOpinion {
  agentId: Id;
  agentName: string;
  /** the agent's owner — the approval is attributed to them */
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
  /** the work was done through this agent (agent started the run / is the assignee) */
  viaAgentName?: string;
}

export type CiCheckState = 'success' | 'failure' | 'pending';
export interface CiStatus {
  /** GitHub integration configured for the org */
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
  /** artifacts required by the node (workflow level) */
  requiredArtifacts: string[];
  levels: GateRuleLevels;
  checklist: ChecklistItem[];
  decisions: GateDecision[];
  agentOpinions: AgentOpinion[];
  authors: GateAuthor[];
  /** org role of every member (non-members are absent) */
  roles: ReadonlyMap<Id, OrgRole>;
  names: ReadonlyMap<Id, string>;
  artifacts: ReadonlySet<string>;
  /** null = no CI requirement or not evaluated yet */
  ci: CiStatus | null;
  /** the run has a commit / PR to check (org/project-level CI rules only apply then) */
  hasCiTarget: boolean;
  /**
   * PLQ-457 (D36): the repository the gate checks (the CI target's, else the task's). A
   * `check@repo` rule applies only to that repository; unknown (null / absent) = every rule applies.
   */
  ciRepo?: GateCiRepo | null;
  /**
   * Lowercased slugs and GitHub owner/names of the org's repositories. When given, a check whose
   * part after `@` names none of them is a plain check name (`node@20` from before PLQ-457 stays
   * the check "node@20" and is never dropped).
   */
  knownCiRepos?: readonly string[] | null;
  now?: IsoDate;
}

// ---------------------------------------------------------------------------------------------
// rule sets
// ---------------------------------------------------------------------------------------------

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

/** Normalise a stored / submitted rule set (drops empty lists, trims, dedupes). */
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

/**
 * Workflow-level rules from an approval node's (rendered) config:
 * `requiredRoles`, `requiredUsers` (user ids), `requiredChecks`, `independentReview`.
 * Approvers / mode / minApprovals / requiredArtifacts stay node fields (the „approvers” requirement).
 */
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

/** Merge the levels (see the module comment). `nodeArtifacts` = the node's requiredArtifacts. */
export function mergeRuleLevels(levels: GateRuleLevels, nodeArtifacts: readonly string[] = []): EffectiveRules {
  const sets: [GateRequirementSource, GateRuleSet | null][] = SOURCE_ORDER.map((s) => [s, levels[s]]);
  let minApprovals: Sourced<number> | null = null;
  for (const [source, set] of sets) {
    // workflow-level minimum is part of the node's approvers requirement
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

// ---------------------------------------------------------------------------------------------
// criteria checklist
// ---------------------------------------------------------------------------------------------

const LIST_ITEM = /^\s*(?:[-*+]|\d+[.)])\s+(?:\[[ xX]\]\s*)?(.+?)\s*$/;

/**
 * Acceptance criteria written as a list („- Testy przechodzą”, „1. …”, „- [ ] …”) become a
 * checklist the approvers tick. Free text stays plain text (no checklist requirement).
 */
export function parseCriteriaChecklist(criteria: string): ChecklistItem[] {
  const items: ChecklistItem[] = [];
  for (const line of criteria.split(/\r?\n/)) {
    const m = LIST_ITEM.exec(line);
    if (m?.[1]) items.push({ id: `c${items.length + 1}`, label: m[1].slice(0, 300), checkedBy: null, checkedAt: null });
    if (items.length >= 30) break;
  }
  return items;
}

// ---------------------------------------------------------------------------------------------
// evaluation
// ---------------------------------------------------------------------------------------------

/** „1 akceptacja”, „2 akceptacje”, „5 akceptacji” */
export function approvalsWord(n: number): string {
  if (n === 1) return 'akceptacja';
  const mod10 = n % 10;
  const mod100 = n % 100;
  return mod10 >= 2 && mod10 <= 4 && (mod100 < 12 || mod100 > 14) ? 'akceptacje' : 'akceptacji';
}

const ROLE_GENITIVE: Record<OrgRole, string> = { owner: 'właściciela organizacji', admin: 'administratora', member: 'członka zespołu' };
const AUTHOR_REASON: Record<GateAuthorReason, string> = { starter: 'uruchomił(a) przebieg', assignee: 'przypisana osoba w zadaniu' };

const isAdminRole = (r: OrgRole | undefined) => r === 'admin' || r === 'owner';

/** People who may record a decision on the gate (admins may always override). */
export function gateDeciders(input: Pick<GateEvalInput, 'approverIds' | 'levels' | 'roles'>): Set<Id> {
  const rules = mergeRuleLevels(input.levels);
  const out = new Set<Id>(input.approverIds);
  for (const u of rules.users) if (input.roles.has(u.value)) out.add(u.value);
  for (const [id, role] of input.roles) {
    if (isAdminRole(role) || rules.roles.some((r) => roleAtLeast(role, r.value))) out.add(id);
  }
  return out;
}

/** Ids of the work's authors that independent review excludes (empty when it is off). */
export function excludedAuthors(input: Pick<GateEvalInput, 'levels' | 'authors'>): Set<Id> {
  return mergeRuleLevels(input.levels).independentReview ? new Set(input.authors.map((a) => a.userId)) : new Set();
}

export function approversNeeded(input: Pick<GateEvalInput, 'approverIds' | 'mode' | 'minApprovals'>): number {
  if (input.mode === 'all') return input.approverIds.length;
  return Math.max(1, Math.min(input.minApprovals ?? 1, input.approverIds.length));
}

export function evaluateGate(input: GateEvalInput): GateCard {
  const rules = mergeRuleLevels(input.levels, input.requiredArtifacts);
  const name = (id: Id | null | undefined) => (id ? (input.names.get(id) ?? 'Użytkownik') : 'nieznana osoba');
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

  // 1. agents never replace a human (always enforced — shown for transparency)
  {
    const agents = agentApprovals.map((o) => `${o.agentName}${o.ownerId ? ` (w imieniu: ${name(o.ownerId)})` : ''}`);
    const onlyAgents = agentApprovals.length > 0 && counted.length === 0;
    push({
      id: 'no_agent_substitute',
      kind: 'no_agent_substitute',
      label: 'Brak akceptacji agenta zamiast człowieka',
      source: 'org',
      state: onlyAgents ? 'pending' : 'met',
      detail: agents.length
        ? `Akceptacja agenta ${agents.join(', ')} nie liczy się jako akceptacja człowieka${onlyAgents ? ' — potrzebna decyzja osoby' : ''}`
        : 'Bramkę zatwierdzają tylko ludzie; decyzja agenta jest jedynie opinią',
    });
  }

  // 2. the node's approvers (mode / minApprovals); an admin who is not an approver may override
  {
    const needed = approversNeeded(input);
    const approverSet = new Set(input.approverIds);
    const fromApprovers = input.approverIds.filter((id) => countedSet.has(id));
    const override = counted.find((id) => !approverSet.has(id) && isAdminRole(input.roles.get(id)));
    const label =
      input.mode === 'all' && input.approverIds.length > 1
        ? `Akceptacja wszystkich wyznaczonych osób (${input.approverIds.length})`
        : needed > 1
          ? `Min. ${needed} ${approvalsWord(needed)} wyznaczonych osób`
          : 'Akceptacja wyznaczonej osoby';
    const blockedAuthors = input.approverIds.filter((id) => authorIds.has(id));
    const possible = input.approverIds.length - blockedAuthors.length >= needed;
    const parts = [`${Math.min(fromApprovers.length, needed)} z ${needed}`, `zatwierdzają: ${input.approverIds.map(name).join(', ') || '—'}`];
    if (!possible && !override) parts.push(`autor pracy (${blockedAuthors.map(name).join(', ')}) nie może zatwierdzić — potrzebny administrator`);
    push({
      id: 'approvers',
      kind: 'min_approvals',
      label,
      source: 'workflow',
      state: override || fromApprovers.length >= needed ? 'met' : 'pending',
      detail: override ? `Zatwierdzone przez administratora: ${name(override)}` : parts.join(' · '),
    });
  }

  // 3. minimum number of human approvals (org / project defaults)
  if (rules.minApprovals) {
    const n = rules.minApprovals.value;
    push({
      id: 'min_approvals',
      kind: 'min_approvals',
      label: `Co najmniej ${n} ${approvalsWord(n)} ludzi`,
      source: rules.minApprovals.source,
      state: counted.length >= n ? 'met' : 'pending',
      detail: `${Math.min(counted.length, n)} z ${n}${counted.length ? ` · ${counted.map(name).join(', ')}` : ''}`,
    });
  }

  // 4. required roles
  for (const r of rules.roles) {
    const by = counted.find((id) => {
      const role = input.roles.get(id);
      return role ? roleAtLeast(role, r.value) : false;
    });
    push({
      id: `role:${r.value}`,
      kind: 'required_role',
      label: `Akceptacja ${ROLE_GENITIVE[r.value]}`,
      source: r.source,
      state: by ? 'met' : 'pending',
      detail: by
        ? `Zatwierdził(a): ${name(by)}`
        : r.value === 'owner'
          ? 'Czeka na właściciela organizacji'
          : r.value === 'admin'
            ? 'Czeka na administratora lub właściciela organizacji'
            : 'Czeka na dowolnego członka zespołu',
    });
  }

  // 5. required people
  for (const u of rules.users) {
    const isAuthor = authorIds.has(u.value);
    const member = input.roles.has(u.value);
    push({
      id: `user:${u.value}`,
      kind: 'required_user',
      label: `Akceptacja: ${name(u.value)}`,
      source: u.source,
      state: countedSet.has(u.value) ? 'met' : isAuthor || !member ? 'failed' : 'pending',
      detail: countedSet.has(u.value)
        ? 'Zatwierdzone'
        : isAuthor
          ? `${name(u.value)} jest autorem pracy — przy niezależnym review nie może jej zatwierdzić`
          : !member
            ? 'Ta osoba nie należy już do organizacji — administrator musi zmienić regułę'
            : `Czeka na: ${name(u.value)}`,
    });
  }

  // 6. independent review
  if (rules.independentReview) {
    const who = authors.map((a) => `${name(a.userId)} (${a.viaAgentName ? `przez agenta ${a.viaAgentName}` : AUTHOR_REASON[a.reason]})`);
    const ownAgents = agentApprovals.filter((o) => o.ownerId && authorIds.has(o.ownerId)).map((o) => o.agentName);
    const notes = [
      who.length ? `Autor pracy: ${uniq(who).join(', ')} — jego akceptacja się nie liczy` : 'Autor pracy nieznany',
      approvedByAuthor.length ? `pominięto akceptację: ${approvedByAuthor.map(name).join(', ')}` : '',
      ownAgents.length ? `agent ${ownAgents.join(', ')} działa w imieniu autora, więc nie zapewnia niezależnego review` : '',
    ].filter(Boolean);
    push({
      id: 'independent_review',
      kind: 'independent_review',
      label: 'Niezależne review (zatwierdza ktoś inny niż autor)',
      source: rules.independentReview,
      state: counted.length > 0 ? 'met' : 'pending',
      detail: notes.join(' · '),
    });
  }

  // 7. criteria checklist
  for (const item of input.checklist) {
    push({
      id: `criteria:${item.id}`,
      kind: 'criteria',
      label: item.label,
      source: 'workflow',
      state: item.checkedBy ? 'met' : 'pending',
      detail: item.checkedBy ? `Potwierdził(a): ${name(item.checkedBy)}` : 'Do potwierdzenia przez zatwierdzającego',
    });
  }

  // 8. artifacts
  for (const a of rules.artifacts) {
    push({
      id: `artifact:${a.value}`,
      kind: 'required_artifact',
      label: `Artefakt: ${a.value}`,
      source: a.source,
      state: input.artifacts.has(a.value) ? 'met' : 'pending',
      detail: input.artifacts.has(a.value) ? 'Dodany' : 'Jeszcze nie powstał',
    });
  }

  // 9. CI checks. An org / project check with no trusted commit or PR to check stays pending —
  // leaving out the target must not remove an admin-imposed requirement — unless an admin's
  // approval waives it.
  const adminWaiver = counted.find((id) => isAdminRole(input.roles.get(id)));
  for (const c of rules.checks) {
    // PLQ-457: `build@payments` is required only on gates that check the payments repository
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
          ? `Brak commita lub pull requesta do sprawdzenia — wymóg uchylił administrator: ${name(adminWaiver)}`
          : 'Brak commita lub pull requesta do sprawdzenia (powiąż zadanie z PR-em albo uruchom z integracji GitHub) — administrator może uchylić ten wymóg, zatwierdzając bramkę',
      });
      continue;
    }
    const { state, detail } = ciState(input.ci, ref.name);
    push({ id: `ci:${c.value}`, kind: 'ci_check', label, source: c.source, state, ...(detail ? { detail } : {}) });
  }

  return { requirements: reqs, satisfied: isGateCardSatisfied(reqs), evaluatedAt: input.now ?? new Date().toISOString(), countedApproverIds: counted };
}

function ciState(ci: CiStatus | null, check: string): { state: GateRequirementState; detail?: string } {
  if (!ci) return { state: 'pending', detail: 'Sprawdzam stan CI…' };
  if (!ci.configured) return { state: 'pending', detail: 'Integracja GitHub nie jest skonfigurowana — nie można sprawdzić CI' };
  if (!ci.repo || !ci.ref) return { state: 'pending', detail: 'Brak commita lub pull requesta do sprawdzenia' };
  if (ci.error) return { state: 'pending', detail: `Nie udało się pobrać stanu CI: ${ci.error}` };
  const found = ci.checks.find((c) => c.name.toLowerCase() === check.toLowerCase());
  const where = `${ci.repo}@${ci.ref.slice(0, 7)}`;
  if (!found) return { state: 'pending', detail: `Check nie został jeszcze zgłoszony (${where})` };
  if (found.state === 'success') return { state: 'met', detail: `Zakończony sukcesem (${where})` };
  if (found.state === 'failure') return { state: 'failed', detail: `Nie przeszedł (${where}) — bramka czeka, aż check będzie zielony` };
  return { state: 'pending', detail: `W toku (${where})` };
}

/** Labels of what the gate still waits for (log lines, notifications). */
export function waitingFor(card: GateCard): string[] {
  return card.requirements.filter((r) => r.state !== 'met').map((r) => r.label);
}

/** Short summary for lists („3 z 5 wymagań spełnione”). */
export function cardSummary(card: Pick<GateCard, 'requirements'>): { met: number; total: number } {
  return { met: card.requirements.filter((r) => r.state === 'met').length, total: card.requirements.length };
}

/** Whether the card has CI requirements (the engine re-checks such gates periodically). */
export function hasCiRequirements(card: Pick<GateCard, 'requirements'> | null | undefined): boolean {
  return !!card?.requirements.some((r) => r.kind === 'ci_check');
}
