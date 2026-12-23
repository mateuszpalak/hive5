import type { FastifyReply, FastifyRequest } from 'fastify';
import { SESSION_COOKIE, type AuthTokenResponse, type SessionClient, type User } from '@hive/contracts';
import type { HiveConfig } from '../../config.ts';
import type { Db } from '../../db.ts';
import type { EventBus } from '../../bus.ts';
import type { EnsuredMembership, Identity } from '../../identity.ts';
import type { OrgInvites } from '../../invites.ts';
import type { Logger } from '../../logger.ts';
import type { WsHub } from '../../ws.ts';
import type { GoogleOAuth } from '../google.ts';
import type { SessionStore } from '../sessions.ts';
import { LoginDelay } from '../login-delay.ts';
import type { SetupToken } from '../setup.ts';

export interface AuthRoutesDeps {
  config: HiveConfig;
  db: Db;
  sessions: SessionStore;
  identity: Identity;
  invites: OrgInvites;
  bus: EventBus;
  hub: Pick<WsHub, 'refreshUser'>;
  google: GoogleOAuth | null;
  setupToken: SetupToken;
  log: Logger;
  version: string;
}

export const CREDENTIAL_RATE_LIMIT = 10;

export function setSessionCookie(reply: FastifyReply, config: HiveConfig, token: string, expiresAt: string): void {
  reply.setCookie(SESSION_COOKIE, token, {
    path: '/',
    httpOnly: true,
    sameSite: 'lax',
    secure: config.secureCookies,
    expires: new Date(expiresAt),
  });
}

export type AuthRouteKit = ReturnType<typeof createAuthRouteKit>;

export function createAuthRouteKit(deps: AuthRoutesDeps) {
  const { config, sessions, bus, hub } = deps;
  const strictLimit = config.env === 'test' ? {} : { config: { rateLimit: { max: 20, timeWindow: '1 minute' } } };
  const credentialLimit = { config: { rateLimit: { max: CREDENTIAL_RATE_LIMIT, timeWindow: '1 minute' } } };

  const issueSession = async (req: FastifyRequest, userId: string, client: SessionClient) => sessions.create(userId, { client, userAgent: req.headers['user-agent'] ?? '', ip: req.ip });

  const announceJoined = async (membership: EnsuredMembership) => {
    if (membership.joined.length > 0) await hub.refreshUser(membership.joined[0]!.userId);
    for (const member of membership.joined) {
      await bus.emit('org.member.added', { member }, { audience: { org: member.orgId } });
      await bus.emit('org.invites.changed', { orgId: member.orgId }, { audience: { org: member.orgId } });
    }
  };

  const toTokenResponse = (token: string, expiresAt: string, user: User): AuthTokenResponse => ({ token, expiresAt, user });

  const loginDelay = new LoginDelay();

  return { deps, strictLimit, credentialLimit, issueSession, announceJoined, toTokenResponse, loginDelay };
}
