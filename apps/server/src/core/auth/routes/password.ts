import type { FastifyInstance, FastifyReply, FastifyRequest } from 'fastify';
import { PASSWORD_MIN_LENGTH, passwordLoginBodySchema, passwordSignupBodySchema, type AuthTokenResponse, type SessionClient, sm } from '@hive/contracts';
import { writeAudit } from '../../audit.ts';
import { HttpError, unauthorized, parseRequest } from '../../errors.ts';
import type { EnsuredMembership } from '../../identity.ts';
import { hashPassword, isPasswordLongEnough, verifyAgainstDummy, verifyPassword } from '../passwords.ts';
import { setSessionCookie, type AuthRouteKit } from './kit.ts';

const MS_PER_MINUTE = 60_000;

export function registerPasswordLoginRoute(app: FastifyInstance, kit: AuthRouteKit): void {
  const { deps, credentialLimit, issueSession, announceJoined, toTokenResponse, lockout } = kit;
  const { config, db, identity, invites, log } = deps;

  const assertEnabled = () => {
    if (!config.passwordAuth) throw new HttpError(403, 'feature_disabled', sm('passwordAuthDisabled'));
  };

  const assertNotLocked = (email: string) => {
    const lockedMs = lockout.lockedForMs(email);
    if (lockedMs > 0) throw new HttpError(429, 'rate_limited', sm('tooManyLoginAttempts', { minutes: Math.ceil(lockedMs / MS_PER_MINUTE) }));
  };

  const signIn = async (req: FastifyRequest, reply: FastifyReply, userId: string, membership: EnsuredMembership, client: SessionClient): Promise<AuthTokenResponse> => {
    await announceJoined(membership);
    await identity.touchLogin(userId);
    const user = await identity.getUser(userId);
    if (!user) throw unauthorized();
    await writeAudit(db, { orgId: membership.org.id, actor: { kind: 'user', id: user.id }, action: 'auth.login', data: { client, method: 'password' }, ip: req.ip });
    const { token, session } = await issueSession(req, user.id, client);
    if (client === 'web') setSessionCookie(reply, config, token, session.expiresAt);
    return toTokenResponse(token, session.expiresAt, user);
  };

  app.post('/api/auth/password', credentialLimit, async (req, reply): Promise<AuthTokenResponse> => {
    assertEnabled();
    const body = parseRequest(passwordLoginBodySchema, req.body ?? {});
    assertNotLocked(body.email);
    const credentials = await identity.passwordCredentials(body.email);
    const ok = credentials ? await verifyPassword(body.password, credentials.passwordHash) : await verifyAgainstDummy(body.password);
    if (!credentials || !ok) {
      lockout.recordFailure(body.email);
      log.warn({ ip: req.ip }, 'password login rejected');
      throw new HttpError(401, 'invalid_credentials', sm('invalidEmailOrPassword'));
    }
    lockout.recordSuccess(body.email);
    const membership = await identity.ensureMembership(credentials.userId, { allowFallback: false, invites: { by: 'token', token: body.inviteToken } });
    if (!membership) {
      log.warn({ userId: credentials.userId }, 'password login rejected: no org membership');
      throw new HttpError(403, 'forbidden', sm('accountNoAccessHive5Server', { email: body.email }));
    }
    return signIn(req, reply, credentials.userId, membership, body.client);
  });

  app.post('/api/auth/signup', credentialLimit, async (req, reply): Promise<AuthTokenResponse> => {
    assertEnabled();
    const body = parseRequest(passwordSignupBodySchema, req.body ?? {});
    if (!isPasswordLongEnough(body.password)) throw new HttpError(400, 'weak_password', sm('passwordTooShort', { min: PASSWORD_MIN_LENGTH }));
    const refused = () => new HttpError(403, 'forbidden', sm('signupNotPossible'));
    const passwordHash = await hashPassword(body.password);
    const invited = (await identity.hasUsers()) && Boolean(body.inviteToken) && (await invites.admitsSignup(body.email, body.inviteToken!));
    if (!invited) {
      log.warn({ ip: req.ip }, 'password sign-up rejected: no valid invite token');
      throw refused();
    }
    const user = await identity.createPasswordUser({ email: body.email, name: body.name, passwordHash });
    if (!user) {
      log.warn({ ip: req.ip }, 'password sign-up rejected: account exists');
      throw refused();
    }
    const membership = await identity.ensureMembership(user.id, { allowFallback: false, invites: { by: 'token', token: body.inviteToken } });
    if (!membership) {
      await identity.deleteUserWithoutMembership(user.id);
      log.warn({ ip: req.ip }, 'password sign-up rejected: no org membership');
      throw refused();
    }
    log.info({ userId: user.id, orgId: membership.org.id }, 'password account created');
    await writeAudit(db, { orgId: membership.org.id, actor: { kind: 'user', id: user.id }, action: 'auth.signup', data: { client: body.client, method: 'password' }, ip: req.ip });
    return signIn(req, reply, user.id, membership, body.client);
  });
}
