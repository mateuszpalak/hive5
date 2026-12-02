import { z } from 'zod';
import {
  DEFAULT_EGRESS_ORG_POLICY,
  EGRESS_DEFAULT_GROUPS,
  effectiveAgentEgress,
  effectiveEgress,
  type AgentEffectiveEgress,
  type AgentNetworkPermissions,
  type AgentNetworkSetting,
  egressOrgPolicySchema,
  egressProjectPolicySchema,
  roleAtLeast,
  type EffectiveEgress,
  type EgressOrgPolicy,
  type EgressProjectOverride,
  type EgressProjectPolicy,
  type EgressSettingsResponse,
  type Id,
  type IsoDate,
  type OrgRole,
} from '@hive/contracts';
import type { ModuleContext } from '../../sdk.ts';
import { notFound, sm } from '../../sdk.ts';

/**
 * PLQ-555 (D53): the egress allowlist of agent runs per org, with project overrides. The rule that
 * combines them is `effectiveEgress` in `@hive/contracts` (egress.ts); runs read it through
 * `effective(orgId, projectId)` right before they start.
 */
export interface Egress {
  settings(orgId: Id, role: OrgRole | null): Promise<EgressSettingsResponse>;
  setOrg(orgId: Id, userId: Id, policy: EgressOrgPolicy): Promise<EgressOrgPolicy>;
  setProject(orgId: Id, userId: Id, projectId: Id, policy: EgressProjectPolicy): Promise<EgressProjectOverride>;
  removeProject(orgId: Id, userId: Id, projectId: Id): Promise<void>;
  /** what a run of this org (and project) gets */
  effective(orgId: Id, projectId: Id | null): Promise<EffectiveEgress>;
  /** PLQ-562: what a run of this agent gets (the org / project list combined with the agent's "Network access") */
  effectiveForAgent(orgId: Id, projectId: Id | null, agent: { provider: string; network?: AgentNetworkSetting | null }): Promise<AgentEffectiveEgress>;
  /** PLQ-562: whether the org lets agents widen their network (both false when never saved) */
  permissions(orgId: Id): Promise<AgentNetworkPermissions>;
}

interface OrgRow {
  enforced: boolean;
  includeDefaults: boolean;
  allow: string[];
  agentExtraDomains: boolean;
  agentFullAccess: boolean;
  updatedAt: IsoDate | Date;
}

interface ProjectRow {
  projectId: Id;
  projectName: string;
  enforce: boolean;
  addEntries: string[];
  removeEntries: string[];
  updatedAt: IsoDate | Date;
}

/** timestamps come back as ISO strings (core/db.ts); a Date is accepted too */
const iso = (d: IsoDate | Date): IsoDate => (d instanceof Date ? d.toISOString() : d);

