import { z } from 'zod';
import { runWhereSchema, workflowLongFlowBodySchema } from '@hive/contracts';
import { badRequest, forbidden, notFound, projectArchived, routeParams, sm, parseRequest, requirePersonInApp } from '../../../sdk.ts';
import { approvalChanges, normalizeGraph, validateGraph } from '../graph.ts';
import { idParams, isAdmin, uuid, type WorkflowRoutes } from './context.ts';

const updateBody = z.object({
  name: z.string().trim().min(1).max(120).optional(),
  description: z.string().max(4000).optional(),
  projectId: uuid.nullable().optional(),
  graph: z.unknown().optional(),
  note: z.string().max(500).optional(),
});

const FIELD_LABELS: Record<string, string> = {
  approvers: 'approvers',
  mode: 'mode',
  minApprovals: 'number of approvals',
  criteria: 'criteria',
  requiredArtifacts: 'required artifacts',
  edges: 'decision paths',
  rules: 'gate rules (roles, people, CI checks, independent review)',
};

export function registerDefinitionSettingsRoutes(rt: WorkflowRoutes): void {
  const { ctx, mod, member, loadDefinition } = rt;
  const { app, auth } = ctx;

  app.put('/:id', member, async (req) => {
    const { id } = routeParams(req, idParams);
    const user = auth.user(req);
    const org = auth.org(req);
    const def = await loadDefinition(req, id);
    if (def.source === 'marketplace') throw forbidden(sm('marketplaceWorkflowReadOnlyDuplicateMake'));
    if (def.createdBy !== user.id && !isAdmin(org.role)) throw forbidden(sm('workflowEditedAuthorAdmin'));
    const body = parseRequest(updateBody, req.body);
    if (body.projectId) {
      const project = await ctx.identity.getProject(body.projectId);
      if (!project || project.orgId !== org.id) throw notFound(sm('projectNotFound'));
      if (project.archivedAt) throw projectArchived();
    }
    if (body.graph !== undefined && (user.client === 'api' || !isAdmin(org.role))) {
      const changes = approvalChanges(def.graph, normalizeGraph(body.graph));
      if (changes.length) {
        requirePersonInApp(user, sm('autonomyPersonInAppOnly'));
        const what = changes.map((c) => (c.change === 'removed' ? `"${c.label}" (removed)` : `"${c.label}" (${c.fields.map((f) => FIELD_LABELS[f] ?? f).join(', ')})`)).join('; ');
        throw forbidden(sm('changingApproversCriteriaApprovalGateNeeds', { what }));
      }
    }
    const workflow = await mod.updateDefinition(
      id,
      {
        ...(body.name !== undefined ? { name: body.name } : {}),
        ...(body.description !== undefined ? { description: body.description } : {}),
        ...(body.projectId !== undefined ? { projectId: body.projectId } : {}),
        ...(body.graph !== undefined ? { graph: body.graph } : {}),
        ...(body.note !== undefined ? { note: body.note } : {}),
      },
      user.id,
    );
    return { workflow, issues: validateGraph(workflow.graph) };
  });

  app.put('/:id/long-flow', member, async (req) => {
    const { id } = routeParams(req, idParams);
    const user = auth.user(req);
    const org = auth.org(req);
    const def = await loadDefinition(req, id);
    if (def.createdBy !== user.id && !isAdmin(org.role)) throw forbidden(sm('workflowLongFlowAuthorOrAdmin'));
    const { longFlow } = parseRequest(workflowLongFlowBodySchema, req.body);
    if (longFlow.mode === 'decide_and_report') requirePersonInApp(user, sm('decideAndReportApiToken'));
    const settings = longFlow.mode === 'decide_and_report' ? longFlow : null;
    const workflow = await mod.setLongFlow(id, settings, user.id);
    return { workflow };
  });

  app.put('/:id/run-where', member, async (req) => {
    const { id } = routeParams(req, idParams);
    const user = auth.user(req);
    const org = auth.org(req);
    const def = await loadDefinition(req, id);
    if (def.createdBy !== user.id && !isAdmin(org.role)) throw forbidden(sm('workflowRunWhereAuthorOrAdmin'));
    const { runWhere } = parseRequest(z.object({ runWhere: runWhereSchema }), req.body ?? {});
    const deviceId = runWhere?.startsWith('device:') ? runWhere.slice('device:'.length) : null;
    if (deviceId) {
      const runners = ctx.services.optional('runners');
      const own = def.createdBy && runners ? await runners.runRunnerDevices(def.createdBy, def.orgId) : [];
      if (!own.some((d) => d.id === deviceId)) throw badRequest(sm('runWhereDeviceNotAuthor'));
    }
    const workflow = await mod.setRunWhere(id, runWhere === 'my-device' ? null : runWhere, user.id);
    return { workflow };
  });
}
