import { z } from 'zod';
import { resolveRunPayer, workflowDraftRequestSchema, type Id, type WorkflowDraftResponse } from '@hive/contracts';
import { HttpError, notFound, sm, parseRequest } from '../../../sdk.ts';
import { loadWorkflowCatalog } from '../catalog.ts';
import { generateDraft } from '../draft.ts';
import { normalizeGraph, validateGraph } from '../graph.ts';
import { TEMPLATES } from '../templates.ts';
import type { WorkflowRoutes } from './context.ts';

export function registerAuthoringRoutes(rt: WorkflowRoutes): void {
  const { ctx, member } = rt;
  const { app, auth } = ctx;

  app.get('/templates', member, async () => ({ templates: TEMPLATES }));

  app.post('/validate', member, async (req) => {
    const { graph } = parseRequest(z.object({ graph: z.unknown() }), req.body);
    return { issues: validateGraph(normalizeGraph(graph)) };
  });

  app.post('/draft', { preHandler: member.preHandler, config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (req): Promise<WorkflowDraftResponse> => {
    const org = auth.org(req);
    const user = auth.user(req);
    const body = parseRequest(workflowDraftRequestSchema, req.body);
    let project: { id: Id; name: string } | null = null;
    if (body.projectId) {
      const p = await ctx.identity.getProject(body.projectId);
      if (!p || p.orgId !== org.id) throw notFound(sm('projectNotFound'));
      project = { id: p.id, name: p.name };
    }
    const previous = body.previous ? normalizeGraph(body.previous.graph) : null;
    const judge = ctx.services.optional('agents')?.quickJudge;
    if (!judge) throw new HttpError(503, 'service_unavailable', sm('workflowDraftUnavailable'));
    const payer = resolveRunPayer({ actingUserId: user.id });
    const outcome = await generateDraft(judge, {
      orgId: org.id,
      requester: { id: user.id, name: user.name },
      payerUserId: payer.userId,
      description: body.description,
      project,
      previous,
      instruction: body.instruction ?? null,
      catalog: await loadWorkflowCatalog(ctx, org.id),
    });
    if (outcome.ok) return outcome.draft;
    const f = outcome.failure;
    if (f.kind === 'payer') {
      throw f.reason === 'limit' ? new HttpError(409, 'limit_exhausted', sm('workflowDraftLimit')) : new HttpError(409, 'payer_no_account', sm('workflowDraftNoAccount'));
    }
    if (f.kind === 'device') throw new HttpError(409, 'payer_no_device', sm(f.reason === 'device_outdated' ? 'workflowDraftDeviceOutdated' : 'workflowDraftNoDevice'), { reason: f.reason });
    if (f.kind === 'provider') {
      ctx.log.warn({ reason: f.reason, error: f.error }, 'workflow draft: provider call failed');
      throw new HttpError(f.reason === 'unavailable' ? 503 : 502, f.reason === 'unavailable' ? 'provider_unavailable' : 'provider_error', sm('workflowDraftProviderFailed'));
    }
    throw new HttpError(422, 'workflow_draft_failed', sm('workflowDraftFailed'), { attempts: f.attempts, errors: f.errors.slice(0, 20) });
  });

  app.get('/catalog', member, async (req) => {
    const org = auth.org(req);
    const { agents, members, actions, remoteAgents } = await loadWorkflowCatalog(ctx, org.id);
    return {
      agents: agents.map((a) => ({ id: a.id, slug: a.slug, name: a.name, avatar: a.avatar, role: a.role, status: a.status, provider: a.provider, model: a.model })),
      members,
      actions,
      remoteAgents,
    };
  });
}
