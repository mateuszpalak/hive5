import { z } from 'zod';
import { askReviewFlowSchema, askReviewOpinionSchema, askReviewQuestionSchema, decideReviewRuleSchema, reviewBriefQuerySchema, type Id } from '@hive/contracts';
import type { FastifyRequest } from 'fastify';
import type { ModuleContext } from '../../sdk.ts';
import { notFound, parseRequest, requirePersonInApp, sm } from '../../sdk.ts';
import type { RunAccess } from './access.ts';
import { createReviewFlow } from './review-flow.ts';
import { decideRule } from './review-rule-proposal.ts';
import { createReviewTalk } from './review-talk.ts';
import type { ResultReviews, ReviewActor, ReviseRequest } from './reviews.ts';

const idParams = z.object({ id: z.string().uuid('Invalid identifier') });

export function registerReviewTalkRoutes(
  ctx: ModuleContext,
  reviews: ResultReviews,
  access: Pick<RunAccess, 'filter'>,
  start: (request: ReviseRequest) => Promise<{ runId: Id }>,
  actorOf: (req: FastifyRequest) => ReviewActor,
): void {
  const { app, auth } = ctx;
  const member = { preHandler: auth.requireOrgRole('member') };
  const talk = createReviewTalk(ctx, reviews, access, { start });
  const flow = createReviewFlow(ctx, reviews, access, { start });

  app.get('/reviews/:id/talk', member, async (req) => {
    const { id } = parseRequest(idParams, req.params);
    const { version } = parseRequest(reviewBriefQuerySchema, req.query);
    const said = await talk.talk(id, actorOf(req), auth.org(req).id, version);
    return { ...said, ...(await flow.read(id, actorOf(req), auth.org(req).id, version)) };
  });

  app.post('/reviews/:id/questions', member, async (req, reply) => {
    const { id } = parseRequest(idParams, req.params);
    const body = parseRequest(askReviewQuestionSchema, req.body);
    return reply.code(201).send(await talk.ask(id, actorOf(req), auth.org(req).id, body));
  });

  app.post('/reviews/:id/opinions', member, async (req, reply) => {
    const { id } = parseRequest(idParams, req.params);
    const body = parseRequest(askReviewOpinionSchema, req.body);
    return reply.code(201).send(await talk.askAgent(id, actorOf(req), auth.org(req).id, body));
  });

  app.post('/reviews/:id/flow', member, async (req, reply) => {
    const { id } = parseRequest(idParams, req.params);
    const body = parseRequest(askReviewFlowSchema, req.body);
    return reply.code(201).send(await flow.ask(id, actorOf(req), auth.org(req).id, body));
  });

  app.post('/reviews/:id/rule', member, async (req) => {
    const { id } = parseRequest(idParams, req.params);
    const decision = parseRequest(decideReviewRuleSchema, req.body);
    const actor = actorOf(req);
    requirePersonInApp(actor, sm('versionAcceptedApprovedPersonHive5App'));
    const review = await reviews.get(id, actor, auth.org(req).id);
    if (!review) throw notFound(sm('resultReviewNotFound'));
    return { saved: await decideRule(ctx, { reviewId: id, agentId: review.agentId, userId: actor.id, decision }) };
  });
}
