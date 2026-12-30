import { z } from 'zod';
import { CHOICE_KEYS } from '@hive/contracts';
import { forbidden, HttpError, routeParams, sm, parseRequest, requirePersonInApp } from '../../../sdk.ts';
import { assertPayerMayRetry } from '../payer-block.ts';
import * as store from '../store.ts';
import { isAdmin, isRunPrincipal, nodeParams, type WorkflowRoutes } from './context.ts';

const reviewBody = z.object({
  decision: z.enum(['accept', 'retry', 'reject']),
  comment: z.string().max(4000).optional(),
});

export function registerStepRoutes(rt: WorkflowRoutes): void {
  const { ctx, mod, member, loadRun, runDetail } = rt;
  const { app, auth } = ctx;

  app.post('/runs/:runId/steps/:nodeId/complete', member, async (req) => {
    const { runId, nodeId } = routeParams(req, nodeParams);
    const user = requirePersonInApp(auth.user(req));
    const { run, role } = await loadRun(req, runId);
    const body = parseRequest(z.object({ comment: z.string().max(4000).optional(), failed: z.boolean().optional(), output: z.string().max(200_000).optional() }), req.body ?? {});
    if (body.output !== undefined) {
      if (!isRunPrincipal(run, user.id) && !isAdmin(role)) throw forbidden(sm('stepResultFilledPersonWhoStarted'));
    } else if (!isRunPrincipal(run, user.id) && !isAdmin(role)) {
      const step = (await store.latestSteps(ctx.db, runId)).find((st) => st.nodeId === nodeId);
      const taskId = typeof step?.meta['taskId'] === 'string' ? step.meta['taskId'] : null;
      const task = taskId
        ? await ctx.services
            .optional('tasks')
            ?.getTask(taskId)
            .catch(() => null)
        : null;
      const assignee = task?.assignee;
      if (!(assignee?.kind === 'user' && assignee.id === user.id)) throw forbidden(sm('taskMarkedAssigneePersonWhoStarted'));
    }
    if (body.output !== undefined) {
      await mod.engine.completeStepManually({ runId, nodeId, actingUserId: user.id, output: body.output, ...(body.comment ? { comment: body.comment } : {}) });
    } else {
      await mod.engine.completeHumanTask({ runId, nodeId, actingUserId: user.id, ...(body.comment ? { comment: body.comment } : {}), ...(body.failed ? { failed: true } : {}) });
    }
    return runDetail(req, runId);
  });

  app.post('/runs/:runId/steps/:nodeId/review', member, async (req) => {
    const { runId, nodeId } = routeParams(req, nodeParams);
    const user = requirePersonInApp(auth.user(req));
    const { run, role } = await loadRun(req, runId);
    if (!isRunPrincipal(run, user.id) && !isAdmin(role)) throw forbidden(sm('stepReviewedPersonWhoStartedRun'));
    const body = parseRequest(reviewBody, req.body ?? {});
    await mod.engine.reviewStep({ runId, nodeId, decision: body.decision, ...(body.comment ? { comment: body.comment } : {}), actingUserId: user.id });
    return runDetail(req, runId);
  });

  app.post('/runs/:runId/steps/:nodeId/choose', member, async (req) => {
    const { runId, nodeId } = routeParams(req, nodeParams);
    const user = requirePersonInApp(auth.user(req));
    const { run, role } = await loadRun(req, runId);
    if (!isRunPrincipal(run, user.id) && !isAdmin(role)) throw forbidden(sm('decisionChosenByStarterOrAdmin'));
    const body = parseRequest(z.object({ key: z.enum(CHOICE_KEYS), comment: z.string().max(2000).optional() }), req.body ?? {});
    await mod.engine.chooseOption({ runId, nodeId, key: body.key, actingUserId: user.id, ...(body.comment ? { comment: body.comment } : {}) });
    return runDetail(req, runId);
  });

  app.post('/runs/:runId/steps/:nodeId/skip-reviewer', member, async (req) => {
    const { runId, nodeId } = routeParams(req, nodeParams);
    const user = requirePersonInApp(auth.user(req));
    const { run, role } = await loadRun(req, runId);
    if (!isRunPrincipal(run, user.id) && !isAdmin(role)) throw forbidden(sm('onlyStarterOrAdminSkipsReviewer'));
    const body = parseRequest(z.object({ index: z.number().int().min(0).max(2) }), req.body ?? {});
    await mod.engine.skipReviewer({ runId, nodeId, index: body.index, actingUserId: user.id });
    return runDetail(req, runId);
  });

  app.post('/runs/:runId/steps/:nodeId/retry-runner', member, async (req) => {
    const { runId, nodeId } = routeParams(req, nodeParams);
    const user = auth.user(req);
    const { run, role } = await loadRun(req, runId);
    if (!isRunPrincipal(run, user.id) && !isAdmin(role)) throw forbidden(sm('onlyStarterOrAdminRetries'));
    if (!(await mod.engine.retryRunnerHold({ runId, nodeId, actingUserId: user.id }))) throw new HttpError(409, 'not_waiting', sm('stepNotWaitingRunner'));
    return runDetail(req, runId);
  });

  app.post('/runs/:runId/steps/:nodeId/retry-payer', member, async (req) => {
    const { runId, nodeId } = routeParams(req, nodeParams);
    const user = requirePersonInApp(auth.user(req));
    await loadRun(req, runId);
    await assertPayerMayRetry(ctx.db, { runId, nodeId, userId: user.id });
    if (!(await mod.engine.retryPayerBlockedStep({ runId, nodeId, actingUserId: user.id }))) throw new HttpError(409, 'not_waiting', sm('stepNotWaitingForPayer'));
    return runDetail(req, runId);
  });
}