export function createEgress(ctx: ModuleContext): Egress {
  const { db } = ctx;

  async function orgRow(orgId: Id): Promise<OrgRow | null> {
    const [row] = await db<OrgRow[]>`SELECT enforced, include_defaults, allow, agent_extra_domains, agent_full_access, updated_at FROM agent_egress_settings WHERE org_id = ${orgId}`;
    return row ?? null;
  }
  const orgPolicy = (row: OrgRow | null): EgressOrgPolicy =>
    row
      ? { enforced: row.enforced, includeDefaults: row.includeDefaults, allow: row.allow, agentExtraDomains: row.agentExtraDomains, agentFullAccess: row.agentFullAccess }
      : { ...DEFAULT_EGRESS_ORG_POLICY };
  const override = (r: ProjectRow): EgressProjectOverride => ({
    projectId: r.projectId,
    projectName: r.projectName,
    policy: { enforce: r.enforce, add: r.addEntries, remove: r.removeEntries },
    updatedAt: iso(r.updatedAt),
  });
  const projectRows = (orgId: Id, projectId?: Id) => db<ProjectRow[]>`
    SELECT e.project_id, p.name AS project_name, e.enforce, e.add_entries, e.remove_entries, e.updated_at
      FROM agent_egress_projects e JOIN projects p ON p.id = e.project_id
     WHERE e.org_id = ${orgId} ${projectId ? db`AND e.project_id = ${projectId}` : db``}
     ORDER BY lower(p.name), e.project_id`;

  return {
    async settings(orgId, role) {
      const row = await orgRow(orgId);
      return {
        org: orgPolicy(row),
        updatedAt: row ? iso(row.updatedAt) : null,
        projects: (await projectRows(orgId)).map(override),
        defaults: EGRESS_DEFAULT_GROUPS,
        canManage: Boolean(role && roleAtLeast(role, 'admin')),
      };
    },

    async setOrg(orgId, userId, policy) {
      await db`
        INSERT INTO agent_egress_settings (org_id, enforced, include_defaults, allow, agent_extra_domains, agent_full_access, updated_by)
        VALUES (${orgId}, ${policy.enforced}, ${policy.includeDefaults}, ${policy.allow}, ${policy.agentExtraDomains}, ${policy.agentFullAccess}, ${userId})
        ON CONFLICT (org_id) DO UPDATE SET enforced = EXCLUDED.enforced, include_defaults = EXCLUDED.include_defaults,
          allow = EXCLUDED.allow, agent_extra_domains = EXCLUDED.agent_extra_domains, agent_full_access = EXCLUDED.agent_full_access,
          updated_by = EXCLUDED.updated_by, updated_at = now()`;
      await ctx.audit({ orgId, actor: { kind: 'user', id: userId }, action: 'agent.egress.org', target: orgId, data: { ...policy } });
      return policy;
    },

    async setProject(orgId, userId, projectId, policy) {
      const [project] = await db<{ id: Id }[]>`SELECT id FROM projects WHERE id = ${projectId} AND org_id = ${orgId}`;
      if (!project) throw notFound(sm('projectNotFound'));
      await db`
        INSERT INTO agent_egress_projects (org_id, project_id, enforce, add_entries, remove_entries, updated_by)
        VALUES (${orgId}, ${projectId}, ${policy.enforce}, ${policy.add}, ${policy.remove}, ${userId})
        ON CONFLICT (org_id, project_id) DO UPDATE SET enforce = EXCLUDED.enforce, add_entries = EXCLUDED.add_entries,
          remove_entries = EXCLUDED.remove_entries, updated_by = EXCLUDED.updated_by, updated_at = now()`;
      await ctx.audit({ orgId, actor: { kind: 'user', id: userId }, action: 'agent.egress.project', target: projectId, data: { ...policy } });
      const [row] = await projectRows(orgId, projectId);
      return override(row!);
    },

    async removeProject(orgId, userId, projectId) {
      const removed = await db`DELETE FROM agent_egress_projects WHERE org_id = ${orgId} AND project_id = ${projectId} RETURNING project_id`;
      if (!removed.length) throw notFound(sm('projectNotFound'));
      await ctx.audit({ orgId, actor: { kind: 'user', id: userId }, action: 'agent.egress.project.removed', target: projectId, data: {} });
    },

    async effective(orgId, projectId) {
      // no stored row: the default (PLQ-560: on), marked `restrictedBy: 'default'`
      const stored = await orgRow(orgId);
      const [row] = projectId ? await projectRows(orgId, projectId) : [];
      return effectiveEgress(stored ? orgPolicy(stored) : null, row ? override(row).policy : null);
    },

    async effectiveForAgent(orgId, projectId, agent) {
      const stored = await orgRow(orgId);
      const [row] = projectId ? await projectRows(orgId, projectId) : [];
      return effectiveAgentEgress(stored ? orgPolicy(stored) : null, row ? override(row).policy : null, agent);
    },

    async permissions(orgId) {
      const row = await orgRow(orgId);
      return { agentExtraDomains: row?.agentExtraDomains ?? false, agentFullAccess: row?.agentFullAccess ?? false };
    },
  };
}

const projectIdParam = z.object({ projectId: z.string().uuid('Invalid identifier') });

/**
 * PLQ-555 routes (mounted at /api/agents):
 * - `GET /egress`: the org policy, the project overrides and the default list (members read it:
 *   the UI says what agents cannot reach)
 * - `PUT /egress {enforced, includeDefaults, allow, agentExtraDomains?, agentFullAccess?}`: the org policy (admins;
 *   PLQ-562: the two agent permissions default to false when absent)
 * - `PUT /egress/projects/:projectId {enforce, add, remove}` · `DELETE …`: a project's override (admins)
 */
export function registerEgressRoutes(ctx: ModuleContext, egress: Egress): void {
  const { app, auth } = ctx;
  const member = { preHandler: auth.requireOrgRole('member') };
  const admin = { preHandler: auth.requireOrgRole('admin') };

  app.get('/egress', member, async (req): Promise<EgressSettingsResponse> => {
    const org = auth.org(req);
    return egress.settings(org.id, org.role);
  });

  app.put('/egress', admin, async (req): Promise<{ org: EgressOrgPolicy }> => {
    const org = auth.org(req);
    return { org: await egress.setOrg(org.id, auth.user(req).id, egressOrgPolicySchema.parse(req.body)) };
  });

  app.put('/egress/projects/:projectId', admin, async (req): Promise<{ project: EgressProjectOverride }> => {
    const { projectId } = projectIdParam.parse(req.params);
    const org = auth.org(req);
    return { project: await egress.setProject(org.id, auth.user(req).id, projectId, egressProjectPolicySchema.parse(req.body)) };
  });

  app.delete('/egress/projects/:projectId', admin, async (req): Promise<{ ok: true }> => {
    const { projectId } = projectIdParam.parse(req.params);
    const org = auth.org(req);
    await egress.removeProject(org.id, auth.user(req).id, projectId);
    return { ok: true };
  });
}
