import { z } from 'zod';
import type { Id } from '@hive/contracts';
import type { FastifyRequest } from 'fastify';
import type { ModuleContext } from '../../../sdk.ts';
import { forbidden, notFound, sm } from '../../../sdk.ts';
import { isRunParticipant, restrictRunView } from '../participants.ts';
import type { WorkflowsModule } from '../service.ts';
import * as store from '../store.ts';

export const uuid = z.string().uuid();
export const idParams = z.object({ id: uuid });
export const runParams = z.object({ runId: uuid });
export const nodeParams = z.object({ runId: uuid, nodeId: z.string().min(1).max(80) });

export const isAdmin = (role: string) => role === 'admin' || role === 'owner';
export const isRunPrincipal = (run: { startedByKind: string; startedById: Id | null; actingUserId: Id | null }, userId: Id) =>
  (run.startedByKind === 'user' && run.startedById === userId) || run.actingUserId === userId;

export type WorkflowRoutes = ReturnType<typeof createWorkflowRoutes>;

export function createWorkflowRoutes(ctx: ModuleContext, mod: WorkflowsModule) {
  const { auth } = ctx;
  const member = { preHandler: auth.requireOrgRole('member') };

  async function loadDefinition(req: FastifyRequest, id: Id) {
    const org = auth.org(req);
    const def = await store.getDefinition(ctx.db, id);
    if (!def || def.orgId !== org.id || def.builtin) throw notFound(sm('workflowNotFound'));
    return def;
  }

  async function loadRun(req: FastifyRequest, runId: Id) {
    const user = auth.user(req);
    const run = await store.getRunRow(ctx.db, runId);
    if (!run) throw notFound(sm('runNotFound'));
    const role = await auth.getOrgRole(user.id, run.orgId);
    if (!role) throw notFound(sm('runNotFound'));
    return { run, role };
  }

  async function loadParticipantRun(req: FastifyRequest, runId: Id) {
    const { run } = await loadRun(req, runId);
    if (!(await isRunParticipant(ctx, run, auth.user(req).id))) throw forbidden(sm('runPrivateParticipantsOnly'));
    return run;
  }

  async function runDetail(req: FastifyRequest, runId: Id) {
    const viewerId = auth.user(req).id;
    const { run: row0, role } = await loadRun(req, runId);
    const view = await mod.engine.view(runId);
    if (!view) throw notFound(sm('runNotFound'));
    if (!(await isRunParticipant(ctx, row0, viewerId))) {
      const def = await store.getDefinition(ctx.db, view.workflowId);
      return {
        run: restrictRunView(view, { showError: isAdmin(role) }),
        graph: await mod.engine.graphFor(view.workflowId, view.workflowVersion),
        approvals: [],
        artifacts: [],
        gateAccess: {},
        workflow: def && !def.builtin ? { id: def.id, name: def.name, version: def.version, slug: def.slug } : null,
        restricted: true as const,
      };
    }
    const [graph, approvals, artifacts, versions, row] = await Promise.all([
      mod.engine.graphFor(view.workflowId, view.workflowVersion),
      store.listApprovals(ctx.db, runId),
      store.listArtifacts(ctx.db, runId),
      store.getDefinition(ctx.db, view.workflowId),
      store.getRunRow(ctx.db, runId),
    ]);
    const gateAccess: Record<Id, { canDecide: boolean; canApprove: boolean; reason: string | null }> = {};
    if (row) {
      for (const a of approvals) if (a.status === 'pending') gateAccess[a.id] = await mod.engine.gateAccess(a, row, viewerId);
    }
    return {
      run: view,
      graph,
      approvals,
      artifacts,
      gateAccess,
      workflow: versions && !versions.builtin ? { id: versions.id, name: versions.name, version: versions.version, slug: versions.slug } : null,
    };
  }

  return { ctx, mod, member, loadDefinition, loadRun, loadParticipantRun, runDetail };
}
