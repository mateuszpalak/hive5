import type { Actor, GateCiRepo, GateRuleSet, Id, JsonObject, OrgRole, ProjectRepo, RunProvenance, StartWorkflowRunInput, Task } from '@hive/contracts';
import { makeProvenance, roleAtLeast, runProvenanceSchema } from '@hive/contracts';
import type { ModuleContext, Queryable } from '../../sdk.ts';
import {
  cleanRuleSet,
  evaluateGate,
  gateDeciders,
  mergeRuleLevels,
  workflowRulesFromConfig,
  type CiStatus,
  type GateAuthor,
  type GateCard,
  type GateEvalInput,
  type GateRuleLevels,
} from './gate-rules.ts';
import * as store from './store.ts';
import type { CiTarget, RunRow, WorkflowApproval } from './types.ts';

/**
 * Context loading for gate rules (PLAN §15.1 p.12) and run provenance (p.3b) — the I/O around
 * the pure evaluation in `gate-rules.ts`.
 */

// ---------------------------------------------------------------------------------------------
// provenance
// ---------------------------------------------------------------------------------------------

/**
 * Provenance of a new run. A caller acting for a trigger (automations) passes it explicitly;
 * otherwise it is derived from `startedBy`:
 * - user   → `user` (on behalf of the owner: the starter is also the acting user)
 * - agent  → `agent` (no owner authority unless the caller says so)
 * - system → `event` (no owner authority)
 * `onBehalfOfOwner` of an explicit record is kept only when it is consistent with its kind
 * (webhooks and events never act with the owner's authority).
 */
export function runProvenance(input: Pick<StartWorkflowRunInput, 'startedBy' | 'provenance'>, actingUserId: Id | null): RunProvenance {
  if (input.provenance) {
    const parsed = runProvenanceSchema.safeParse(input.provenance);
    if (parsed.success) {
      const p = parsed.data;
      const derived = makeProvenance(p.kind, {
        ...(p.actorId ? { actorId: p.actorId } : {}),
        ...(p.sourceId ? { sourceId: p.sourceId } : {}),
        ownerId: actingUserId,
        parentOnBehalfOfOwner: p.onBehalfOfOwner,
      });
      // a trusted caller may lower the authority (e.g. a third person's manual run), never raise it
      return { ...derived, onBehalfOfOwner: derived.onBehalfOfOwner && p.onBehalfOfOwner };
    }
  }
  const by: Actor = input.startedBy;
  if (by.kind === 'user') return makeProvenance('user', { actorId: by.id, ownerId: actingUserId });
  if (by.kind === 'agent') return makeProvenance('agent', { actorId: by.id });
  return makeProvenance('event', { sourceId: 'system' });
}

// ---------------------------------------------------------------------------------------------
// rule levels, authors, members
// ---------------------------------------------------------------------------------------------

export async function loadRuleLevels(db: Queryable, run: Pick<RunRow, 'orgId' | 'projectId'>, nodeConfig: Record<string, unknown>): Promise<GateRuleLevels> {
  const [org, project] = await Promise.all([store.getGateRules(db, run.orgId, null), run.projectId ? store.getGateRules(db, run.orgId, run.projectId) : Promise.resolve(null)]);
  const orgRules = org ? cleanRuleSet(org) : null;
  const projectRules = project ? cleanRuleSet(project) : null;
  return {
    org: orgRules && Object.keys(orgRules).length ? orgRules : null,
    project: projectRules && Object.keys(projectRules).length ? projectRules : null,
    workflow: workflowRulesFromConfig(nodeConfig),
  };
}

export interface MemberMaps {
  roles: Map<Id, OrgRole>;
  names: Map<Id, string>;
}

export async function memberMaps(ctx: ModuleContext, orgId: Id): Promise<MemberMaps> {
  const members = await ctx.identity.listMembers(orgId);
  return { roles: new Map(members.map((m) => [m.userId, m.role])), names: new Map(members.map((m) => [m.userId, m.user.name])) };
}

