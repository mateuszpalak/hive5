import type { FastifyInstance } from 'fastify';
import { passwordLoginBodySchema, type AuthTokenResponse, sm } from '@hive/contracts';
import { writeAudit } from '../../audit.ts';
import { HttpError, unauthorized, parseRequest } from '../../errors.ts';
import { verifyAgainstDummy, verifyPassword } from '../passwords.ts';
import { setSessionCookie, type AuthRouteKit } from './kit.ts';

export function registerPasswordLoginRoute(app: FastifyInstance, kit: AuthRouteKit): void {
  const { deps, credentialLimit, issueSession, announceJoined, toTokenResponse } = kit;
  const { config, db, identity, log } = deps;

  app.post('/api/auth/password', credentialLimit, async (req, reply): Promise<AuthTokenResponse> => {
    const body = parseRequest(passwordLoginBodySchema, req.body ?? {});
    const credentials = await identity.passwordCredentials(body.email);
    const ok = credentials ? await verifyPassword(body.password, credentials.passwordHash) : await verifyAgainstDummy(body.password);
    if (!credentials || !ok) {
      log.warn({ ip: req.ip }, 'password login rejected');
      throw new HttpError(401, 'invalid_credentials', sm('invalidEmailOrPassword'));
    }
    const membership = await identity.ensureMembership(credentials.userId, { allowFallback: false });
    if (!membership) {
      log.warn({ userId: credentials.userId }, 'password login rejected: no org membership');
      throw new HttpError(403, 'forbidden', sm('accountNoAccessHive5Server', { email: body.email }));
    }
    await announceJoined(membership);
    await identity.touchLogin(credentials.userId);
    const user = await identity.getUser(credentials.userId);
    if (!user) throw unauthorized();
    await writeAudit(db, { orgId: membership.org.id, actor: { kind: 'user', id: user.id }, action: 'auth.login', data: { client: body.client, method: 'password' }, ip: req.ip });
    const { token, session } = await issueSession(req, user.id, body.client);
    if (body.client === 'web') setSessionCookie(reply, config, token, session.expiresAt);
    return toTokenResponse(token, session.expiresAt, user);
  });
}
