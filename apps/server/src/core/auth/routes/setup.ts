import type { FastifyInstance } from 'fastify';
import { PASSWORD_MIN_LENGTH, setupAdminBodySchema, type AuthTokenResponse, type SetupStatusResponse, sm } from '@hive/contracts';
import { writeAudit } from '../../audit.ts';
import { HttpError, parseRequest } from '../../errors.ts';
import { hashPassword, isPasswordLongEnough } from '../passwords.ts';
import { setSessionCookie, type AuthRouteKit } from './kit.ts';

export function registerSetupRoutes(app: FastifyInstance, kit: AuthRouteKit): void {
  const { deps, credentialLimit, issueSession, announceJoined, toTokenResponse } = kit;
  const { config, db, identity, setupToken, log } = deps;

  const setupPending = async (): Promise<boolean> => {
    if (!setupToken.active) return false;
    if (await identity.hasUsers()) {
      setupToken.revoke();
      return false;
    }
    return true;
  };

  app.get('/api/setup', async (): Promise<SetupStatusResponse> => ({ needsSetup: await setupPending() }));

  app.post('/api/setup/admin', credentialLimit, async (req, reply): Promise<AuthTokenResponse> => {
    const body = parseRequest(setupAdminBodySchema, req.body ?? {});
    const alreadySetUp = () => new HttpError(409, 'already_set_up', sm('serverAlreadySetUp'));
    if (!(await setupPending())) throw alreadySetUp();
    if (!setupToken.matches(body.token)) {
      log.warn({ ip: req.ip }, 'first-admin setup rejected: invalid setup token');
      throw new HttpError(403, 'invalid_setup_token', sm('setupTokenInvalid'));
    }
    if (!isPasswordLongEnough(body.password)) throw new HttpError(400, 'weak_password', sm('passwordTooShort', { min: PASSWORD_MIN_LENGTH }));
    const created = await identity.createFirstAdmin({ email: body.email, name: body.name, passwordHash: await hashPassword(body.password) });
    setupToken.revoke();
    if (!created) throw alreadySetUp();
    const { user, membership } = created;
    log.info({ userId: user.id, orgId: membership.org.id }, 'first admin created');
    await announceJoined(membership);
    await writeAudit(db, { orgId: membership.org.id, actor: { kind: 'user', id: user.id }, action: 'auth.setup', data: { client: body.client }, ip: req.ip });
    await writeAudit(db, { orgId: membership.org.id, actor: { kind: 'user', id: user.id }, action: 'auth.login', data: { client: body.client, method: 'password' }, ip: req.ip });
    const { token, session } = await issueSession(req, user.id, body.client);
    if (body.client === 'web') setSessionCookie(reply, config, token, session.expiresAt);
    return toTokenResponse(token, session.expiresAt, user);
  });
}
