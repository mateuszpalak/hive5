import { z } from 'zod';
import { acceptResultSchema, mergeResultSchema, resultDiffQuerySchema, reviseResultSchema } from '@hive/contracts';
import type { FastifyRequest } from 'fastify';
import type { ModuleContext } from '../../sdk.ts';
import { notFound } from '../../sdk.ts';
import { createRunAccess } from './access.ts';
import * as repo from './repo.ts';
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
 * Reading needs read access to every run of the review; deciding also needs an app session.
 */
export function registerReviewRoutes(ctx: ModuleContext, reviews: ResultReviews): void {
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
    const out = await reviews.revise(id, actorOf(req), auth.org(req).id, body);
    return reply.code(201).send(out);
  });

  app.post('/reviews/:id/merge', member, async (req) => {
    const { id } = idParams.parse(req.params);
    const body = mergeResultSchema.parse(req.body);
    return { review: await reviews.merge(id, actorOf(req), auth.org(req).id, body.version) };
  });
}