async function agentOwner(ctx: ModuleContext, agentId: Id): Promise<{ ownerId: Id | null; name: string } | null> {
  const agent = await ctx.services
    .optional('agents')
    ?.getAgent(agentId)
    .catch(() => null);
  if (!agent) return null;
  return { ownerId: agent.ownerId ?? agent.authorId ?? null, name: agent.name };
}

/**
 * People whose work the gate reviews: the run initiator and the task assignee (for an agent:
 * its owner). Independent review excludes their approvals.
 */
export async function gateAuthors(ctx: ModuleContext, run: RunRow): Promise<GateAuthor[]> {
  const out: GateAuthor[] = [];
  const add = (a: GateAuthor) => {
    if (!out.some((x) => x.userId === a.userId && x.reason === a.reason)) out.push(a);
  };
  if (run.startedByKind === 'user' && run.startedById) add({ userId: run.startedById, reason: 'starter' });
  else if (run.startedByKind === 'agent' && run.startedById) {
    const owner = await agentOwner(ctx, run.startedById);
    if (owner?.ownerId) add({ userId: owner.ownerId, reason: 'starter', viaAgentName: owner.name });
  } else if (run.actingUserId) add({ userId: run.actingUserId, reason: 'starter' });

  let assignee: Actor | null = null;
  if (run.taskId) {
    const task = await ctx.services
      .optional('tasks')
      ?.getTask(run.taskId)
      .catch(() => null);
    assignee = task?.assignee ?? null;
  }
  if (!assignee) {
    const a = (run.context['task'] as JsonObject | undefined)?.['assignee'] as Actor | null | undefined;
    if (a && (a.kind === 'user' || a.kind === 'agent') && typeof a.id === 'string') assignee = a;
  }
  if (assignee?.kind === 'user') add({ userId: assignee.id, reason: 'assignee' });
  else if (assignee?.kind === 'agent') {
    const owner = await agentOwner(ctx, assignee.id);
    if (owner?.ownerId) add({ userId: owner.ownerId, reason: 'assignee', viaAgentName: owner.name });
  }
  return out;
}

// ---------------------------------------------------------------------------------------------
// CI target & status (GitHub through the automations module)
// ---------------------------------------------------------------------------------------------

function path(obj: unknown, keys: string[]): unknown {
  let cur = obj;
  for (const k of keys) {
    if (!cur || typeof cur !== 'object' || Array.isArray(cur)) return undefined;
    cur = (cur as Record<string, unknown>)[k];
  }
  return cur;
}

const str = (v: unknown): string | null => (typeof v === 'string' && v.trim() ? v.trim() : null);
const int = (v: unknown): number | null => {
  const n = typeof v === 'number' ? v : typeof v === 'string' && /^\d+$/.test(v.trim()) ? Number(v) : NaN;
  return Number.isInteger(n) && n > 0 ? n : null;
};

/** Run-context key of the CI target the engine derived from trusted sources at start. */
export const TRUSTED_CI_KEY = 'ciTarget';

/**
 * Commit / PR whose checks the gate requires. Trusted sources only:
 * 1. node config `ciRepo` / `ciRef` / `ciPullNumber` (written by the workflow author, templates
 *    already rendered);
 * 2. the target the engine stored at start under {@link TRUSTED_CI_KEY} (a verified webhook payload
 *    or the task's linked pull request).
 * Free-form start context (`repo`, `sha`, `pr.*` posted by whoever started the run) is ignored —
 * the work's author must not point the required checks at some other green commit.
 *
 * With `triggerOnly` it reads a GitHub payload under `context.trigger` (`pr`, `pull_request`,
 * `repo`, `sha`, …) — the engine uses it for webhook-triggered starts.
 */
