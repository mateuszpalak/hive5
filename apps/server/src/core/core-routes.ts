import type { MeResponse } from '@hive/contracts';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  createApiTokenBodySchema,
  createProjectBodySchema,
  updateMemberRoleBodySchema,
  updateProfileBodySchema,
  updateProjectBodySchema,
  updateSettingsBodySchema,
  serverContractInfo,
  type ApiTokenInfo,
  type OrgMemberResponse,
  type OrgMembersResponse,
  type OrgWithRole,
  type Project,
  type ProjectsResponse,
  type ServerHealth,
  type SupportContact,
} from '@hive/contracts';
import type { AuthApi } from './auth/guards.ts';
import type { SessionStore } from './auth/sessions.ts';
import type { EventBus } from './bus.ts';
import type { Db } from './db.ts';
import { badRequest, conflict, forbidden, notFound } from './errors.ts';
import { slugify, type Identity } from './identity.ts';
import { writeAudit } from './audit.ts';
import type { WsHub } from './ws.ts';

const PROJECT_COLS = 'id, org_id, name, slug, description, settings, created_at, archived_at';
const uuid = z.string().uuid();

export interface CoreRoutesDeps {
  db: Db;
  auth: AuthApi;
  identity: Identity;
  sessions: SessionStore;
  bus: EventBus;
  hub: WsHub;
  version: string;
  /** PLQ-466: public support contact from HIVE_SUPPORT_URL / HIVE_SUPPORT_EMAIL (empty = none) */
  support?: SupportContact;
}

