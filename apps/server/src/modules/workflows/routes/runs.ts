import { z } from 'zod';
import { longFlowSettingsSchema } from '@hive/contracts';
import { forbidden, routeParams, sm, parseRequest } from '../../../sdk.ts';
import { isRunParticipant, restrictRunView } from '../participants.ts';
import * as store from '../store.ts';
import { idParams, isAdmin, isRunPrincipal, runParams, uuid, type WorkflowRoutes } from './context.ts';

const startBody = z.object({
  projectId: uuid.nullable().optional(),
  taskId: uuid.nullable().optional(),
  context: z.record(z.string(), z.unknown()).default({}),
  idempotencyKey: z.string().trim().min(1).max(200).optional(),
  longFlow: longFlowSettingsSchema.optional(),
});

const listQuery = z.object({
  workflowId: uuid.optional(),
  taskId: uuid.optional(),
  projectId: z.union([uuid, z.literal('none')]).optional(),
  status: z.enum(['pending', 'running', 'blocked', 'succeeded', 'failed', 'cancelled', 'active']).optional(),
  limit: z.coerce.number().int().min(1).max(200).optional(),
  before: z.string().datetime({ offset: true }).optional(),
});

export function registerRunRoutes(rt: WorkflowRoutes): void {
  const { ctx, mod, member, loadDefinition, loadRun, runDetail } = rt;
  const { app, auth } = ctx;

  app.get('/runs', member, async (req) => {
    const org = auth.org(req);
    const viewerId = auth.user(req).id;
    const q = parseRequest(listQuery, req.query);
    const rows = await store.listRunRows(ctx.db, {
      orgId: org.id,
      ...(q.workflowId ? { workflowId: q.workflowId } : {}),
      ...(q.taskId ? { taskId: q.taskId } : {}),
      ...(q.projectId ? { projectId: q.projectId === 'none' ? null : q.projectId } : {}),
      ...(q.status === 'active' ? { statuses: ['pending', 'running', 'blocked'] } : q.status ? { status: q.status } : {}),
      ...(q.limit ? { limit: q.limit } : {}),
      ...(q.before ? { before: q.before } : {}),
      viewerId,
    });
    const open = await store.openStepsOfRuns(
      ctx.db,
      rows.filter((r) => r.status === 'blocked').map((r) => r.id),
    );
    return {
      runs: rows.map((r) => {
        const view = store.toRunView(r, ctx.log, [], r.workflowName, [], open.get(r.id) ?? []);
        return r.participant ? view : restrictRunView(view, { showError: isAdmin(org.role) });
      }),
    };
  });

  app.get('/runs/:runId', member, async (req) => {
    const { runId } = routeParams(req, runParams);
    return runDetail(req, runId);
  });

  app.post('/runs/:runId/cancel', member, async (req) => {
    const { runId } = routeParams(req, runParams);
    const user = auth.user(req);
    const { run, role } = await loadRun(req, runId);
    const isStarter = run.startedByKind === 'user' && run.startedById === user.id;
    if (!isStarter && role === 'member') throw forbidden(sm('onlyStarterOrAdminCancels'));
    const body = parseRequest(z.object({ reason: z.string().max(500).optional() }), req.body ?? {});
    await mod.engine.cancelRun({ runId, actingUserId: user.id, ...(body.reason ? { reason: body.reason } : {}) });
    return runDetail(req, runId);
  });

  app.post('/runs/:runId/retry', member, async (req) => {
    const { runId } = routeParams(req, runParams);
    const user = auth.user(req);
    const { run, role } = await loadRun(req, runId);
    if (!isRunPrincipal(run, user.id) && !isAdmin(role)) throw forbidden(sm('onlyStarterOrAdminRetries'));
    await mod.engine.retryRun({ runId, actingUserId: user.id });
    return runDetail(req, runId);
  });

  app.post('/runs/:runId/artifacts', member, async (req, reply) => {
    const { runId } = routeParams(req, runParams);
    const user = auth.user(req);
    const { run } = await loadRun(req, runId);
    if (!(await isRunParticipant(ctx, run, user.id))) throw forbidden(sm('runPrivateParticipantsOnly'));
    const body = parseRequest(z.object({ name: z.string().trim().min(1).max(80), title: z.string().trim().min(1).max(200).optional(), body: z.string().min(1).max(200_000) }), req.body);
    const artifact = await mod.engine.saveArtifact({
      runId,
      stepId: null,
      nodeId: null,
      name: body.name,
      title: body.title ?? body.name,
      body: body.body,
      author: { kind: 'user', id: user.id },
    });
    reply.code(201);
    return { artifact };
  });

  app.post('/:id/runs', member, async (req, reply) => {
    const { id } = routeParams(req, idParams);
    const user = auth.user(req);
    const def = await loadDefinition(req, id);
    const body = parseRequest(startBody, req.body ?? {});
    const run = await mod.engine.startRun({
      workflowId: def.id,
      orgId: def.orgId,
      projectId: body.projectId ?? null,
      taskId: body.taskId ?? null,
      context: body.context as never,
      startedBy: { kind: 'user', id: user.id },
      ...(body.idempotencyKey ? { idempotencyKey: `user:${user.id}:${body.idempotencyKey}` } : {}),
      longFlow: { via: user.client === 'api' ? 'api' : 'app', ...(body.longFlow ? { settings: body.longFlow } : {}) },
    });
    reply.code(201);
    return { run };
  });
}