export function resolveCiTarget(input: Record<string, unknown>, context: JsonObject, opts: { triggerOnly?: boolean } = {}): CiTarget | null {
  if (opts.triggerOnly) {
    const root = context['trigger'];
    const pick = (...paths: string[][]): unknown => {
      for (const p of paths) {
        const v = path(root, p);
        if (v !== undefined && v !== null && v !== '') return v;
      }
      return undefined;
    };
    const repo = str(pick(['repo'], ['repository', 'full_name'], ['pr', 'repo']));
    const ref = str(pick(['pr', 'headSha'], ['pull_request', 'head', 'sha'], ['headSha'], ['sha'], ['after'], ['commit']));
    const pullNumber = int(pick(['pr', 'number'], ['pull_request', 'number'], ['number'], ['pullNumber']));
    // PLQ-457: `repoId` is set by the automations module from core data (a plugin's own is dropped)
    const repoId = str(pick(['repoId']));
    return ref || pullNumber ? { repo, ref, pullNumber, ...(repoId ? { repoId } : {}) } : null;
  }
  const stored = context[TRUSTED_CI_KEY];
  const trusted = stored && typeof stored === 'object' && !Array.isArray(stored) ? (stored as Record<string, unknown>) : null;
  const cfgRepo = str(input['ciRepo']);
  const cfgRef = str(input['ciRef']);
  const cfgPull = int(input['ciPullNumber']);
  const trustedRepoId = str(trusted?.['repoId']);
  if (cfgRef || cfgPull) return { repo: cfgRepo ?? str(trusted?.['repo']), ref: cfgRef, pullNumber: cfgPull, ...(!cfgRepo && trustedRepoId ? { repoId: trustedRepoId } : {}) };
  if (!trusted) return null;
  const ref = str(trusted['ref']);
  const pullNumber = int(trusted['pullNumber']);
  if (!ref && !pullNumber) return null;
  return { repo: cfgRepo ?? str(trusted['repo']), ref, pullNumber, ...(!cfgRepo && trustedRepoId ? { repoId: trustedRepoId } : {}) };
}

/**
 * PLQ-457 (D36): a node's `ciRepo` may name a repository of the run's project by its slug
 * (`payments`) instead of owner/name. The slug becomes the repository's GitHub name and id; an
 * unknown slug stays as written (the card then shows that the repository is invalid).
 */
export async function resolveCiTargetRepo(ctx: ModuleContext, run: Pick<RunRow, 'projectId'>, target: CiTarget | null): Promise<CiTarget | null> {
  if (!target?.repo || target.repo.includes('/') || !run.projectId) return target;
  const slug = target.repo.toLowerCase();
  const repo = (await ctx.identity.listProjectRepos(run.projectId)).find((r) => r.slug === slug);
  return repo?.githubRepo ? { ...target, repo: repo.githubRepo, repoId: repo.id } : target;
}

/**
 * PLQ-457 (D36): the repository a gate checks, for `check@repo` rules. From the CI target (its
 * GitHub name or project repository), else the run's task repository. Repositories of the run's
 * project win over same-named ones elsewhere in the org. null = unknown (every rule applies).
 */
export async function gateCiRepo(ctx: ModuleContext, run: Pick<RunRow, 'orgId' | 'projectId' | 'taskId'>, target: CiTarget | null, ci: CiStatus | null): Promise<GateCiRepo | null> {
  const github = target?.repo ?? ci?.repo ?? null;
  let repoId = target?.repoId ?? null;
  if (!target && !repoId && run.taskId) {
    const task = await ctx.services
      .optional('tasks')
      ?.getTask(run.taskId)
      .catch(() => null);
    repoId = task?.repoId ?? null;
  }
  if (!github && !repoId) return null;
  const repos: ProjectRepo[] = await ctx.identity.listOrgRepos(run.orgId).catch(() => []);
  const byId = repoId ? repos.find((r) => r.id === repoId) : undefined;
  const gh = (github ?? byId?.githubRepo ?? '').toLowerCase();
  const same = repos.filter((r) => r.id === byId?.id || (gh && (r.githubRepo ?? '').toLowerCase() === gh));
  const inProject = run.projectId ? same.filter((r) => r.projectId === run.projectId) : [];
  const matched = inProject.length ? inProject : same;
  const aliases = new Set<string>();
  if (gh) aliases.add(gh);
  for (const r of matched) {
    aliases.add(r.slug.toLowerCase());
    aliases.add(r.id.toLowerCase());
    if (r.githubRepo) aliases.add(r.githubRepo.toLowerCase());
  }
  if (!aliases.size) return null;
  return { name: matched[0]?.name ?? github ?? '', aliases: [...aliases] };
}

