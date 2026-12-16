import { z } from 'zod';
import { routeParams, parseRequest } from '../../../sdk.ts';
import type { KnowledgeRoutes } from './access.ts';
import { projectParams, uuid } from './schemas.ts';

export function registerRuleRoutes(rt: KnowledgeRoutes): void {
  const { app, auth, k, member, me } = rt;

  app.get('/projects/:projectId/rules', member, async (req) => {
    const { projectId } = routeParams(req, projectParams);
    const viewer = await k.resolveViewer(me(req), auth.org(req).id);
    return k.rulesOverview(projectId, viewer);
  });

  app.put('/projects/:projectId/rules/disabled', member, async (req) => {
    const { projectId } = routeParams(req, projectParams);
    const { ids } = parseRequest(z.object({ ids: z.array(uuid).max(500) }), req.body);
    const viewer = await k.resolveViewer(me(req), auth.org(req).id);
    return { disabled: await k.setDisabledGuidelines(projectId, ids, viewer) };
  });

  app.get('/guidelines', member, async (req) => {
    const { projectId } = parseRequest(z.object({ projectId: uuid.optional() }), req.query);
    return k.guidelinesFor(projectId ?? null, auth.org(req).id);
  });
}