/** Core REST API: /api/health, /api/me, /api/orgs, /api/projects, /api/audit. */
export async function registerCoreRoutes(app: FastifyInstance, deps: CoreRoutesDeps): Promise<void> {
  const { db, auth, identity, sessions, bus, hub } = deps;

  app.get('/api/health', async () => {
    await db`SELECT 1`;
    const support = deps.support?.url || deps.support?.email ? { support: deps.support } : {};
    const health: ServerHealth = { ok: true, version: deps.version, connections: hub.connectionCount, ...serverContractInfo(), ...support };
    return health;
  });

  // ---- me --------------------------------------------------------------------------------------

  app.get('/api/me', { preHandler: auth.requireUser }, async (req): Promise<MeResponse> => {
    const me = await identity.getMe(auth.user(req).id);
    if (!me) throw notFound();
    return me;
  });

  app.patch('/api/me/settings', { preHandler: auth.requireUser }, async (req) => {
    const user = auth.user(req);
    const patch = updateSettingsBodySchema.parse(req.body);
    const settings = await identity.updateSettings(user.id, patch);
    await bus.emit('user.settings.changed', { userId: user.id, settings }, { audience: { users: [user.id] } });
    return { settings };
  });

  app.patch('/api/me/profile', { preHandler: auth.requireUser }, async (req) => {
    const actor = auth.user(req);
    const patch = updateProfileBodySchema.parse(req.body);
    if (Object.keys(patch).length === 0) throw badRequest('Brak zmian');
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
    const { name } = createApiTokenBodySchema.parse(req.body);
    const user = auth.user(req);
    const created = await auth.createApiToken(user.id, name);
    await writeAudit(db, { orgId: null, actor: { kind: 'user', id: user.id }, action: 'token.created', target: created.id, ip: req.ip });
    return created;
  });

  app.delete('/api/me/tokens/:id', { preHandler: auth.requireUser }, async (req) => {
    const id = uuid.parse((req.params as { id: string }).id);
    if (!(await sessions.revokeForUser(auth.user(req).id, id))) throw notFound();
    return { ok: true };
  });

  // ---- orgs ------------------------------------------------------------------------------------

  app.get('/api/orgs', { preHandler: auth.requireUser }, async (req): Promise<{ orgs: OrgWithRole[] }> => ({
    orgs: await identity.listOrgs(auth.user(req).id),
  }));

  app.patch('/api/orgs/:orgId', { preHandler: auth.requireOrgRole('admin') }, async (req) => {
    const { name } = z.object({ name: z.string().trim().min(1).max(120) }).parse(req.body);
    const org = auth.org(req);
    const [row] = await db`UPDATE orgs SET name = ${name} WHERE id = ${org.id} RETURNING id, name, slug, created_at`;
    return { org: row };
  });

  app.get('/api/orgs/:orgId/members', { preHandler: auth.requireOrgRole('member') }, async (req): Promise<OrgMembersResponse> => {
    const members = await identity.listMembers(auth.org(req).id);
    return { members: members.map((m) => ({ ...m, online: hub.isOnline(m.userId) })) };
  });

  app.get('/api/orgs/:orgId/members/:userId', { preHandler: auth.requireOrgRole('member') }, async (req): Promise<OrgMemberResponse> => {
    const userId = uuid.parse((req.params as { userId: string }).userId);
    const [member] = await identity.listMembers(auth.org(req).id, userId);
    if (!member) throw notFound('Ta osoba nie należy do organizacji');
    return { member: { ...member, online: hub.isOnline(member.userId) } };
  });

  app.patch('/api/orgs/:orgId/members/:userId', { preHandler: auth.requireOrgRole('admin') }, async (req) => {
    const org = auth.org(req);
    const actor = auth.user(req);
    const userId = uuid.parse((req.params as { userId: string }).userId);
    const { role } = updateMemberRoleBodySchema.parse(req.body);
    const current = await identity.getOrgRole(userId, org.id);
    if (!current) throw notFound('Użytkownik nie należy do organizacji');
    if ((role === 'owner' || current === 'owner') && org.role !== 'owner') throw forbidden('Tylko właściciel może zmieniać rolę właściciela');
    if (current === 'owner' && role !== 'owner') {
      const [{ count } = { count: 0 }] = await db<{ count: number }[]>`
        SELECT count(*)::int AS count FROM org_members WHERE org_id = ${org.id} AND role = 'owner'`;
      if (count <= 1) throw conflict('Organizacja musi mieć co najmniej jednego właściciela');
    }
    const [member] = await db`
      UPDATE org_members SET role = ${role} WHERE org_id = ${org.id} AND user_id = ${userId}
      RETURNING org_id, user_id, role, joined_at`;
    await writeAudit(db, { orgId: org.id, actor: { kind: 'user', id: actor.id }, action: 'org.member.role', target: userId, data: { role }, ip: req.ip });
    await bus.emit('org.member.updated', { member: member as never }, { audience: { org: org.id } });
    return { member };
  });

  // ---- projects --------------------------------------------------------------------------------

  app.get('/api/projects', { preHandler: auth.requireOrgRole('member') }, async (req): Promise<ProjectsResponse> => {
    const { archived } = z.object({ archived: z.enum(['0', '1']).default('0') }).parse(req.query);
    const org = auth.org(req);
    const projects = await db.unsafe<Project[]>(`SELECT ${PROJECT_COLS} FROM projects WHERE org_id = $1 ${archived === '1' ? '' : 'AND archived_at IS NULL'} ORDER BY name`, [org.id]);
    return { projects };
  });

  app.post('/api/projects', { preHandler: auth.requireOrgRole('admin') }, async (req, reply) => {
    const body = createProjectBodySchema.parse(req.body);
    const org = auth.org(req);
    const user = auth.user(req);
    const slug = body.slug ?? slugify(body.name);
    const rows = await db<Project[]>`
      INSERT INTO projects (org_id, name, slug, description, settings)
      VALUES (${org.id}, ${body.name}, ${slug}, ${body.description}, ${db.json(body.settings as never)})
      ON CONFLICT (org_id, slug) DO NOTHING
      RETURNING id, org_id, name, slug, description, settings, created_at, archived_at`;
    const project = rows[0];
    if (!project) throw conflict(`Projekt o identyfikatorze "${slug}" już istnieje`);
    await writeAudit(db, { orgId: org.id, actor: { kind: 'user', id: user.id }, action: 'project.created', target: project.id, ip: req.ip });
    await bus.emit('project.created', { project }, { audience: { org: org.id } });
    return reply.status(201).send({ project });
  });

  app.get('/api/projects/:id', { preHandler: auth.requireUser }, async (req) => {
    const id = uuid.parse((req.params as { id: string }).id);
    const project = await identity.getProject(id);
    if (!project) throw notFound();
    await auth.assertOrgRole(auth.user(req).id, project.orgId, 'member');
    return { project };
  });

  app.patch('/api/projects/:id', { preHandler: auth.requireUser }, async (req) => {
    const id = uuid.parse((req.params as { id: string }).id);
    const body = updateProjectBodySchema.parse(req.body);
    const existing = await identity.getProject(id);
    if (!existing) throw notFound();
    const user = auth.user(req);
    await auth.assertOrgRole(user.id, existing.orgId, 'admin');
    if (Object.keys(body).length === 0) throw badRequest('Brak zmian');
    const settings = body.settings ? { ...existing.settings, ...body.settings } : existing.settings;
    const [project] = await db<Project[]>`
      UPDATE projects SET
        name = ${body.name ?? existing.name},
        description = ${body.description ?? existing.description},
        settings = ${db.json(settings as never)},
        archived_at = ${body.archived === undefined ? existing.archivedAt : body.archived ? new Date().toISOString() : null}
      WHERE id = ${id}
      RETURNING id, org_id, name, slug, description, settings, created_at, archived_at`;
    await writeAudit(db, { orgId: existing.orgId, actor: { kind: 'user', id: user.id }, action: 'project.updated', target: id, ip: req.ip });
    await bus.emit('project.updated', { project: project! }, { audience: { org: existing.orgId } });
    return { project };
  });

  // ---- audit -----------------------------------------------------------------------------------

  app.get('/api/audit', { preHandler: auth.requireOrgRole('admin') }, async (req) => {
    const { limit } = z.object({ limit: z.coerce.number().int().min(1).max(500).default(100) }).parse(req.query);
    const entries = await db`
      SELECT id, org_id, actor_kind, actor_id, action, target, data, created_at FROM audit_log
      WHERE org_id = ${auth.org(req).id} ORDER BY created_at DESC LIMIT ${limit}`;
    return { entries };
  });
}