const PR_URL_RE = /^https?:\/\/(?:www\.)?github\.com\/([\w.-]+\/[\w.-]+)\/pull\/(\d+)(?:[/?#].*)?$/i;

/** GitHub pull request a task is linked to (its source URL), if any. */
export function pullRequestOfTask(task: Pick<Task, 'source'>): { repo: string; number: number; url: string } | null {
  const url = task.source?.url;
  const m = url ? PR_URL_RE.exec(url.trim()) : null;
  if (!m) return null;
  const number = Number(m[2]);
  return Number.isInteger(number) && number > 0 ? { repo: m[1]!, number, url: url!.trim() } : null;
}

export function ciTargetOfTask(task: Pick<Task, 'source'>): CiTarget | null {
  const pr = pullRequestOfTask(task);
  return pr ? { repo: pr.repo, ref: null, pullNumber: pr.number } : null;
}

export interface CiCheckResultRaw {
  configured: boolean;
  repo: string | null;
  ref: string | null;
  checks: { name: string; state: 'success' | 'failure' | 'pending'; url?: string | null }[];
  error?: string;
}

const CI_CACHE_MS = 30_000;

/** CI status with a short cache (cards are re-evaluated often). */
export class CiStatusCache {
  readonly #ctx: ModuleContext;
  readonly #cache = new Map<string, { at: number; value: CiStatus }>();

  constructor(ctx: ModuleContext) {
    this.#ctx = ctx;
  }

  async get(orgId: Id, projectId: Id | null, target: CiTarget | null, opts: { fresh?: boolean } = {}): Promise<CiStatus> {
    if (!target) return { configured: true, repo: null, ref: null, checks: [] };
    const key = `${orgId}:${target.repo ?? ''}:${target.repoId ?? ''}:${target.ref ?? ''}:${target.pullNumber ?? ''}`;
    const hit = this.#cache.get(key);
    if (hit && !opts.fresh && Date.now() - hit.at < CI_CACHE_MS) return hit.value;
    const automations = this.#ctx.services.optional('automations');
    let value: CiStatus;
    if (!automations?.ciChecks) value = { configured: false, repo: target.repo, ref: target.ref, checks: [] };
    else {
      try {
        value = await automations.ciChecks(orgId, {
          ...(target.repo ? { repo: target.repo } : {}),
          ...(target.ref ? { ref: target.ref } : {}),
          ...(target.pullNumber ? { pullNumber: target.pullNumber } : {}),
          ...(target.repoId ? { repoId: target.repoId } : {}),
          ...(projectId ? { projectId } : {}),
        });
      } catch (err) {
        value = { configured: true, repo: target.repo, ref: target.ref, checks: [], error: err instanceof Error ? err.message : String(err) };
      }
    }
    this.#cache.set(key, { at: Date.now(), value });
    if (this.#cache.size > 500) this.#cache.delete(this.#cache.keys().next().value!);
    return value;
  }
}

// ---------------------------------------------------------------------------------------------
// evaluation of a stored gate
// ---------------------------------------------------------------------------------------------

/** Rules of gates opened before v3: the node fields only. */
export function levelsOf(approval: Pick<WorkflowApproval, 'ruleLevels'>): GateRuleLevels {
  return approval.ruleLevels ?? { org: null, project: null, workflow: {} };
}

export function needsCi(approval: Pick<WorkflowApproval, 'ruleLevels' | 'requiredArtifacts' | 'ciTarget'>): boolean {
  const checks = mergeRuleLevels(levelsOf(approval)).checks;
  return checks.some((c) => c.source === 'workflow' || approval.ciTarget !== null);
}

export interface GateEnv {
  members: MemberMaps;
  authors: GateAuthor[];
  artifacts: Set<string>;
  ci: CiStatus | null;
  /** PLQ-457: the repository the gate checks (null = unknown) */
  repo: GateCiRepo | null;
  /** slugs and GitHub names of the org's repositories (null = no `check@repo` rule) */
  knownRepos: string[] | null;
}

export async function gateEnv(ctx: ModuleContext, db: Queryable, run: RunRow, approval: WorkflowApproval, ci: CiStatusCache, opts: { freshCi?: boolean } = {}): Promise<GateEnv> {
  const [members, authors, artifacts, status] = await Promise.all([
    memberMaps(ctx, run.orgId),
    gateAuthors(ctx, run),
    store.listArtifacts(db, run.id),
    needsCi(approval) ? ci.get(run.orgId, run.projectId, approval.ciTarget, { fresh: opts.freshCi ?? false }) : Promise.resolve(null),
  ]);
  const scoped = mergeRuleLevels(levelsOf(approval)).checks.some((c) => c.value.includes('@'));
  const repo = scoped ? await gateCiRepo(ctx, run, approval.ciTarget, status) : null;
  const knownRepos = scoped
    ? (await ctx.identity.listOrgRepos(run.orgId).catch(() => [] as ProjectRepo[])).flatMap((r) => [r.slug.toLowerCase(), ...(r.githubRepo ? [r.githubRepo.toLowerCase()] : [])])
    : null;
  return { members, authors, artifacts: new Set(artifacts.map((a) => a.name)), ci: status, repo, knownRepos };
}

export function evalInput(approval: WorkflowApproval, env: GateEnv, patch: Partial<Pick<GateEvalInput, 'decisions' | 'checklist' | 'agentOpinions'>> = {}): GateEvalInput {
  return {
    approverIds: approval.approverIds,
    mode: approval.mode,
    minApprovals: approval.minApprovals,
    requiredArtifacts: approval.requiredArtifacts,
    levels: levelsOf(approval),
    checklist: patch.checklist ?? approval.checklist,
    decisions: (patch.decisions ?? approval.decisions).map((d) => ({ userId: d.userId, decision: d.decision, comment: d.comment, at: d.at })),
    agentOpinions: patch.agentOpinions ?? approval.agentOpinions,
    authors: env.authors,
    roles: env.members.roles,
    names: env.members.names,
    artifacts: env.artifacts,
    ci: env.ci,
    hasCiTarget: approval.ciTarget !== null,
    ciRepo: env.repo ?? null,
    knownCiRepos: env.knownRepos ?? null,
  };
}

export function evaluateStored(approval: WorkflowApproval, env: GateEnv, patch: Parameters<typeof evalInput>[2] = {}): GateCard {
  return evaluateGate(evalInput(approval, env, patch));
}

/** Who may decide on the gate besides the node approvers (required people / role holders). */
export function extraDeciders(approverIds: Id[], levels: GateRuleLevels, roles: Map<Id, OrgRole>): Id[] {
  const all = gateDeciders({ approverIds, levels, roles });
  const rules = mergeRuleLevels(levels);
  const approvers = new Set(approverIds);
  // admins can always decide (override) but are not listed as deciders unless a rule names them
  return [...all].filter(
    (id) =>
      !approvers.has(id) &&
      (rules.users.some((u) => u.value === id) ||
        rules.roles.some((r) => {
          const role = roles.get(id);
          return role ? roleAtLeast(role, r.value) : false;
        })),
  );
}

export type { GateRuleSet };
