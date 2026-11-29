import { z } from 'zod';
import {
  acceptResultSchema,
  createReviewCommentSchema,
  createRunCommentSchema,
  markCommentsSentSchema,
  mergeResultSchema,
  resultDiffQuerySchema,
  reviseResultSchema,
  sendRunCommentsSchema,
  updateDiffCommentSchema,
} from '@hive/contracts';
import type { FastifyRequest } from 'fastify';
import type { ModuleContext } from '../../sdk.ts';
import { notFound } from '../../sdk.ts';
import { createRunAccess } from './access.ts';
import * as repo from './repo.ts';
import { promptOf, type DiffComments } from './diff-comments.ts';
import type { ResultReviews, ReviewActor } from './reviews.ts';

const uuid = z.string().uuid('Niepoprawny identyfikator');
const idParams = z.object({ id: uuid });
/** runs per `GET /reviews/by-runs` (the chat batches the replies on screen) */
const MAX_BATCH = 50;

/**
 * PLQ-429 result review routes (mounted at /api/agents):
 * - `GET /runs/:runId/review` — the review a run produced a version for (or `null`)
 * - `GET /reviews/by-runs?ids=` — reviews of up to 50 runs (chat cards)
 * - `GET /reviews/:id`, `GET /reviews/:id/diff?version=&against=`
 * - `POST /reviews/:id/accept {version}` — „Przyjmij tę wersję”
 * - `POST /reviews/:id/revise {version, feedback, requestId?}` — „Popraw” (the caller runs and pays)
 * - `POST /reviews/:id/merge {version}` — commit the accepted latest version to the task branch
 * PLQ-431 line comments:
 * - `GET|POST /reviews/:id/comments` — comments of every version (drafts: only the viewer's), new one on `{version, path, side, start, end, body}`
 * - `GET /runs/:runId/worktree` — the live changes of the run's worktree; `GET|POST /runs/:runId/comments` — comments on them
 * - `PATCH|DELETE /diff-comments/:id` — the author's draft
 * - `POST /runs/:runId/comments/send {commentIds, text, requestId?}` — steer or next turn (the caller pays)
 * - `POST /diff-comments/sent {commentIds, chatMessageId}` — the chat composer sent the tokens
 * - „Popraw” (`/reviews/:id/revise`) takes `commentIds` too
 * Reading needs read access to every run of the review; deciding and commenting also need an app session.
 */
