import {
  autonomyReason,
  decideToolPermission,
  isRepoScopedRuleKind,
  PERMISSION_RULE_KINDS,
  permissionRuleLabel,
  permissionStopsWith,
  proposePermissionRules,
  type AgentPermissionRule,
  type AgentRunContext,
  type Id,
  type PermissionEnv,
  type PermissionRuleOptions,
  type PermissionToolCall,
  type ProjectRepo,
} from '@hive/contracts';
import { z } from 'zod';
import type { ModuleContext } from '../../sdk.ts';
import { badRequest, forbidden, notFound } from '../../sdk.ts';
import { autonomySourceText, type Autonomy } from './autonomy.ts';
import { capabilitiesFor } from './policy.ts';
import { decideApprovalRow, insertApproval } from './repo.ts';
import type { StopRules } from './stop-rules.ts';
import type { AgentApproval, RuleChoice } from './types.ts';

/**
 * PLQ-428 „Zawsze pozwalaj na…” on the server: storing, listing and revoking permission rules, and
 * the auto-allow check every tool approval of a run goes through first (RunManager's approval
 * requester — SDK runs via the Claude plugin's permission callback, hive5-core sessions and device
 * runs all land there). Matching itself is the pure `decideToolPermission` from contracts.
 *
 * Authority (D5, AGENTS.md §5): a rule is created only by a signed-in person through the decide
 * route, only from a pending tool approval that person may decide, and only in a shape the server
 * recomputes from that approval. It applies to the runs of the approval's acting user; an admin
 * (who may decide anyone's approvals) can make it apply to everyone. Rules apply only to runs the
 * acting person started themselves (`autoApproveTools`): a webhook, an event or an untrusted
 * agent chain keeps asking. High-risk calls never match (built-in stops).
 *
 * PLQ-458 (D36): a file rule (`edit_path` / `write_path`) carries the repository of the run's
 * workspace (`agent_runs.repo_id`, null = no repository) and matches only runs in that same
 * repository; other kinds stay per project.
 */

export const listRulesQuerySchema = z.object({
  agentId: z.string().uuid().optional(),
  projectId: z.string().uuid().optional(),
  /** PLQ-458: file rules of one repository */
  repoId: z.string().uuid().optional(),
});

/** a rule ready to be stored (`prepare` → decide the approval → `create`) */
export interface RuleSpec {
  orgId: Id;
  agentId: Id | null;
  projectId: Id | null;
  /** PLQ-458: file rules only (the run's repository, null = none) */
  repoId: Id | null;
  appliesToUserId: Id | null;
  kind: AgentPermissionRule['kind'];
  pattern: string;
  createdBy: Id;
  sourceApprovalId: Id;
}

interface Viewer {
  userId: Id;
  isAdmin: boolean;
}

interface RuleRow {
  id: Id;
  orgId: Id;
  agentId: Id | null;
  projectId: Id | null;
  repoId: Id | null;
  appliesToUserId: Id | null;
  kind: AgentPermissionRule['kind'];
  pattern: string;
  createdBy: Id | null;
  createdAt: Date | string;
  sourceApprovalId: Id | null;
  useCount: number;
  lastUsedAt: Date | string | null;
  agentName?: string | null;
  projectName?: string | null;
  createdByName?: string | null;
  appliesToName?: string | null;
  repoName?: string | null;
  repoSlug?: string | null;
  agentOwnerId?: Id | null;
}

interface RunRow {
  id: Id;
  orgId: Id;
  agentId: Id;
  actingUserId: Id;
  cwd: string | null;
  /** PLQ-458: the repository the run works in (null = none) */
  repoId: Id | null;
  context: AgentRunContext | null;
  /** PLQ-433: a planning run is never allowed by a rule or a level */
  planPhase?: 'planning' | 'approved' | null;
}

const iso = (v: Date | string | null): string | null => (v === null ? null : v instanceof Date ? v.toISOString() : v);
const KINDS = new Set<string>(PERMISSION_RULE_KINDS);

