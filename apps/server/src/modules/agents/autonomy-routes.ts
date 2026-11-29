import { roleAtLeast, type AutoDecisionsResponse, type AutonomySetting, type AutonomyView } from '@hive/contracts';
import type { ModuleContext } from '../../sdk.ts';
import { autoDecisionsQuerySchema, autonomyPlaceQuerySchema, autonomyUpdateSchema, type Autonomy } from './autonomy.ts';

/**
 * PLQ-430 routes (mounted at /api/agents):
 *
 * - `GET /autonomy?projectId=&agentId=&channelId=&automationId=&runId=` — the effective level of a
 *   place for the viewer („Auto · z projektu Hive5”) and what they may change there
 * - `PUT /autonomy {scope, scopeId, level | null, forEveryone?}` — set or remove a value
 * - `GET /autonomy/decisions?today=1&limit=&before=&tz=` — „Co Hive5 zdecydował za Ciebie” and the
 *   counter of today (the viewer's time zone)
 */
export function registerAutonomyRoutes(ctx: ModuleContext, autonomy: Autonomy): void {
  const { app, auth } = ctx;
  const member = { preHandler: auth.requireOrgRole('member') };
  const viewerOf = (req: Parameters<typeof auth.user>[0]) => {
    const org = auth.org(req);
    return { org, viewer: { userId: auth.user(req).id, isAdmin: roleAtLeast(org.role, 'admin') } };
  };

  app.get('/autonomy', member, async (req): Promise<AutonomyView> => {
    const { org, viewer } = viewerOf(req);
    return autonomy.view(org.id, viewer, autonomyPlaceQuerySchema.parse(req.query));
  });

  app.put('/autonomy', member, async (req): Promise<{ setting: AutonomySetting | null; view: AutonomyView }> => {
    const { org, viewer } = viewerOf(req);
    const body = autonomyUpdateSchema.parse(req.body);
    const setting = await autonomy.set(org.id, viewer, body);
    const place = body.scope === 'run' ? { runId: body.scopeId } : body.scope === 'org' ? {} : { [`${body.scope}Id`]: body.scopeId };
    return { setting, view: await autonomy.view(org.id, viewer, autonomyPlaceQuerySchema.parse(place)) };
  });

  app.get('/autonomy/decisions', member, async (req): Promise<AutoDecisionsResponse> => {
    const { org, viewer } = viewerOf(req);
    return autonomy.decisions(org.id, viewer, autoDecisionsQuerySchema.parse(req.query));
  });
}
