import type { MeResponse } from '@hive/contracts';
import {
  createApiTokenBodySchema,
  updateProfileBodySchema,
  updateSettingsBodySchema,
  pinnedAgentsSchema,
  compareReleaseVersions,
  lastSeenReleaseOf,
  releaseVersionSchema,
  onboardingFlowSchema,
  dashboardSettingsWriteSchema,
  type ApiTokenInfo,
  sm,
} from '@hive/contracts';
import type { FastifyInstance } from 'fastify';
import { writeAudit } from '../audit.ts';
import { badRequest, forbidden, notFound, parseRequest } from '../errors.ts';
import { routeParams } from '../route-params.ts';
import { idParams, type CoreRoutesDeps } from './deps.ts';

export function registerMeRoutes(app: FastifyInstance, deps: CoreRoutesDeps): void {
  const { db, auth, identity, sessions, bus } = deps;

  app.get('/api/me', { preHandler: auth.requireUser }, async (req): Promise<MeResponse> => {
    const me = await identity.getMe(auth.user(req).id);
    if (!me) throw notFound();
    return me;
  });

  app.patch('/api/me/settings', { preHandler: auth.requireUser }, async (req) => {
    const user = auth.user(req);
    const patch = parseRequest(updateSettingsBodySchema, req.body);
    if (patch['pinnedAgents'] != null) parseRequest(pinnedAgentsSchema, patch['pinnedAgents']);
    if (patch['lastSeenRelease'] !== undefined) {
      if (patch['lastSeenRelease'] === null) delete patch['lastSeenRelease'];
      else {
        const next = parseRequest(releaseVersionSchema, patch['lastSeenRelease']);
        const stored = lastSeenReleaseOf(await identity.getSettings(user.id));
        if (stored && compareReleaseVersions(stored, next) >= 0) delete patch['lastSeenRelease'];
      }
    }
    if (patch['onboardingFlow'] != null) parseRequest(onboardingFlowSchema, patch['onboardingFlow']);
    if (patch['dashboard'] != null) patch['dashboard'] = parseRequest(dashboardSettingsWriteSchema, patch['dashboard']);
    const settings = await identity.updateSettings(user.id, patch);
    await bus.emit('user.settings.changed', { userId: user.id, settings }, { audience: { users: [user.id] } });
    return { settings };
  });

  app.patch('/api/me/profile', { preHandler: auth.requireUser }, async (req) => {
    const actor = auth.user(req);
    const patch = parseRequest(updateProfileBodySchema, req.body);
    if (Object.keys(patch).length === 0) throw badRequest(sm('noChanges'));
    const user = await identity.updateProfile(actor.id, patch);
    if (!user) throw notFound();
    const orgs = await identity.listOrgs(actor.id);
    await bus.emit('user.profile.changed', { user }, { audience: [{ users: [actor.id] }, ...orgs.map((o) => ({ org: o.id }))] });
    return { user };
  });

  app.get('/api/me/tokens', { preHandler: auth.requireUser }, async (req): Promise<{ tokens: ApiTokenInfo[] }> => {
    const rows = await sessions.listApiTokens(auth.user(req).id);
    return { tokens: rows.map((r) => ({ id: r.id, name: r.name, createdAt: r.createdAt, lastUsedAt: r.lastUsedAt, expiresAt: r.expiresAt })) };
  });

  app.post('/api/me/tokens', { preHandler: auth.requireUser }, async (req) => {
    const user = auth.user(req);
    if (user.client === 'api') throw forbidden(sm('apiTokenAppOnly'));
    const { name } = parseRequest(createApiTokenBodySchema, req.body);
    const created = await auth.createApiToken(user.id, name);
    await writeAudit(db, { orgId: null, actor: { kind: 'user', id: user.id }, action: 'token.created', target: created.id, ip: req.ip });
    return created;
  });

  app.delete('/api/me/tokens/:id', { preHandler: auth.requireUser }, async (req) => {
    const { id } = routeParams(req, idParams);
    if (!(await sessions.revokeForUser(auth.user(req).id, id))) throw notFound();
    return { ok: true };
  });
}
