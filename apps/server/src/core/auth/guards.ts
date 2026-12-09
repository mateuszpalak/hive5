import type { FastifyReply, FastifyRequest, preHandlerAsyncHookHandler } from 'fastify';
import { ORG_HEADER, SESSION_COOKIE, roleAtLeast, type Id, type OrgRole, type SessionClient, sm } from '@hive/contracts';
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
    /** set by the auth hook when a valid cookie / bearer token is present */
    user: AuthUser | null;
    /** set by requireOrgRole() */
    org: OrgContext | null;
  }
}

/** Extract a session token: Authorization: Bearer, then cookie, then (WS only) ?token=. */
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

/**
 * Auth API available to modules as `ctx.auth`.
 *
 *   app.get('/things', { preHandler: ctx.auth.requireUser }, async (req) => { const user = ctx.auth.user(req) … })
 *   app.post('/things', { preHandler: ctx.auth.requireOrgRole('admin') }, async (req) => { const org = ctx.auth.org(req) … })
 */
export interface AuthApi {
  /** preHandler: 401 unless authenticated */
  requireUser: preHandlerAsyncHookHandler;
  /**
   * preHandler: resolves the current org (route param `orgId`, header `x-hive-org`, query `orgId`,
   * else the user's first org) and requires at least `role` there. Sets `req.org`.
   */
  requireOrgRole(role?: OrgRole): preHandlerAsyncHookHandler;
  /** authenticated user or throws 401 */
  user(req: FastifyRequest): AuthUser;
  /** org resolved by requireOrgRole or throws */
  org(req: FastifyRequest): OrgContext;
  /** validate a raw token (MCP, webhooks with user tokens, WS) */
  verifyToken(token: string): Promise<AuthUser | null>;
  /** membership role or null */
  getOrgRole(userId: Id, orgId: Id): Promise<OrgRole | null>;
  /** throws 403 unless the user has at least `role` in the org */
  assertOrgRole(userId: Id, orgId: Id, role?: OrgRole): Promise<OrgRole>;
  /** personal API token (e.g. for the MCP endpoint); returned once */
  createApiToken(userId: Id, name: string): Promise<{ token: string; id: Id; expiresAt: string }>;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * The org a request is about: route param `orgId`, header `x-hive-org`, query `orgId`, else the
 * user's first org. Null when there is none or the candidate is not a uuid. Membership is not
 * checked here (`requireOrgRole` does that; the module guard of PLQ-636 uses it too).
 */
export async function resolveRequestOrgId(req: FastifyRequest, userId: Id, identity: Identity): Promise<Id | null> {
  const params = (req.params ?? {}) as Record<string, unknown>;
  const query = (req.query ?? {}) as Record<string, unknown>;
  const header = req.headers[ORG_HEADER];
  const candidate = (typeof params['orgId'] === 'string' && params['orgId']) || (typeof header === 'string' && header) || (typeof query['orgId'] === 'string' && query['orgId']) || null;
  const orgId = candidate ?? (await identity.listOrgs(userId))[0]?.id ?? null;
  return orgId && UUID_RE.test(orgId) ? orgId : null;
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
