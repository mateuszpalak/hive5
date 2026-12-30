import { z } from 'zod';
import {
  acceptResultSchema,
  createReviewCommentSchema,
  createRunCommentSchema,
  markCommentsSentSchema,
  markKeyChangeSchema,
  mergeResultSchema,
  resultDiffQuerySchema,
  reviewBriefQuerySchema,
  reviseResultSchema,
  sendRunCommentsSchema,
  updateDiffCommentSchema,
  type Id,
} from '@hive/contracts';
import type { FastifyRequest } from 'fastify';
import type { ModuleContext } from '../../sdk.ts';
import { notFound, sm, parseRequest } from '../../sdk.ts';
import { createRunAccess } from './access.ts';
import * as repo from './repo.ts';
import { promptOf, type DiffComments } from './diff-comments.ts';
import { createReviewBriefs, type ReviewBriefs } from './review-brief.ts';
import { recordSendBack, sendBackReasons } from './review-rule-proposal.ts';
import { registerReviewTalkRoutes } from './review-talk-routes.ts';
import type { ResultReviews, ReviewActor, ReviseRequest } from './reviews.ts';

const uuid = z.string().uuid('Invalid identifier');
const idParams = z.object({ id: uuid });
const MAX_BATCH = 50;

export function registerReviewRoutes(ctx: ModuleContext, reviews: ResultReviews, comments: DiffComments, start: (request: ReviseRequest) => Promise<{ runId: Id }>): ReviewBriefs['decisionsFor'] {
  const briefs = createReviewBriefs(ctx, reviews);
  const { app, auth, db } = ctx;
  const member = { preHandler: auth.requireOrgRole('member') };
  const access = createRunAccess(ctx);

  const actorOf = (req: FastifyRequest): ReviewActor => {
    const user = auth.user(req);
    return { id: user.id, name: user.name || user.email, client: user.client };
  };

  app.get('/runs/:runId/review', member, async (req) => {
    const { runId } = parseRequest(z.object({ runId: uuid }), req.params);
    const actor = actorOf(req);
    const run = await repo.getRun(db, runId);
    if (!run || run.orgId !== auth.org(req).id || !(await access.canRead(actor.id, run))) throw notFound(sm('runNotFound'));
    return { review: await reviews.forRun(runId, actor) };
  });

  app.get('/reviews/by-runs', member, async (req) => {
    const { ids } = parseRequest(z.object({ ids: z.string().max(40 * MAX_BATCH) }), req.query);
    const runIds = parseRequest(z.array(uuid).max(MAX_BATCH), ids.split(',').filter(Boolean));
    return reviews.forRuns([...new Set(runIds)], actorOf(req), auth.org(req).id);
  });

  app.get('/reviews/queue', member, async (req) => ({ items: await briefs.queue(auth.org(req).id, auth.user(req).id) }));

  app.get('/reviews/:id/brief', member, async (req) => {
    const { id } = parseRequest(idParams, req.params);
    const { version } = parseRequest(reviewBriefQuerySchema, req.query);
    return { brief: await briefs.brief(id, actorOf(req), auth.org(req).id, version) };
  });

  app.put('/reviews/:id/marks', member, async (req) => {
    const { id } = parseRequest(idParams, req.params);
    const body = parseRequest(markKeyChangeSchema, req.body);
    await briefs.mark(id, actorOf(req), auth.org(req).id, body);
    return body;
  });

  registerReviewTalkRoutes(ctx, reviews, access, start, actorOf);

  app.get('/reviews/:id', member, async (req) => {
    const { id } = parseRequest(idParams, req.params);
    const review = await reviews.get(id, actorOf(req), auth.org(req).id);
    if (!review) throw notFound(sm('resultReviewNotFound'));
    return { review };
  });

  app.get('/reviews/:id/diff', member, async (req) => {
    const { id } = parseRequest(idParams, req.params);
    const query = parseRequest(resultDiffQuerySchema, req.query);
    return { diff: await reviews.diff(id, actorOf(req), auth.org(req).id, query) };
  });

  app.post('/reviews/:id/accept', member, async (req) => {
    const { id } = parseRequest(idParams, req.params);
    const body = parseRequest(acceptResultSchema, req.body);
    return { review: await reviews.accept(id, actorOf(req), auth.org(req).id, body.version) };
  });

  app.post('/reviews/:id/revise', member, async (req, reply) => {
    const { id } = parseRequest(idParams, req.params);
    const body = parseRequest(reviseResultSchema, req.body);
    const actor = actorOf(req);
    const orgId = auth.org(req).id;
    const access = body.commentIds.length ? await reviews.access(id, actor.id, orgId) : null;
    const drafts = access ? await comments.drafts(body.commentIds, actor, orgId, { reviewId: id, workspace: access.workspace }) : [];
    const reasons = await sendBackReasons(ctx, briefs, { reviewId: id, version: body.version, actor, orgId, paths: drafts.map((c) => c.path) });
    const out = await reviews.revise(id, actor, orgId, { version: body.version, feedback: body.feedback, requestId: body.requestId, comments: drafts.map(promptOf) });
    await comments.markSent(
      drafts.map((c) => c.id),
      actor.id,
      { via: 'turn', runId: out.runId },
    );
    await recordSendBack(ctx, { reviewId: id, version: body.version, agentId: out.review.agentId, orgId, userId: actor.id, reasons });
    return reply.code(201).send(out);
  });

  app.get('/reviews/:id/comments', member, async (req) => {
    const { id } = parseRequest(idParams, req.params);
    return { comments: await comments.listForReview(id, actorOf(req), auth.org(req).id) };
  });

  app.post('/reviews/:id/comments', member, async (req, reply) => {
    const { id } = parseRequest(idParams, req.params);
    const body = parseRequest(createReviewCommentSchema, req.body);
    return reply.code(201).send({ comment: await comments.createOnVersion(id, actorOf(req), auth.org(req).id, body) });
  });

  app.get('/runs/:runId/worktree', member, async (req) => {
    const { runId } = parseRequest(z.object({ runId: uuid }), req.params);
    return { worktree: await comments.worktree(runId, actorOf(req), auth.org(req).id) };
  });

  app.get('/runs/:runId/comments', member, async (req) => {
    const { runId } = parseRequest(z.object({ runId: uuid }), req.params);
    return { comments: await comments.listForRun(runId, actorOf(req), auth.org(req).id) };
  });

  app.post('/runs/:runId/comments', member, async (req, reply) => {
    const { runId } = parseRequest(z.object({ runId: uuid }), req.params);
    const body = parseRequest(createRunCommentSchema, req.body);
    return reply.code(201).send({ comment: await comments.createOnRun(runId, actorOf(req), auth.org(req).id, body) });
  });

  app.post('/runs/:runId/comments/send', member, async (req, reply) => {
    const { runId } = parseRequest(z.object({ runId: uuid }), req.params);
    const body = parseRequest(sendRunCommentsSchema, req.body);
    return reply.code(201).send(await comments.sendForRun(runId, actorOf(req), auth.org(req).id, body));
  });

  app.patch('/diff-comments/:id', member, async (req) => {
    const { id } = parseRequest(idParams, req.params);
    const { body } = parseRequest(updateDiffCommentSchema, req.body);
    return { comment: await comments.update(id, actorOf(req), auth.org(req).id, body) };
  });

  app.delete('/diff-comments/:id', member, async (req, reply) => {
    const { id } = parseRequest(idParams, req.params);
    await comments.remove(id, actorOf(req), auth.org(req).id);
    return reply.code(204).send();
  });

  app.post('/diff-comments/sent', member, async (req) => {
    const body = parseRequest(markCommentsSentSchema, req.body);
    await comments.markSentViaChat(actorOf(req), auth.org(req).id, body);
    return { ok: true };
  });

  app.post('/reviews/:id/merge', member, async (req) => {
    const { id } = parseRequest(idParams, req.params);
    const body = parseRequest(mergeResultSchema, req.body);
    return { review: await reviews.merge(id, actorOf(req), auth.org(req).id, body.version) };
  });

  return briefs.decisionsFor;
}
