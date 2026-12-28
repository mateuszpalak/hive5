import { mergePullRequestBodySchema, type Id, type RunPullRequest } from '@hive/contracts';
import type { FastifyRequest } from 'fastify';
import { z } from 'zod';
import { forbidden, parseRequest, requirePersonInApp, routeParams, sm } from '../../../sdk.ts';
import { isRunParticipant } from '../participants.ts';
import * as store from '../store.ts';
import { runParams, uuid, type WorkflowRoutes } from './context.ts';

const MAX_TASK_RUNS = 10;
const taskParams = z.object({ taskId: uuid });
const mergeParams = z.object({ runId: uuid, pullRequestId: uuid });
const perMinute = (max: number) => ({ config: { rateLimit: { max, timeWindow: '1 minute' } } });

export function registerPullRequestRoutes(rt: WorkflowRoutes): void {
  const { ctx, mod, member, loadRun } = rt;
  const { app, auth } = ctx;

  async function participantRun(req: FastifyRequest, runId: Id) {
    const loaded = await loadRun(req, runId);
    if (!(await isRunParticipant(ctx, loaded.run, auth.user(req).id))) throw forbidden(sm('runPrivateParticipantsOnly'));
    return loaded;
  }

  app.get('/runs/:runId/pull-requests', { ...member, ...perMinute(120) }, async (req) => {
    const { runId } = routeParams(req, runParams);
    const { run, role } = await participantRun(req, runId);
    return { pullRequests: await mod.engine.pullRequests(run, role) };
  });

  app.get('/tasks/:taskId/pull-requests', { ...member, ...perMinute(120) }, async (req) => {
    const { taskId } = routeParams(req, taskParams);
    const org = auth.org(req);
    const runs = await store.listRunRows(ctx.db, { orgId: org.id, taskId, viewerId: auth.user(req).id, limit: MAX_TASK_RUNS });
    const pullRequests: RunPullRequest[] = [];
    const seen = new Set<Id>();
    for (const run of runs) {
      if (!run.participant) continue;
      for (const pr of await mod.engine.pullRequests(run, org.role, seen)) {
        seen.add(pr.id);
        pullRequests.push(pr);
      }
    }
    return { pullRequests };
  });

  app.post('/runs/:runId/pull-requests/:pullRequestId/merge', { ...member, ...perMinute(20) }, async (req) => {
    const { runId, pullRequestId } = routeParams(req, mergeParams);
    const user = requirePersonInApp(auth.user(req), sm('mergePersonInAppOnly'));
    const { role } = await participantRun(req, runId);
    const body = parseRequest(mergePullRequestBodySchema, req.body);
    const person = { id: user.id, name: user.name, role };
    return mod.engine.mergePullRequest({ ...body, runId, pullRequestId, person });
  });
}
