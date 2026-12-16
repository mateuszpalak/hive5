import { z } from 'zod';
import type { Id } from '@hive/contracts';
import { forbidden, notFound, projectArchived, routeParams, sm, parseRequest } from '../../../sdk.ts';
import { validateGraph } from '../graph.ts';
import * as store from '../store.ts';
import { idParams, isAdmin, uuid, type WorkflowRoutes } from './context.ts';

const createBody = z.object({
  name: z.string().trim().min(1).max(120),
  description: z.string().max(4000).optional(),
  projectId: uuid.nullable().optional(),
  graph: z.unknown().optional(),
  templateId: z.string().max(60).optional(),
});

export function registerDefinitionRoutes(rt: WorkflowRoutes): void {
  const { ctx, mod, member, loadDefinition } = rt;
  const { app, auth } = ctx;

  app.get('/', member, async (req) => {
    const org = auth.org(req);
    const q = parseRequest(z.object({ projectId: uuid.optional(), includeArchived: z.coerce.boolean().optional() }), req.query);
    const workflows = await store.listDefinitions(ctx.db, org.id, { projectId: q.projectId ?? null, includeArchived: q.includeArchived ?? false });
    const stats = await ctx.db<{ workflowId: Id; total: number; active: number; lastRunAt: string | null }[]>`
      SELECT workflow_id, count(*)::int AS total,
             count(*) FILTER (WHERE status IN ('pending','running','blocked'))::int AS active,
             max(started_at) AS last_run_at
      FROM workflow_runs WHERE org_id = ${org.id} GROUP BY workflow_id`;
    const byId = new Map(stats.map((s) => [s.workflowId, s]));
    return {
      workflows: workflows.map((w) => ({
        ...w,
        stats: { total: byId.get(w.id)?.total ?? 0, active: byId.get(w.id)?.active ?? 0, lastRunAt: byId.get(w.id)?.lastRunAt ?? null },
      })),
    };
  });

  app.post('/', member, async (req, reply) => {
    const org = auth.org(req);
    const user = auth.user(req);
    const body = parseRequest(createBody, req.body);
    if (body.projectId) {
      const project = await ctx.identity.getProject(body.projectId);
      if (!project || project.orgId !== org.id) throw notFound(sm('projectNotFound'));
      if (project.archivedAt) throw projectArchived();
    }
    const workflow = await mod.createDefinition({
      orgId: org.id,
      projectId: body.projectId ?? null,
      name: body.name,
      ...(body.description !== undefined ? { description: body.description } : {}),
      ...(body.graph !== undefined ? { graph: body.graph } : {}),
      ...(body.templateId ? { templateId: body.templateId } : {}),
      createdBy: user.id,
    });
    reply.code(201);
    return { workflow };
  });

  app.get('/:id', member, async (req) => {
    const { id } = routeParams(req, idParams);
    const workflow = await loadDefinition(req, id);
    const versions = await store.listVersions(ctx.db, id);
    return { workflow, versions, issues: validateGraph(workflow.graph) };
  });

  app.get('/:id/versions/:version', member, async (req) => {
    const { id, version } = routeParams(req, z.object({ id: uuid, version: z.coerce.number().int().min(1) }));
    await loadDefinition(req, id);
    const snap = await store.getVersion(ctx.db, id, version);
    if (!snap) throw notFound(sm('versionNotFound'));
    return { version: snap };
  });

  app.post('/:id/duplicate', member, async (req, reply) => {
    const { id } = routeParams(req, idParams);
    const user = auth.user(req);
    const def = await loadDefinition(req, id);
    const workflow = await mod.createDefinition({
      orgId: def.orgId,
      projectId: def.projectId,
      name: `${def.name} (copy)`,
      description: def.description,
      graph: def.graph,
      createdBy: user.id,
    });
    reply.code(201);
    return { workflow };
  });

  app.delete('/:id', member, async (req, reply) => {
    const { id } = routeParams(req, idParams);
    const user = auth.user(req);
    const org = auth.org(req);
    const def = await loadDefinition(req, id);
    if (def.createdBy !== user.id && !isAdmin(org.role)) throw forbidden(sm('onlyAuthorAdminDeleteWorkflow'));
    await mod.archiveDefinition(id, user.id);
    reply.code(204);
  });
}
