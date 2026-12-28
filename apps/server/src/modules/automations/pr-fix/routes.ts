import type { FastifyRequest } from 'fastify';
import { DEFAULT_PR_FIX_ATTEMPTS, LOCALE_HEADER, parseServerLocale, prFixCloseBodySchema, prFixQuerySchema, prFixSwitchBodySchema, roleAtLeast, type Id } from '@hive/contracts';
import { z } from 'zod';
import { notFound, parseRequest, requirePersonInApp, sm, type ModuleContext } from '../../../sdk.ts';
import type { PrFixLoop } from './loop.ts';
import type { PrFixViews } from './view.ts';

const idParams = z.object({ id: z.uuid() });
const switchQuerySchema = z.object({ projectId: z.uuid() });

export function registerPrFixRoutes(ctx: ModuleContext, loop: PrFixLoop, views: PrFixViews): void {
  const { app, auth } = ctx;
  const member = { preHandler: auth.requireOrgRole('member') };

  async function viewerOf(req: FastifyRequest) {
    const userId = auth.user(req).id;
    return { userId, role: auth.org(req).role, locale: parseServerLocale(req.headers[LOCALE_HEADER]) ?? (await ctx.identity.localeOf(userId)) };
  }

  async function assertProject(orgId: Id, projectId: Id): Promise<void> {
    const project = await ctx.identity.getProject(projectId);
    if (!project || project.orgId !== orgId) throw notFound(sm('projectNotFound'));
  }

  app.get('/pr-fixes', member, async (req) => {
    const query = parseRequest(prFixQuerySchema, req.query);
    return { fixes: await views.list(auth.org(req).id, query, await viewerOf(req)) };
  });

  app.get('/pr-fixes/switch', member, async (req) => {
    const { projectId } = parseRequest(switchQuerySchema, req.query);
    await assertProject(auth.org(req).id, projectId);
    return views.switchView(projectId);
  });

  app.put('/pr-fixes/switch', member, async (req) => {
    const { id: userId } = requirePersonInApp(auth.user(req), sm('autonomyPersonInAppOnly'));
    const orgId = auth.org(req).id;
    const { projectId, on, maxAttempts } = parseRequest(prFixSwitchBodySchema, req.body);
    await assertProject(orgId, projectId);
    await loop.setSwitch({ orgId, projectId, userId, on, maxAttempts: maxAttempts ?? DEFAULT_PR_FIX_ATTEMPTS });
    return views.switchView(projectId);
  });

  app.post('/pr-fixes/:id/close', member, async (req) => {
    const user = requirePersonInApp(auth.user(req));
    const org = auth.org(req);
    const { id } = parseRequest(idParams, req.params);
    const { reason } = parseRequest(prFixCloseBodySchema, req.body ?? {});
    const fix = await loop.close(org.id, id, { userId: user.id, isAdmin: roleAtLeast(org.role, 'admin') }, reason || null);
    return { fixes: [await views.one(fix, await viewerOf(req))] };
  });
}