function toRule(r: RuleRow): AgentPermissionRule {
  return {
    id: r.id,
    orgId: r.orgId,
    agentId: r.agentId,
    projectId: r.projectId,
    scope: r.agentId ? 'agent' : 'project',
    appliesToUserId: r.appliesToUserId,
    kind: r.kind,
    pattern: r.pattern,
    createdBy: r.createdBy,
    createdAt: iso(r.createdAt)!,
    sourceApprovalId: r.sourceApprovalId,
    repoId: r.repoId ?? null,
    useCount: r.useCount,
    lastUsedAt: iso(r.lastUsedAt),
    label: permissionRuleLabel(r),
    ...(r.agentName !== undefined ? { agentName: r.agentName } : {}),
    ...(r.projectName !== undefined ? { projectName: r.projectName } : {}),
    ...(r.createdByName !== undefined ? { createdByName: r.createdByName } : {}),
    ...(r.appliesToName !== undefined ? { appliesToName: r.appliesToName } : {}),
    ...(r.repoName !== undefined ? { repoName: r.repoName } : {}),
    ...(r.repoSlug !== undefined ? { repoSlug: r.repoSlug } : {}),
  };
}

function projectOf(run: RunRow): Id | null {
  const p = run.context?.projectId;
  return typeof p === 'string' && p ? p : null;
}

/** PLQ-458: the run's repository is always passed, so a file rule of another repository never matches */
function envOf(run: RunRow | null, repo: Pick<ProjectRepo, 'name'> | null = null): PermissionEnv {
  return { cwd: run?.cwd ?? null, repoId: run?.repoId ?? null, ...(repo ? { repoName: repo.name } : {}) };
}

function callOf(a: Pick<AgentApproval, 'kind' | 'tool' | 'input' | 'title' | 'detail'>): PermissionToolCall {
  return { kind: a.kind, tool: a.tool, input: a.input, title: a.title, detail: a.detail };
}

export type PermissionRules = ReturnType<typeof createPermissionRules>;

/** a tool call allowed without asking: by a rule (PLQ-428) or by the run's autonomy level (PLQ-430) */
export type AutoAllowed =
  { approval: AgentApproval; via: 'rule'; rule: AgentPermissionRule } | { approval: AgentApproval; via: 'autonomy'; level: 'auto' | 'full'; reason: string; source: string | null };

