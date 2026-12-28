import { FACTORY_MAX_PERIOD_DAYS, FACTORY_MEASURES } from '@hive/contracts';
import { z } from 'zod';
import { parseRequest } from '../../../sdk.ts';
import type { FastifyRequest } from 'fastify';
import { factoryResultRuns, factoryResults, type ResultsQuery } from '../results/load.ts';
import { isAdmin, uuid, type WorkflowRoutes } from './context.ts';

const DAY_MS = 86_400_000;
const instant = z.iso.datetime({ offset: true });

const resultsQuerySchema = z
  .object({ from: instant, to: instant.optional(), projectId: z.union([uuid, z.literal('none')]).optional(), workflowId: uuid.optional(), agentId: uuid.optional() })
  .transform(({ to, ...q }) => ({ ...q, to: to ?? new Date().toISOString() }))
  .refine((q) => Date.parse(q.to) > Date.parse(q.from) && Date.parse(q.to) - Date.parse(q.from) <= FACTORY_MAX_PERIOD_DAYS * DAY_MS, {
    path: ['from'],
    message: `from must be before to, at most ${FACTORY_MAX_PERIOD_DAYS} days earlier`,
  });

export function registerResultRoutes(rt: WorkflowRoutes): void {
  const { ctx, member } = rt;
  const { app, auth } = ctx;

  const queryOf = (req: FastifyRequest): ResultsQuery => {
    const org = auth.org(req);
    return { ...parseRequest(resultsQuerySchema, req.query), orgId: org.id, viewerId: auth.user(req).id, wholeOrg: isAdmin(org.role) };
  };

  app.get('/results', member, (req) => factoryResults(ctx, queryOf(req)));

  app.get('/results/runs', member, (req) => {
    const { measure } = parseRequest(z.object({ measure: z.enum(FACTORY_MEASURES) }), req.query);
    return factoryResultRuns(ctx, queryOf(req), measure);
  });
}