export function registerReviewRoutes(ctx: ModuleContext, reviews: ResultReviews, comments: DiffComments): void {
  const { app, auth, db } = ctx;
  const member = { preHandler: auth.requireOrgRole('member') };
  const access = createRunAccess(ctx);

  const actorOf = (req: FastifyRequest): ReviewActor => {
    const user = auth.user(req);
    return { id: user.id, name: user.name || user.email, client: user.client };
  };

  app.get('/runs/:runId/review', member, async (req) => {
    const { runId } = z.object({ runId: uuid }).parse(req.params);
    const actor = actorOf(req);
    const run = await repo.getRun(db, runId);
    if (!run || run.orgId !== auth.org(req).id || !(await access.canRead(actor.id, run))) throw notFound('Nie znaleziono przebiegu');
    return { review: await reviews.forRun(runId, actor) };
  });

  app.get('/reviews/by-runs', member, async (req) => {
    const { ids } = z.object({ ids: z.string().max(40 * MAX_BATCH) }).parse(req.query);
    const runIds = z.array(uuid).max(MAX_BATCH).parse(ids.split(',').filter(Boolean));
    return reviews.forRuns([...new Set(runIds)], actorOf(req), auth.org(req).id);
  });

  app.get('/reviews/:id', member, async (req) => {
    const { id } = idParams.parse(req.params);
    const review = await reviews.get(id, actorOf(req), auth.org(req).id);
    if (!review) throw notFound('Nie znaleziono przeglądu wyniku');
    return { review };
  });

  app.get('/reviews/:id/diff', member, async (req) => {
    const { id } = idParams.parse(req.params);
    const query = resultDiffQuerySchema.parse(req.query);
    return { diff: await reviews.diff(id, actorOf(req), auth.org(req).id, query) };
  });

  app.post('/reviews/:id/accept', member, async (req) => {
    const { id } = idParams.parse(req.params);
    const body = acceptResultSchema.parse(req.body);
    return { review: await reviews.accept(id, actorOf(req), auth.org(req).id, body.version) };
  });

  app.post('/reviews/:id/revise', member, async (req, reply) => {
    const { id } = idParams.parse(req.params);
    const body = reviseResultSchema.parse(req.body);
    const actor = actorOf(req);
    const orgId = auth.org(req).id;
    const access = body.commentIds.length ? await reviews.access(id, actor.id, orgId) : null;
    const drafts = access ? await comments.drafts(body.commentIds, actor, orgId, { reviewId: id, workspace: access.workspace }) : [];
    const out = await reviews.revise(id, actor, orgId, { version: body.version, feedback: body.feedback, requestId: body.requestId, comments: drafts.map(promptOf) });
    await comments.markSent(
      drafts.map((c) => c.id),
      actor.id,
      { via: 'turn', runId: out.runId },
    );
    return reply.code(201).send(out);
  });

  // ---- PLQ-431 line comments ---------------------------------------------------------------------

  app.get('/reviews/:id/comments', member, async (req) => {
    const { id } = idParams.parse(req.params);
    return { comments: await comments.listForReview(id, actorOf(req), auth.org(req).id) };
  });

  app.post('/reviews/:id/comments', member, async (req, reply) => {
    const { id } = idParams.parse(req.params);
    const body = createReviewCommentSchema.parse(req.body);
    return reply.code(201).send({ comment: await comments.createOnVersion(id, actorOf(req), auth.org(req).id, body) });
  });

  app.get('/runs/:runId/worktree', member, async (req) => {
    const { runId } = z.object({ runId: uuid }).parse(req.params);
    return { worktree: await comments.worktree(runId, actorOf(req), auth.org(req).id) };
  });

  app.get('/runs/:runId/comments', member, async (req) => {
    const { runId } = z.object({ runId: uuid }).parse(req.params);
    return { comments: await comments.listForRun(runId, actorOf(req), auth.org(req).id) };
  });

  app.post('/runs/:runId/comments', member, async (req, reply) => {
    const { runId } = z.object({ runId: uuid }).parse(req.params);
    const body = createRunCommentSchema.parse(req.body);
    return reply.code(201).send({ comment: await comments.createOnRun(runId, actorOf(req), auth.org(req).id, body) });
  });

  app.post('/runs/:runId/comments/send', member, async (req, reply) => {
    const { runId } = z.object({ runId: uuid }).parse(req.params);
    const body = sendRunCommentsSchema.parse(req.body);
    return reply.code(201).send(await comments.sendForRun(runId, actorOf(req), auth.org(req).id, body));
  });

  app.patch('/diff-comments/:id', member, async (req) => {
    const { id } = idParams.parse(req.params);
    const { body } = updateDiffCommentSchema.parse(req.body);
    return { comment: await comments.update(id, actorOf(req), auth.org(req).id, body) };
  });

  app.delete('/diff-comments/:id', member, async (req, reply) => {
    const { id } = idParams.parse(req.params);
    await comments.remove(id, actorOf(req), auth.org(req).id);
    return reply.code(204).send();
  });

  app.post('/diff-comments/sent', member, async (req) => {
    const body = markCommentsSentSchema.parse(req.body);
    await comments.markSentViaChat(actorOf(req), auth.org(req).id, body);
    return { ok: true };
  });

  app.post('/reviews/:id/merge', member, async (req) => {
    const { id } = idParams.parse(req.params);
    const body = mergeResultSchema.parse(req.body);
    return { review: await reviews.merge(id, actorOf(req), auth.org(req).id, body.version) };
  });
}
