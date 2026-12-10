import type { Id, KnowledgeDoc } from '@hive/contracts';
import { badRequest, forbidden, notFound, sm } from '../../../sdk.ts';
import { canWriteScope, type Viewer } from '../access.ts';
import { syncMarketplaceGuidelines } from '../guidelines.ts';
import { toDoc, type Row } from '../mapping.ts';
import { renderGuidelines } from '../text.ts';
import type { DocSummary } from '../types.ts';
import { DOC_COLS, SUMMARY_COLS, UUID_RE, type KnowledgeDeps } from './deps.ts';

export interface RulesOverview {
  projectId: Id;
  orgGuidelines: (DocSummary & { enabled: boolean })[];
  projectRules: DocSummary[];
  text: string;
  canManage: boolean;
}

export function createRules(deps: Pick<KnowledgeDeps, 'ctx' | 'db' | 'summarize' | 'emitDoc'>) {
  const { ctx, db, summarize, emitDoc } = deps;

  async function disabledGuidelines(projectId: Id): Promise<Id[]> {
    const [row] = await db<{ disabledGuidelineIds: Id[] }[]>`SELECT disabled_guideline_ids FROM knowledge_project_settings WHERE project_id = ${projectId}`;
    return row?.disabledGuidelineIds ?? [];
  }

  async function syncGuidelines(orgId: Id): Promise<void> {
    try {
      const changed = await syncMarketplaceGuidelines(ctx, orgId);
      for (const c of changed) await emitDoc(c.doc, c.change);
    } catch (err) {
      ctx.log.warn({ err, orgId }, 'syncing marketplace guidelines failed');
    }
  }

  async function guidelinesFor(projectId: Id | null, orgId: Id): Promise<{ docs: KnowledgeDoc[]; text: string }> {
    await syncGuidelines(orgId);
    const project = projectId ? await ctx.identity.getProject(projectId) : null;
    if (projectId && (!project || project.orgId !== orgId)) throw badRequest(sm('projectDoesNotExistOrganization'));
    const disabled = projectId ? await disabledGuidelines(projectId) : [];
    const orgRows = await db<Row[]>`
      SELECT ${db.unsafe(DOC_COLS)} FROM knowledge_docs d
      WHERE d.org_id = ${orgId} AND d.scope_kind = 'org' AND d.type = 'guideline'
        AND NOT (d.id = ANY(${disabled}::uuid[]))
      ORDER BY (d.source = 'marketplace') DESC, lower(d.title)`;
    const projectRows = projectId
      ? await db<Row[]>`
          SELECT ${db.unsafe(DOC_COLS)} FROM knowledge_docs d
          WHERE d.org_id = ${orgId} AND d.scope_kind = 'project' AND d.project_id = ${projectId} AND d.type = 'guideline'
          ORDER BY lower(d.title)`
      : [];
    const docs = [...orgRows, ...projectRows].map(toDoc);
    const text = renderGuidelines({
      org: orgRows.map((r) => ({ title: r.title, body: r.body })),
      project: projectRows.map((r) => ({ title: r.title, body: r.body })),
      projectName: project?.name ?? null,
    });
    return { docs, text };
  }

  async function rulesOverview(projectId: Id, viewer: Viewer): Promise<RulesOverview> {
    const project = await ctx.identity.getProject(projectId);
    if (!project || project.orgId !== viewer.orgId) throw notFound(sm('projectDoesNotExist'));
    await syncGuidelines(viewer.orgId);
    const disabled = new Set(await disabledGuidelines(projectId));
    const orgRows = await db<Row[]>`
      SELECT ${db.unsafe(SUMMARY_COLS)} FROM knowledge_docs d
      WHERE d.org_id = ${viewer.orgId} AND d.scope_kind = 'org' AND d.type = 'guideline'
      ORDER BY (d.source = 'marketplace') DESC, lower(d.title)`;
    const projectRows = await db<Row[]>`
      SELECT ${db.unsafe(SUMMARY_COLS)} FROM knowledge_docs d
      WHERE d.org_id = ${viewer.orgId} AND d.scope_kind = 'project' AND d.project_id = ${projectId} AND d.type = 'guideline'
      ORDER BY lower(d.title)`;
    const [orgSummaries, projectSummaries, merged] = await Promise.all([summarize(orgRows), summarize(projectRows), guidelinesFor(projectId, viewer.orgId)]);
    return {
      projectId,
      orgGuidelines: orgSummaries.map((s) => ({ ...s, enabled: !disabled.has(s.id) })),
      projectRules: projectSummaries,
      text: merged.text,
      canManage: canWriteScope({ orgId: viewer.orgId, scopeKind: 'project', userId: null, agentId: null }, 'guideline', viewer),
    };
  }

  async function setDisabledGuidelines(projectId: Id, ids: Id[], viewer: Viewer): Promise<Id[]> {
    const project = await ctx.identity.getProject(projectId);
    if (!project || project.orgId !== viewer.orgId) throw notFound(sm('projectDoesNotExist'));
    if (!canWriteScope({ orgId: viewer.orgId, scopeKind: 'project', userId: null, agentId: null }, 'guideline', viewer)) {
      throw forbidden(sm('onlyAdminChangeProjectGuidelines'));
    }
    const valid = ids.length
      ? (
          await db<{ id: Id }[]>`
            SELECT id FROM knowledge_docs WHERE org_id = ${viewer.orgId} AND scope_kind = 'org' AND type = 'guideline'
              AND id = ANY(${ids.filter((i) => UUID_RE.test(i))}::uuid[])`
        ).map((r) => r.id)
      : [];
    await db`
      INSERT INTO knowledge_project_settings (project_id, org_id, disabled_guideline_ids)
      VALUES (${projectId}, ${viewer.orgId}, ${valid}::uuid[])
      ON CONFLICT (project_id) DO UPDATE SET disabled_guideline_ids = EXCLUDED.disabled_guideline_ids, updated_at = now()`;
    await ctx.bus.emit('knowledge.rules.changed', { orgId: viewer.orgId, projectId }, { audience: { org: viewer.orgId } });
    return valid;
  }

  return { syncGuidelines, guidelinesFor, rulesOverview, setDisabledGuidelines };
}
