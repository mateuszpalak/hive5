import type { FastifyReply, FastifyRequest, preHandlerAsyncHookHandler } from 'fastify';
import { ORG_HEADER, SESSION_COOKIE, roleAtLeast, type Id, type OrgRole, type ServerMessage, type SessionClient, sm, uuidOrNull } from '@hive/contracts';
import { forbidden, unauthorized } from '../errors.ts';
import type { Identity } from '../identity.ts';
import type { SessionStore, VerifiedSession } from './sessions.ts';

export interface AuthUser {
  id: Id;
  email: string;
  name: string;
  avatarUrl: string | null;
  sessionId: Id;
  client: SessionClient;
}

export interface OrgContext {
  id: Id;
  role: OrgRole;
}

declare module 'fastify' {
  interface FastifyRequest {
    user: AuthUser | null;
    org: OrgContext | null;
  }
}

export function extractToken(req: FastifyRequest, opts: { allowQuery?: boolean } = {}): string | null {
  const header = req.headers.authorization;
  if (header && /^Bearer\s+/i.test(header)) return header.replace(/^Bearer\s+/i, '').trim() || null;
  const cookie = req.cookies?.[SESSION_COOKIE];
  if (cookie) return cookie;
  if (opts.allowQuery) {
    const q = (req.query as Record<string, unknown> | undefined)?.['token'];
    if (typeof q === 'string' && q) return q;
  }
  return null;
}

export function toAuthUser(v: VerifiedSession): AuthUser {
  return {
    id: v.user.id,
    email: v.user.email,
    name: v.user.name,
    avatarUrl: v.user.avatarUrl,
    sessionId: v.session.id,
    client: v.session.client,
  };
}

export function requirePersonInApp<U extends { client?: string }>(user: U, refusal: ServerMessage = sm('decisionPersonInAppOnly')): U {
  if (user.client === 'api') throw forbidden(refusal);
  return user;
}

export interface AuthApi {
  requireUser: preHandlerAsyncHookHandler;
  requireOrgRole(role?: OrgRole): preHandlerAsyncHookHandler;
  user(req: FastifyRequest): AuthUser;
  org(req: FastifyRequest): OrgContext;
  verifyToken(token: string): Promise<AuthUser | null>;
  isSessionActive(sessionId: Id): Promise<boolean>;
  getOrgRole(userId: Id, orgId: Id): Promise<OrgRole | null>;
  assertOrgRole(userId: Id, orgId: Id, role?: OrgRole): Promise<OrgRole>;
  createApiToken(userId: Id, name: string): Promise<{ token: string; id: Id; expiresAt: string }>;
}

export async function resolveRequestOrgId(req: FastifyRequest, userId: Id, identity: Identity): Promise<Id | null> {
  const params = (req.params ?? {}) as Record<string, unknown>;
  const query = (req.query ?? {}) as Record<string, unknown>;
  const header = req.headers[ORG_HEADER];
  const candidate = (typeof params['orgId'] === 'string' && params['orgId']) || (typeof header === 'string' && header) || (typeof query['orgId'] === 'string' && query['orgId']) || null;
  const orgId = candidate ?? (await identity.listOrgs(userId))[0]?.id ?? null;
  return uuidOrNull(orgId);
}

export function createAuthApi(sessions: SessionStore, identity: Identity): AuthApi {
  const api: AuthApi = {
    requireUser: async (req: FastifyRequest, _reply: FastifyReply) => {
      if (!req.user) throw unauthorized();
    },
    requireOrgRole(role: OrgRole = 'member') {
      return async (req: FastifyRequest) => {
        if (!req.user) throw unauthorized();
        const orgId = await resolveRequestOrgId(req, req.user.id, identity);
        if (!orgId) throw forbidden(sm('noOrganization'));
        const actual = await identity.getOrgRole(req.user.id, orgId);
        if (!actual) throw forbidden(sm('notMemberOrganization'));
        if (!roleAtLeast(actual, role)) throw forbidden(sm('requiredRole', { role }));
        req.org = { id: orgId, role: actual };
      };
    },
    user(req) {
      if (!req.user) throw unauthorized();
      return req.user;
    },
    org(req) {
      if (!req.org) throw new Error('auth.org(req) needs the requireOrgRole() preHandler');
      return req.org;
    },
    async verifyToken(token) {
      const v = await sessions.verify(token);
      return v ? toAuthUser(v) : null;
    },
    isSessionActive: (sessionId) => sessions.isActive(sessionId),
    getOrgRole: (userId, orgId) => identity.getOrgRole(userId, orgId),
    async assertOrgRole(userId, orgId, role = 'member') {
      const actual = await identity.getOrgRole(userId, orgId);
      if (!actual) throw forbidden(sm('notMemberOrganization'));
      if (!roleAtLeast(actual, role)) throw forbidden(sm('requiredRole', { role }));
      return actual;
    },
    async createApiToken(userId, name) {
      const { token, session } = await sessions.create(userId, { client: 'api', name });
      return { token, id: session.id, expiresAt: session.expiresAt };
    },
  };
  return api;
}
