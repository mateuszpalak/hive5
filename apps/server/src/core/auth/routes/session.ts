import type { FastifyInstance } from 'fastify';
import { SESSION_COOKIE, authExchangeBodySchema, devLoginBodySchema, type AuthTokenResponse, sm } from '@hive/contracts';
import { writeAudit } from '../../audit.ts';
import { HttpError, unauthorized, parseRequest } from '../../errors.ts';
import { VERIFIED_EMAIL } from '../../invites.ts';
import { setSessionCookie, type AuthRouteKit } from './kit.ts';

export function registerSessionRoutes(app: FastifyInstance, kit: AuthRouteKit): void {
  const { deps, strictLimit, issueSession, announceJoined, toTokenResponse } = kit;
  const { config, db, sessions, identity, log } = deps;

  app.post('/auth/exchange', strictLimit, async (req): Promise<AuthTokenResponse> => {
    const body = parseRequest(authExchangeBodySchema, req.body);
    const consumed = await sessions.consumeAuthCode(body.code, body.verifier);
    if (!consumed) throw unauthorized(sm('loginCodeInvalidExpired'));
    const user = await identity.getUser(consumed.userId);
    if (!user) throw unauthorized();
    const { token, session } = await issueSession(req, user.id, consumed.client);
    return toTokenResponse(token, session.expiresAt, user);
  });

  if (config.allowDevLogin) {
    if (config.isProd) log.warn('ALLOW_DEV_LOGIN=1 in production: anyone can sign in with any e-mail');
    app.post('/auth/dev-login', strictLimit, async (req, reply): Promise<AuthTokenResponse> => {
      const body = parseRequest(devLoginBodySchema, req.body ?? {});
      const user = await identity.upsertUser({ email: body.email, ...(body.name ? { name: body.name } : {}) });
      const membership = await identity.ensureMembership(user.id, { allowFallback: true, invites: VERIFIED_EMAIL });
      if (!membership) throw new HttpError(403, 'forbidden', sm('accountNoAccessHive5Server', { email: user.email }));
      await announceJoined(membership);
      await writeAudit(db, { orgId: membership.org.id, actor: { kind: 'user', id: user.id }, action: 'auth.login', data: { client: body.client, method: 'dev' }, ip: req.ip });
      const { token, session } = await issueSession(req, user.id, body.client);
      if (body.client === 'web') setSessionCookie(reply, config, token, session.expiresAt);
      return toTokenResponse(token, session.expiresAt, user);
    });
  }

  app.post('/auth/logout', async (req, reply) => {
    if (req.user) await sessions.revoke(req.user.sessionId);
    reply.clearCookie(SESSION_COOKIE, { path: '/' });
    return { ok: true };
  });
}
