import {
  builtinStopRuleInfos,
  MAX_STOP_LABEL,
  matchStopRule,
  parseStopPattern,
  type AgentRunContext,
  type AgentStopRule,
  type CustomStopRuleSpec,
  type Id,
  type StopRuleRef,
  type StopRulesListing,
} from '@hive/contracts';
import { z } from 'zod';
import type { ModuleContext } from '../../sdk.ts';
import { badRequest, conflict, notFound } from '../../sdk.ts';
import { capabilitiesFor } from './policy.ts';

/**
 * PLQ-434 „Reguły zatrzymania” on the server: an organisation's own stop rules (admins add and
 * remove them; built-in rules from contracts can't be switched off) and the check every tool call
 * of a run goes through before anything may allow it. `RunManager.#approvalRequester` asks
 * `check` first: a stopped call goes to a person with the rule stored on the approval
 * (`stop_rule`), never to a „Zawsze pozwalaj” rule and never through „pełny dostęp”.
 */

export const stopRuleBodySchema = z.object({
  label: z.string().trim().min(1, 'Podaj nazwę reguły').max(MAX_STOP_LABEL),
  pattern: z.string().trim().min(1, 'Wpisz polecenie').max(300),
  description: z.string().trim().max(500).optional(),
  /** null / absent: the whole organisation */
  projectId: z.string().uuid().nullable().optional(),
});
export type StopRuleBody = z.infer<typeof stopRuleBodySchema>;

export const listStopRulesQuerySchema = z.object({ projectId: z.string().uuid().optional() });

interface StopRuleRow {
  id: Id;
  orgId: Id;
  projectId: Id | null;
  label: string;
  pattern: string;
  description: string | null;
  createdBy: Id | null;
  createdAt: Date | string;
  projectName?: string | null;
  createdByName?: string | null;
}

interface RunRow {
  orgId: Id;
  actingUserId: Id;
  cwd: string | null;
  context: AgentRunContext | null;
}

const CACHE_MS = 5_000;

function toRule(r: StopRuleRow): AgentStopRule {
  return {
    id: r.id,
    orgId: r.orgId,
    projectId: r.projectId,
    label: r.label,
    pattern: r.pattern,
    description: r.description,
    createdBy: r.createdBy,
    createdAt: r.createdAt instanceof Date ? r.createdAt.toISOString() : r.createdAt,
    ...(r.projectName !== undefined ? { projectName: r.projectName } : {}),
    ...(r.createdByName !== undefined ? { createdByName: r.createdByName } : {}),
  };
}

export type StopRules = ReturnType<typeof createStopRules>;

export function createStopRules(ctx: ModuleContext) {
  const { db } = ctx;
  /** active custom rules per organisation (every tool call of every run asks) */
  const cache = new Map<Id, { at: number; rows: StopRuleRow[] }>();

  async function active(orgId: Id): Promise<StopRuleRow[]> {
    const hit = cache.get(orgId);
    if (hit && Date.now() - hit.at < CACHE_MS) return hit.rows;
    const rows = await db<StopRuleRow[]>`SELECT * FROM agent_stop_rules WHERE org_id = ${orgId} AND revoked_at IS NULL ORDER BY created_at`;
    cache.set(orgId, { at: Date.now(), rows });
    return rows;
  }

  /** the custom rules that apply in a project (organisation-wide ones always do) */
  async function customFor(orgId: Id, projectId: Id | null): Promise<CustomStopRuleSpec[]> {
    return (await active(orgId)).filter((r) => r.projectId === null || r.projectId === projectId).map((r) => ({ id: r.id, label: r.label, pattern: r.pattern, description: r.description }));
  }

  return {
    customFor,

    /**
     * The stop rule a tool call of this run hits, and whether the run has „pełny dostęp” in
     * effect (the agent's mode is `full` and the person started the run themselves, D25).
     */
    async check(input: { runId: Id; agentPermissions: string; tool: string; toolInput: unknown; title: string; detail: string }): Promise<{ stopRule: StopRuleRef | null; fullAccess: boolean }> {
      const [run] = await db<RunRow[]>`SELECT org_id, acting_user_id, cwd, context FROM agent_runs WHERE id = ${input.runId}`;
      if (!run) return { stopRule: null, fullAccess: false };
      const projectId = typeof run.context?.projectId === 'string' && run.context.projectId ? run.context.projectId : null;
      const custom = await customFor(run.orgId, projectId);
      const stopRule = matchStopRule({ kind: 'tool', tool: input.tool, input: input.toolInput, title: input.title, detail: input.detail }, { cwd: run.cwd }, custom);
      const fullAccess = input.agentPermissions === 'full' && capabilitiesFor(run.context?.provenance, run.actingUserId).autoApproveTools;
      return { stopRule, fullAccess };
    },

    async list(orgId: Id, canManage: boolean, filter: z.infer<typeof listStopRulesQuerySchema> = {}): Promise<StopRulesListing> {
      const rows = await db<StopRuleRow[]>`
        SELECT r.*, p.name AS project_name, COALESCE(NULLIF(u.name, ''), u.email) AS created_by_name
        FROM agent_stop_rules r
        LEFT JOIN projects p ON p.id = r.project_id
        LEFT JOIN users u ON u.id = r.created_by
        WHERE r.org_id = ${orgId} AND r.revoked_at IS NULL
          ${filter.projectId ? db`AND (r.project_id IS NULL OR r.project_id = ${filter.projectId})` : db``}
        ORDER BY r.project_id NULLS FIRST, r.created_at DESC
        LIMIT 500`;
      return { builtin: builtinStopRuleInfos(), custom: rows.map(toRule), canManage };
    },

    async create(orgId: Id, userId: Id, body: StopRuleBody): Promise<AgentStopRule> {
      const parsed = parseStopPattern(body.pattern);
      if (!parsed.ok) throw badRequest(parsed.reason);
      const pattern = parsed.words.join(' ');
      const projectId = body.projectId ?? null;
      if (projectId) {
        const [project] = await db<{ orgId: Id }[]>`SELECT org_id FROM projects WHERE id = ${projectId}`;
        if (!project || project.orgId !== orgId) throw notFound('Nie znaleziono projektu');
      }
      const [row] = await db<StopRuleRow[]>`
        INSERT INTO agent_stop_rules (org_id, project_id, label, pattern, description, created_by)
        VALUES (${orgId}, ${projectId}, ${body.label}, ${pattern}, ${body.description || null}, ${userId})
        ON CONFLICT DO NOTHING RETURNING *`;
      if (!row) throw conflict('Taka reguła zatrzymania już istnieje');
      cache.delete(orgId);
      await ctx.audit({ orgId, actor: { kind: 'user', id: userId }, action: 'agent.stop_rule.created', target: row.id, data: { label: row.label, pattern: row.pattern, projectId } });
      return toRule(row);
    },

    async revoke(orgId: Id, userId: Id, id: Id): Promise<AgentStopRule> {
      const [row] = await db<StopRuleRow[]>`
        UPDATE agent_stop_rules SET revoked_at = now(), revoked_by = ${userId}
        WHERE id = ${id} AND org_id = ${orgId} AND revoked_at IS NULL RETURNING *`;
      if (!row) throw notFound('Nie znaleziono reguły zatrzymania');
      cache.delete(orgId);
      await ctx.audit({ orgId, actor: { kind: 'user', id: userId }, action: 'agent.stop_rule.revoked', target: id, data: { label: row.label, pattern: row.pattern, projectId: row.projectId } });
      return toRule(row);
    },
  };
}
