import { workStreamApproveBodySchema, workStreamCreateBodySchema, workStreamLimitsSchema, workStreamPlanBodySchema, workStreamReplanBodySchema, type WorkStreamOptions } from '@hive/contracts';
import type { FastifyRequest } from 'fastify';
import { z } from 'zod';
import { notFound, parseRequest, requirePersonInApp, routeParams, sm } from '../../../sdk.ts';
import * as actions from '../streams/actions.ts';
import type { WorkStreams } from '../streams/core.ts';
import { planScope } from '../streams/plan.ts';
import { listStreams } from '../streams/store.ts';
import { streamSummaries, streamView } from '../streams/view.ts';
import { idParams, uuid, type WorkflowRoutes } from './context.ts';

const MAX_LISTED = 100;
const taskParams = idParams.extend({ key: z.string().min(1).max(32) });

export function registerStreamRoutes(rt: WorkflowRoutes, streams: WorkStreams): void {
  const { ctx, member } = rt;
  const { app, auth } = ctx;

  const actorOf = (req: FastifyRequest): actions.StreamActor => {
    const org = auth.org(req);
    return { userId: auth.user(req).id, orgId: org.id, role: org.role };
  };
  const personOf = (req: FastifyRequest): actions.StreamActor => {
    requirePersonInApp(auth.user(req));
    return actorOf(req);
  };
  const view = async (actor: actions.StreamActor, id: string) => streamView(streams, await actions.loadStream(streams, actor, id), actor);

  app.get('/streams', member, async (req) => {
    const { orgId } = actorOf(req);
    const { projectId } = parseRequest(z.object({ projectId: uuid.optional() }), req.query);
    return { streams: await streamSummaries(streams, orgId, await listStreams(ctx.db, orgId, projectId ?? null, MAX_LISTED)) };
  });

  app.get('/streams/options', member, async (req): Promise<WorkStreamOptions> => {
    const { orgId, userId } = actorOf(req);
    const { projectId } = parseRequest(z.object({ projectId: uuid }), req.query);
    const project = await ctx.identity.getProject(projectId);
    if (!project || project.orgId !== orgId) throw notFound(sm('projectNotFound'));
    const { agents, repos } = await planScope(ctx, { orgId, projectId, createdBy: userId });
    return { agents: agents.map((a) => ({ id: a.id, name: a.name, role: a.role })), repos: repos.map((r) => ({ id: r.id, name: r.name })) };
  });

  app.post('/streams', member, async (req, reply) => {
    const actor = personOf(req);
    const stream = await actions.createStream(streams, actor, parseRequest(workStreamCreateBodySchema, req.body));
    reply.code(201);
    return streamView(streams, stream, actor);
  });

  app.get('/streams/:id', member, (req) => view(actorOf(req), routeParams(req, idParams).id));

  const onStream = (path: string, person: (req: FastifyRequest) => actions.StreamActor, act: (actor: actions.StreamActor, id: string, body: unknown) => Promise<void>) =>
    app.post(`/streams/:id/${path}`, member, async (req) => {
      const { id } = routeParams(req, idParams);
      const actor = person(req);
      await act(actor, id, req.body);
      return view(actor, id);
    });

  onStream('approve', personOf, (actor, id, body) => actions.approvePlan(streams, actor, id, parseRequest(workStreamApproveBodySchema, body)));
  onStream('plan', personOf, (actor, id, body) => actions.savePlan(streams, actor, id, parseRequest(workStreamPlanBodySchema, body)));
  onStream('replan', personOf, (actor, id, body) => actions.askForNewPlan(streams, actor, id, parseRequest(workStreamReplanBodySchema, body).instruction));
  onStream('keep-plan', personOf, (actor, id) => actions.keepApprovedPlan(streams, actor, id));
  onStream('limits', personOf, (actor, id, body) => actions.changeLimits(streams, actor, id, parseRequest(workStreamLimitsSchema, body)));
  onStream('resume', personOf, (actor, id) => actions.resumeStream(streams, actor, id));
  onStream('pause', actorOf, (actor, id) => actions.pauseStream(streams, actor, id));
  onStream('cancel', actorOf, (actor, id) => actions.cancelStream(streams, actor, id));

  const onTask = (path: string, act: typeof actions.retryTask) =>
    app.post(`/streams/:id/tasks/:key/${path}`, member, async (req) => {
      const { id, key } = routeParams(req, taskParams);
      const actor = personOf(req);
      await act(streams, actor, id, key);
      return view(actor, id);
    });
  onTask('retry', actions.retryTask);
  onTask('done', actions.markTaskDone);
}
