import type { FastifyInstance } from 'fastify';
import { PASSWORD_MIN_LENGTH, changePasswordBodySchema, sm, type PasswordChanged, type PasswordStatus } from '@hive/contracts';
import { writeAudit } from '../../audit.ts';
import { HttpError, forbidden, parseRequest, unauthorized } from '../../errors.ts';
import { hashPassword, isPasswordLongEnough, verifyPassword } from '../passwords.ts';
import type { AuthUser } from '../guards.ts';
import type { AuthRouteKit } from './kit.ts';

const MS_PER_MINUTE = 60_000;

export function registerChangePasswordRoutes(app: FastifyInstance, kit: AuthRouteKit): void {
  const { deps, credentialLimit, lockout } = kit;
  const { config, db, identity, sessions, log } = deps;

  const signedIn = (user: AuthUser | null): AuthUser => {
    if (!user) throw unauthorized();
    return user;
  };

  app.get('/api/me/password', async (req): Promise<PasswordStatus> => {
    const user = signedIn(req.user);
    return { changeable: config.passwordAuth && (await identity.passwordCredentials(user.email)) !== null };
  });

  app.post('/api/me/password', credentialLimit, async (req): Promise<PasswordChanged> => {
    const user = signedIn(req.user);
    if (user.client === 'api') throw forbidden(sm('passwordChangeAppOnly'));
    if (!config.passwordAuth) throw new HttpError(403, 'feature_disabled', sm('passwordAuthDisabled'));
    const body = parseRequest(changePasswordBodySchema, req.body ?? {});
    if (!isPasswordLongEnough(body.newPassword)) throw new HttpError(400, 'weak_password', sm('passwordTooShort', { min: PASSWORD_MIN_LENGTH }));
    const lockedMs = lockout.lockedForMs(user.email);
    if (lockedMs > 0) throw new HttpError(429, 'rate_limited', sm('tooManyLoginAttempts', { minutes: Math.ceil(lockedMs / MS_PER_MINUTE) }));
    const credentials = await identity.passwordCredentials(user.email);
    if (!credentials) throw new HttpError(409, 'conflict', sm('passwordNotSet'));
    const revoked = (await verifyPassword(body.currentPassword, credentials.passwordHash))
      ? await identity.changePassword({ userId: user.id, currentHash: credentials.passwordHash, passwordHash: await hashPassword(body.newPassword), keepSessionId: user.sessionId })
      : null;
    if (!revoked) {
      lockout.recordFailure(user.email);
      log.warn({ ip: req.ip, userId: user.id }, 'password change rejected');
      throw forbidden(sm('currentPasswordWrong'));
    }
    lockout.recordSuccess(user.email);
    sessions.announceRevoked(revoked);
    await writeAudit(db, { orgId: null, actor: { kind: 'user', id: user.id }, action: 'auth.password.changed', data: { revokedSessions: revoked.length }, ip: req.ip });
    return { revokedSessions: revoked.length };
  });
}