export function createPermissionRules(ctx: ModuleContext, stopRules: StopRules | null = null, autonomy: Autonomy | null = null) {
  const { db } = ctx;

  /** PLQ-434: the built-in stops plus the organisation's / project's own stop rules */
  async function stopsFor(orgId: Id, run: RunRow | null) {
    return permissionStopsWith(stopRules ? await stopRules.customFor(orgId, run ? projectOf(run) : null) : []);
  }

  async function loadRun(runId: Id): Promise<RunRow | null> {
    const [row] = await db<RunRow[]>`SELECT id, org_id, agent_id, acting_user_id, cwd, repo_id, context, plan_phase FROM agent_runs WHERE id = ${runId}`;
    return row ?? null;
  }

  /**
   * active rules that may apply to a call of this agent, in this project, for this person; file
   * rules only of the run's repository (PLQ-458)
   */
  async function activeRules(input: { orgId: Id; agentId: Id; projectId: Id | null; repoId: Id | null; userId: Id }): Promise<RuleRow[]> {
    return db<RuleRow[]>`
      SELECT * FROM agent_permission_rules
      WHERE org_id = ${input.orgId} AND revoked_at IS NULL
        AND project_id IS NOT DISTINCT FROM ${input.projectId}
        AND (agent_id = ${input.agentId} OR agent_id IS NULL)
        AND (applies_to_user_id IS NULL OR applies_to_user_id = ${input.userId})
        AND (kind NOT IN ('edit_path', 'write_path') OR repo_id IS NOT DISTINCT FROM ${input.repoId})
      ORDER BY agent_id NULLS LAST, created_at`;
  }

  /** PLQ-458: the repository a run works in, when it is one of the run's project */
  async function runRepo(run: RunRow | null): Promise<ProjectRepo | null> {
    if (!run?.repoId) return null;
    const repo = await ctx.identity.getProjectRepo(run.repoId).catch(() => null);
    return repo && repo.orgId === run.orgId && repo.projectId === projectOf(run) ? repo : null;
  }

  async function getRule(id: Id): Promise<RuleRow | null> {
    const [row] = await db<RuleRow[]>`
      SELECT r.*, a.name AS agent_name, COALESCE(a.owner_id, a.author_id) AS agent_owner_id
      FROM agent_permission_rules r LEFT JOIN agents a ON a.id = r.agent_id WHERE r.id = ${id}`;
    return row ?? null;
  }

  function canDecide(approval: Pick<AgentApproval, 'actingUserId'>, viewer: Viewer): boolean {
    return approval.actingUserId === viewer.userId || viewer.isAdmin;
  }

  return {
    /**
     * The auto-allow check of a tool approval about to be asked. Returns the approval row recorded
     * as decided by the rule (the audit trail), or null when a person has to decide.
     */
    async autoAllow(input: {
      runId: Id;
      agentId: Id;
      orgId: Id;
      actingUserId: Id;
      title: string;
      detail: string;
      tool: string;
      toolInput: unknown;
      externalId?: string | null;
    }): Promise<AutoAllowed | null> {
      const run = await loadRun(input.runId);
      if (!run) return null;
      // rules carry the person's own authority: only runs they started themselves (no webhook,
      // event, untrusted agent chain or someone else's automation on their account)
      const trusted = capabilitiesFor(run.context?.provenance, run.actingUserId).autoApproveTools;
      const rules = trusted ? await activeRules({ orgId: input.orgId, agentId: input.agentId, projectId: projectOf(run), repoId: run.repoId ?? null, userId: input.actingUserId }) : [];
      // PLQ-430: the run's autonomy level (untrusted runs: Ask unless an admin set their automation's level)
      const level = autonomy ? await autonomy.forRun(run) : null;
      const autonomyLevel = level?.effective.level ?? 'ask';
      if (!rules.length && autonomyLevel === 'ask') return null;
      // PLQ-434: the built-in stops and the org's / project's stop rules always win over rules and levels
      const decision = decideToolPermission({ kind: 'tool', tool: input.tool, input: input.toolInput, title: input.title, detail: input.detail }, rules, envOf(run), {
        stops: await stopsFor(input.orgId, run),
        autonomy: autonomyLevel,
        // PLQ-433: a plan-first run that is still planning: stops ask, nothing else is allowed
        planning: run.planPhase === 'planning',
      });
      if (decision.action !== 'allow') return null;
      const asked = await insertApproval(db, {
        runId: input.runId,
        agentId: input.agentId,
        orgId: input.orgId,
        actingUserId: input.actingUserId,
        kind: 'tool',
        title: input.title,
        detail: input.detail,
        tool: input.tool,
        input: input.toolInput ?? null,
        ...(input.externalId ? { externalId: input.externalId } : {}),
      });
      await decideApprovalRow(db, asked.id, { status: 'approved', decidedBy: null, comment: null });
      if (decision.via === 'autonomy') {
        const source = level ? autonomySourceText(level.effective) : null;
        const [approval] = await db<AgentApproval[]>`
          UPDATE agent_approvals SET autonomy_level = ${decision.level}, autonomy_source = ${source} WHERE id = ${asked.id} RETURNING *`;
        return { approval: approval!, via: 'autonomy', level: decision.level, reason: autonomyReason(decision.level), source };
      }
      const rule = decision.rule;
      const [approval] = await db<AgentApproval[]>`UPDATE agent_approvals SET rule_id = ${rule.id} WHERE id = ${asked.id} RETURNING *`;
      await db`UPDATE agent_permission_rules SET use_count = use_count + 1, last_used_at = now() WHERE id = ${rule.id}`;
      return { approval: approval!, via: 'rule', rule: toRule(rule) };
    },

    /** What „Zawsze pozwalaj na…” may offer for this approval (the card asks when opened). */
    async options(approval: AgentApproval, viewer: Viewer): Promise<PermissionRuleOptions> {
      if (!canDecide(approval, viewer)) throw forbidden('Decyzję podejmuje osoba, w imieniu której działa agent, albo administrator');
      if (approval.status !== 'pending') return { eligible: false, reason: 'Ta prośba została już rozstrzygnięta.' };
      const run = await loadRun(approval.runId);
      const repo = await runRepo(run);
      const proposed = proposePermissionRules(callOf(approval), envOf(run, repo), await stopsFor(approval.orgId, run));
      if (!proposed.ok) return { eligible: false, reason: proposed.reason };
      return {
        eligible: true,
        proposals: proposed.proposals,
        scopes: run && projectOf(run) ? ['agent', 'project'] : ['agent'],
        canApplyToEveryone: viewer.isAdmin,
        repo: repo ? { id: repo.id, name: repo.name, slug: repo.slug } : null,
      };
    },

    /**
     * Validate a person's choice before the approval is decided (so a refused rule leaves the
     * approval pending), then `create` after it was approved.
     */
    async prepare(approval: AgentApproval, viewer: Viewer, choice: RuleChoice): Promise<RuleSpec> {
      if (!canDecide(approval, viewer)) throw forbidden('Decyzję podejmuje osoba, w imieniu której działa agent, albo administrator');
      if (approval.kind !== 'tool') throw badRequest('Reguły dotyczą tylko zgód na narzędzia');
      const run = await loadRun(approval.runId);
      const proposed = proposePermissionRules(callOf(approval), envOf(run), await stopsFor(approval.orgId, run));
      if (!proposed.ok) throw badRequest(proposed.reason);
      const chosen = proposed.proposals.find((p) => p.key === choice.key);
      if (!chosen) throw badRequest('Tej reguły nie da się utworzyć z tej prośby');
      const projectId = run ? projectOf(run) : null;
      if (choice.scope === 'project' && !projectId) throw badRequest('Przebieg nie należy do projektu — reguła może dotyczyć tylko tego agenta');
      if (choice.forEveryone && !viewer.isAdmin) throw forbidden('Regułę dla wszystkich osób tworzy tylko administrator');
      // PLQ-458 (D36): a file rule belongs to the run's repository; a run outside a project has none
      const repo = projectId && isRepoScopedRuleKind(chosen.kind) ? await runRepo(run) : null;
      if (projectId && isRepoScopedRuleKind(chosen.kind) && run?.repoId && !repo) throw badRequest('Repozytorium tego przebiegu już nie istnieje. Ta zgoda może być tylko jednorazowa.');
      return {
        orgId: approval.orgId,
        agentId: choice.scope === 'agent' ? approval.agentId : null,
        projectId,
        repoId: repo?.id ?? null,
        appliesToUserId: choice.forEveryone ? null : approval.actingUserId,
        kind: chosen.kind,
        pattern: chosen.pattern,
        createdBy: viewer.userId,
        sourceApprovalId: approval.id,
      };
    },

    async create(spec: RuleSpec): Promise<AgentPermissionRule> {
      if (!KINDS.has(spec.kind)) throw badRequest('Nieznany rodzaj reguły');
      const [inserted] = await db<RuleRow[]>`
        INSERT INTO agent_permission_rules (org_id, project_id, repo_id, agent_id, applies_to_user_id, kind, pattern, created_by, source_approval_id)
        VALUES (${spec.orgId}, ${spec.projectId}, ${spec.repoId}, ${spec.agentId}, ${spec.appliesToUserId}, ${spec.kind}, ${spec.pattern}, ${spec.createdBy}, ${spec.sourceApprovalId})
        ON CONFLICT DO NOTHING RETURNING *`;
      const row =
        inserted ??
        (
          await db<RuleRow[]>`
            SELECT * FROM agent_permission_rules
            WHERE org_id = ${spec.orgId} AND revoked_at IS NULL AND kind = ${spec.kind} AND pattern = ${spec.pattern}
              AND project_id IS NOT DISTINCT FROM ${spec.projectId} AND agent_id IS NOT DISTINCT FROM ${spec.agentId}
              AND repo_id IS NOT DISTINCT FROM ${spec.repoId}
              AND applies_to_user_id IS NOT DISTINCT FROM ${spec.appliesToUserId}`
        )[0];
      if (!row) throw badRequest('Nie udało się zapisać reguły');
      if (inserted) {
        await ctx.audit({
          orgId: spec.orgId,
          actor: { kind: 'user', id: spec.createdBy },
          action: 'agent.permission_rule.created',
          target: row.id,
          data: {
            kind: row.kind,
            pattern: row.pattern,
            agentId: row.agentId,
            projectId: row.projectId,
            repoId: row.repoId,
            appliesToUserId: row.appliesToUserId,
            approvalId: spec.sourceApprovalId,
          },
        });
      }
      const repo = row.repoId ? await ctx.identity.getProjectRepo(row.repoId).catch(() => null) : null;
      return toRule({ ...row, ...(repo ? { repoName: repo.name, repoSlug: repo.slug } : {}) });
    },

    /**
     * Rules the viewer may see: admins every rule of the org; others the rules that apply to their
     * runs or that they created. Optional filters: an agent (its own rules and the project-wide
     * rules, which cover every agent), a project and a repository (its file rules, PLQ-458).
     */
    async list(orgId: Id, viewer: Viewer, filter: z.infer<typeof listRulesQuerySchema> = {}): Promise<AgentPermissionRule[]> {
      const rows = await db<RuleRow[]>`
        SELECT r.*, a.name AS agent_name, p.name AS project_name, pr.name AS repo_name, pr.slug AS repo_slug,
               COALESCE(NULLIF(cu.name, ''), cu.email) AS created_by_name, COALESCE(NULLIF(au.name, ''), au.email) AS applies_to_name
        FROM agent_permission_rules r
        LEFT JOIN agents a ON a.id = r.agent_id
        LEFT JOIN projects p ON p.id = r.project_id
        LEFT JOIN project_repos pr ON pr.id = r.repo_id
        LEFT JOIN users cu ON cu.id = r.created_by
        LEFT JOIN users au ON au.id = r.applies_to_user_id
        WHERE r.org_id = ${orgId} AND r.revoked_at IS NULL
          ${viewer.isAdmin ? db`` : db`AND (r.applies_to_user_id IS NULL OR r.applies_to_user_id = ${viewer.userId} OR r.created_by = ${viewer.userId})`}
          ${filter.agentId ? db`AND (r.agent_id = ${filter.agentId} OR r.agent_id IS NULL)` : db``}
          ${filter.projectId ? db`AND r.project_id = ${filter.projectId}` : db``}
          ${filter.repoId ? db`AND r.repo_id = ${filter.repoId}` : db``}
        ORDER BY p.name NULLS FIRST, pr.position NULLS FIRST, r.agent_id NULLS FIRST, r.created_at DESC
        LIMIT 500`;
      return rows.map(toRule);
    },

    /** Revoke (narrowing authority is always allowed to the people it concerns). */
    async revoke(ruleId: Id, orgId: Id, viewer: Viewer): Promise<AgentPermissionRule> {
      const rule = await getRule(ruleId);
      if (!rule || rule.orgId !== orgId) throw notFound('Nie znaleziono reguły');
      const concerned = viewer.isAdmin || rule.createdBy === viewer.userId || rule.appliesToUserId === viewer.userId || (rule.agentOwnerId !== null && rule.agentOwnerId === viewer.userId);
      if (!concerned) throw forbidden('Regułę usuwa jej autor, osoba, której dotyczy, właściciel agenta albo administrator');
      const [row] = await db<RuleRow[]>`
        UPDATE agent_permission_rules SET revoked_at = now(), revoked_by = ${viewer.userId}
        WHERE id = ${ruleId} AND revoked_at IS NULL RETURNING *`;
      if (!row) throw notFound('Ta reguła została już usunięta');
      await ctx.audit({
        orgId,
        actor: { kind: 'user', id: viewer.userId },
        action: 'agent.permission_rule.revoked',
        target: ruleId,
        data: { kind: row.kind, pattern: row.pattern, agentId: row.agentId, projectId: row.projectId, repoId: row.repoId },
      });
      return toRule(row);
    },
  };
}
