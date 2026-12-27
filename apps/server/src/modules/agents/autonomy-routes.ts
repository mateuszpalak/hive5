import { roleAtLeast, type AutoDecisionsResponse, type AutonomySetting, type AutonomyView } from '@hive/contracts';
import type { ModuleContext } from '../../sdk.ts';
import { parseRequest, sm, requirePersonInApp } from '../../sdk.ts';
import { autoDecisionsQuerySchema, autonomyPlaceQuerySchema, autonomyUpdateSchema, type Autonomy } from './autonomy.ts';
import { registerPendingAccessRoutes } from './pending-access.ts';

export function registerAutonomyRoutes(ctx: ModuleContext, autonomy: Autonomy): void {
  const { app, auth } = ctx;
  const member = { preHandler: auth.requireOrgRole('member') };
  const viewerOf = (req: Parameters<typeof auth.user>[0]) => {
    const org = auth.org(req);
    return { org, viewer: { userId: auth.user(req).id, isAdmin: roleAtLeast(org.role, 'admin') } };
  };

  app.get('/autonomy', member, async (req): Promise<AutonomyView> => {
    const { org, viewer } = viewerOf(req);
    return autonomy.view(org.id, viewer, parseRequest(autonomyPlaceQuerySchema, req.query));
  });

  app.put('/autonomy', member, async (req): Promise<{ setting: AutonomySetting | null; view: AutonomyView }> => {
    requirePersonInApp(auth.user(req), sm('autonomyPersonInAppOnly'));
    const { org, viewer } = viewerOf(req);
    const body = parseRequest(autonomyUpdateSchema, req.body);
    const setting = await autonomy.set(org.id, viewer, body);
    const place = body.scope === 'run' ? { runId: body.scopeId } : body.scope === 'org' ? {} : { [`${body.scope}Id`]: body.scopeId };
    return { setting, view: await autonomy.view(org.id, viewer, autonomyPlaceQuerySchema.parse(place)) };
  });

  app.get('/autonomy/decisions', member, async (req): Promise<AutoDecisionsResponse> => {
    const { org, viewer } = viewerOf(req);
    return autonomy.decisions(org.id, viewer, parseRequest(autoDecisionsQuerySchema, req.query));
  });

  registerPendingAccessRoutes(ctx);
}
