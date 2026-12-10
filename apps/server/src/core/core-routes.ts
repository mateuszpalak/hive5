import type { MeResponse } from '@hive/contracts';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import {
  createApiTokenBodySchema,
  createOrgInviteBodySchema,
  createProjectBodySchema,
  createProjectRepoBodySchema,
  updateMemberRoleBodySchema,
  updateProfileBodySchema,
  updateProjectBodySchema,
  updateProjectRepoBodySchema,
  updateSettingsBodySchema,
  pinnedAgentsSchema,
  compareReleaseVersions,
  lastSeenReleaseOf,
  releaseVersionSchema,
  onboardingFlowSchema,
  serverContractInfo,
  type ApiTokenInfo,
  type OrgInviteResponse,
  type OrgInvitesResponse,
  type OrgMemberResponse,
  type OrgMembersResponse,
  type OrgWithRole,
  type Project,
  type ProjectReposResponse,
  type ProjectsResponse,
  type ServerHealth,
  type SupportContact,
  sm,
} from '@hive/contracts';
import type { AuthApi } from './auth/guards.ts';
import type { SessionStore } from './auth/sessions.ts';
import type { EventBus } from './bus.ts';
import type { Db } from './db.ts';
import { badRequest, conflict, forbidden, HttpError, notFound, projectArchived } from './errors.ts';
import { slugify, type Identity } from './identity.ts';
import type { OrgInvites } from './invites.ts';
import { writeAudit } from './audit.ts';
import { ProjectRepos, type RepoChange } from './project-repos.ts';
import type { ProjectDeletion } from './project-deletion.ts';
import type { WsHub } from './ws.ts';

const PROJECT_COLS = 'id, org_id, name, slug, description, settings, created_at, archived_at';
const uuid = z.string().uuid();
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const WRITE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

export interface CoreRoutesDeps {
  db: Db;
  auth: AuthApi;
  identity: Identity;
  /** PLQ-477: org invites */
  invites: OrgInvites;
  sessions: SessionStore;
  bus: EventBus;
  hub: WsHub;
  version: string;
  /** HIVE_BASE_URL: the address invited people connect to */
  serverUrl: string;
  /** PLQ-466: public support contact from HIVE_SUPPORT_URL / HIVE_SUPPORT_EMAIL (empty = none) */
  support?: SupportContact;
  /** PLQ-631 (D89): the modules' parts of deleting a project */
  projectDeletion?: ProjectDeletion;
}

/** Core REST API: /api/health, /api/me, /api/orgs (members, invites), /api/projects, /api/audit. */
export async function registerCoreRoutes(app: FastifyInstance, deps: CoreRoutesDeps): Promise<void> {
  const { db, auth, identity, invites, sessions, bus, hub, serverUrl } = deps;
  const projectRepos = new ProjectRepos(db);

  /**
   * PLQ-631 (D89): an archived project is read-only. Every write to a project-scoped route (a
   * `:projectId` path parameter in any module, the core `/api/projects/:id/...` sub-resources) is
   * refused with 409 `project_archived`; reads stay allowed. Archiving, restoring and deleting the
   * project itself (`/api/projects/:id`) are not sub-resources. Only for members of the project's
   * org: anyone else gets the route's own answer.
   */
  app.addHook('preHandler', async (req) => {
    if (!WRITE_METHODS.has(req.method) || !req.user) return;
    const params = (req.params ?? {}) as Record<string, unknown>;
    const route = req.routeOptions.url ?? '';
    const raw = params['projectId'] ?? (route.startsWith('/api/projects/:id/') ? params['id'] : undefined);
    if (typeof raw !== 'string' || !UUID_RE.test(raw)) return;
    const project = await identity.getProject(raw);
    if (!project?.archivedAt) return;
    if (!(await identity.getOrgRole(req.user.id, project.orgId))) return;
    throw projectArchived();
  });
  /** a repository change also changes the project (legacy settings mirror) */
  const announceRepos = async (change: RepoChange) => {
    await bus.emit('project.updated', { project: change.project }, { audience: { org: change.project.orgId } });
    await bus.emit('project.repos.updated', { orgId: change.project.orgId, projectId: change.project.id, repos: change.repos }, { audience: { org: change.project.orgId } });
  };

  app.get('/api/health', async () => {
    await db`SELECT 1`;
    const support = deps.support?.url || deps.support?.email ? { support: deps.support } : {};
    const health: ServerHealth = { ok: true, version: deps.version, connections: hub.connectionCount, ...serverContractInfo(), ...support };
    return health;
  });

  app.get('/api/me', { preHandler: auth.requireUser }, async (req): Promise<MeResponse> => {
    const me = await identity.getMe(auth.user(req).id);
    if (!me) throw notFound();
    return me;
  });

  app.patch('/api/me/settings', { preHandler: auth.requireUser }, async (req) => {
    const user = auth.user(req);
    const patch = updateSettingsBodySchema.parse(req.body);
    // D71: the pinned agents of the chat sidebar (org id → agent ids); a malformed value is refused, null removes it
    if (patch['pinnedAgents'] != null) pinnedAgentsSchema.parse(patch['pinnedAgents']);
    // D77: the newest version whose "What's new" this person saw: a semver that only moves forward,
    // so an older build (another device, a browser tab not yet reloaded) cannot bring the notes back
    if (patch['lastSeenRelease'] !== undefined) {
      if (patch['lastSeenRelease'] === null) delete patch['lastSeenRelease'];
      else {
        const next = releaseVersionSchema.parse(patch['lastSeenRelease']);
        const stored = lastSeenReleaseOf(await identity.getSettings(user.id));
        if (stored && compareReleaseVersions(stored, next) >= 0) delete patch['lastSeenRelease'];
      }
    }
    // D76: the first-run onboarding state; a malformed value is refused, null removes it
    if (patch['onboardingFlow'] != null) onboardingFlowSchema.parse(patch['onboardingFlow']);
    const settings = await identity.updateSettings(user.id, patch);
    await bus.emit('user.settings.changed', { userId: user.id, settings }, { audience: { users: [user.id] } });
    return { settings };
  });

  app.patch('/api/me/profile', { preHandler: auth.requireUser }, async (req) => {
    const actor = auth.user(req);
    const patch = updateProfileBodySchema.parse(req.body);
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
    if (!member) throw notFound(sm('personNotMemberOrganization'));
    return { member: { ...member, online: hub.isOnline(member.userId) } };
  });

  app.patch('/api/orgs/:orgId/members/:userId', { preHandler: auth.requireOrgRole('admin') }, async (req) => {
    const org = auth.org(req);
    const actor = auth.user(req);
    const userId = uuid.parse((req.params as { userId: string }).userId);
    const { role } = updateMemberRoleBodySchema.parse(req.body);
    const current = await identity.getOrgRole(userId, org.id);
    if (!current) throw notFound(sm('userNotMemberOrganization'));
    if ((role === 'owner' || current === 'owner') && org.role !== 'owner') throw forbidden(sm('onlyOwnerChangeOwnerRole'));
    if (current === 'owner' && role !== 'owner') {
      const [{ count } = { count: 0 }] = await db<{ count: number }[]>`
        SELECT count(*)::int AS count FROM org_members WHERE org_id = ${org.id} AND role = 'owner'`;
      if (count <= 1) throw conflict(sm('organizationMustLeastOneOwner'));
    }
    const [member] = await db`
      UPDATE org_members SET role = ${role} WHERE org_id = ${org.id} AND user_id = ${userId}
      RETURNING org_id, user_id, role, joined_at`;
    await writeAudit(db, { orgId: org.id, actor: { kind: 'user', id: actor.id }, action: 'org.member.role', target: userId, data: { role }, ip: req.ip });
    await bus.emit('org.member.updated', { member: member as never }, { audience: { org: org.id } });
    return { member };
  });

  // PLQ-477: remove a person from the org. Admins remove members and admins; an owner only by an
  // owner, never the last one. Nobody removes themselves here. Without another org their sessions end.
  app.delete('/api/orgs/:orgId/members/:userId', { preHandler: auth.requireOrgRole('admin') }, async (req) => {
    const org = auth.org(req);
    const actor = auth.user(req);
    const userId = uuid.parse((req.params as { userId: string }).userId);
    if (userId === actor.id) throw badRequest(sm('cannotRemoveYourselfOrganization'));
    const current = await identity.getOrgRole(userId, org.id);
    if (!current) throw notFound(sm('userNotMemberOrganization'));
    if (current === 'owner') {
      if (org.role !== 'owner') throw forbidden(sm('onlyOwnerRemoveOwner'));
      const [{ count } = { count: 0 }] = await db<{ count: number }[]>`
        SELECT count(*)::int AS count FROM org_members WHERE org_id = ${org.id} AND role = 'owner'`;
      if (count <= 1) throw conflict(sm('organizationMustLeastOneOwner'));
    }
    const removed = await identity.removeMember(org.id, userId, actor.id);
    if (!removed) throw notFound(sm('userNotMemberOrganization'));
    // open WebSocket connections of that person stop receiving this org's events right away
    await hub.refreshUser(userId);
    await writeAudit(db, { orgId: org.id, actor: { kind: 'user', id: actor.id }, action: 'org.member.removed', target: userId, data: { role: current }, ip: req.ip });
    await bus.emit('org.member.removed', { orgId: org.id, userId }, { audience: [{ org: org.id }, { users: [userId] }] });
    if (removed.remainingOrgs === 0) await sessions.revokeAllForUser(userId);
    return { ok: true };
  });

  const inviteId = (req: { params: unknown }) => uuid.parse((req.params as { id: string }).id);
  const invitesChanged = (orgId: string) => bus.emit('org.invites.changed', { orgId }, { audience: { org: orgId } });

  app.get('/api/orgs/:orgId/invites', { preHandler: auth.requireOrgRole('admin') }, async (req): Promise<OrgInvitesResponse> => ({
    invites: await invites.listPending(auth.org(req).id),
    serverUrl,
  }));

  app.post('/api/orgs/:orgId/invites', { preHandler: auth.requireOrgRole('admin') }, async (req, reply): Promise<OrgInviteResponse> => {
    const org = auth.org(req);
    const actor = auth.user(req);
    const { email, role } = createOrgInviteBodySchema.parse(req.body);
    const result = await invites.create(org.id, email, role, actor.id);
    if ('error' in result) {
      throw conflict(result.error === 'member' ? sm('alreadyOrgMember') : sm('invitePending'));
    }
    await writeAudit(db, { orgId: org.id, actor: { kind: 'user', id: actor.id }, action: 'org.invite.created', target: result.invite.id, data: { email, role }, ip: req.ip });
    await invitesChanged(org.id);
    reply.status(201);
    return { invite: result.invite, serverUrl };
  });

  app.post('/api/orgs/:orgId/invites/:id/resend', { preHandler: auth.requireOrgRole('admin') }, async (req): Promise<OrgInviteResponse> => {
    const org = auth.org(req);
    const invite = await invites.resend(org.id, inviteId(req));
    if (!invite) throw notFound(sm('noSuchPendingInvite'));
    await writeAudit(db, { orgId: org.id, actor: { kind: 'user', id: auth.user(req).id }, action: 'org.invite.resent', target: invite.id, data: { email: invite.email }, ip: req.ip });
    await invitesChanged(org.id);
    return { invite, serverUrl };
  });

  app.delete('/api/orgs/:orgId/invites/:id', { preHandler: auth.requireOrgRole('admin') }, async (req) => {
    const org = auth.org(req);
    const actor = auth.user(req);
    const invite = await invites.revoke(org.id, inviteId(req), actor.id);
    if (!invite) throw notFound(sm('noSuchPendingInvite'));
    await writeAudit(db, { orgId: org.id, actor: { kind: 'user', id: actor.id }, action: 'org.invite.revoked', target: invite.id, data: { email: invite.email }, ip: req.ip });
    await invitesChanged(org.id);
    return { ok: true };
  });

  app.get('/api/projects', { preHandler: auth.requireOrgRole('member') }, async (req): Promise<ProjectsResponse> => {
    const { archived } = z.object({ archived: z.enum(['0', '1']).default('0') }).parse(req.query);
    const org = auth.org(req);
    const projects = await db.unsafe<Project[]>(`SELECT ${PROJECT_COLS} FROM projects WHERE org_id = $1 ${archived === '1' ? '' : 'AND archived_at IS NULL'} ORDER BY name`, [org.id]);
    return { projects };
  });

  // D76: every member may create a project (the onboarding's project step); only admins give it a
  // repository or other settings (repositories stay admin-only, like the repository routes below)
  app.post('/api/projects', { preHandler: auth.requireOrgRole('member') }, async (req, reply) => {
    const body = createProjectBodySchema.parse(req.body);
    const org = auth.org(req);
    const user = auth.user(req);
    if (org.role === 'member' && Object.keys(body.settings).length > 0) throw forbidden(sm('onlyAdminProjectRepository'));
    const slug = body.slug ?? slugify(body.name);
    const created = await db.begin(async (tx) => {
      const rows = await tx<Project[]>`
        INSERT INTO projects (org_id, name, slug, description, settings)
        VALUES (${org.id}, ${body.name}, ${slug}, ${body.description}, ${tx.json(body.settings as never)})
        ON CONFLICT (org_id, slug) DO NOTHING
        RETURNING id, org_id, name, slug, description, settings, created_at, archived_at`;
      const inserted = rows[0];
      if (!inserted) return null;
      // PLQ-451: repository keys in the settings become the project's primary repository
      const change = await projectRepos.syncFromSettings(tx, inserted, body.settings);
      return { project: change?.project ?? inserted, change };
    });
    if (!created) throw conflict(sm('projectIdentifierAlreadyExists', { slug }));
    const { project } = created;
    await writeAudit(db, { orgId: org.id, actor: { kind: 'user', id: user.id }, action: 'project.created', target: project.id, ip: req.ip });
    await bus.emit('project.created', { project, createdBy: user.id }, { audience: { org: org.id } });
    if (created.change) await bus.emit('project.repos.updated', { orgId: org.id, projectId: project.id, repos: created.change.repos }, { audience: { org: org.id } });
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
    if (Object.keys(body).length === 0) throw badRequest(sm('noChanges'));
    const settings = body.settings ? { ...existing.settings, ...body.settings } : existing.settings;
    const { project, change } = await db.begin(async (tx) => {
      const [row] = await tx<Project[]>`
        UPDATE projects SET
          name = ${body.name ?? existing.name},
          description = ${body.description ?? existing.description},
          settings = ${tx.json(settings as never)},
          archived_at = ${body.archived === undefined ? existing.archivedAt : body.archived ? new Date().toISOString() : null}
        WHERE id = ${id}
        RETURNING id, org_id, name, slug, description, settings, created_at, archived_at`;
      // PLQ-451: legacy repository keys (API clients from before project repositories) update the primary repository
      const synced = body.settings ? await projectRepos.syncFromSettings(tx, row!, body.settings) : null;
      return { project: synced?.project ?? row!, change: synced };
    });
    await writeAudit(db, { orgId: existing.orgId, actor: { kind: 'user', id: user.id }, action: 'project.updated', target: id, ip: req.ip });
    await bus.emit('project.updated', { project }, { audience: { org: existing.orgId } });
    if (change) await bus.emit('project.repos.updated', { orgId: existing.orgId, projectId: id, repos: change.repos }, { audience: { org: existing.orgId } });
    return { project };
  });

  /**
   * PLQ-631 (D89): delete an archived project for good (admins). Each module removes or unlinks its
   * own data in the same transaction (`ctx.onProjectDelete`): tasks, knowledge documents, the code
   * index and rules go; channels, workflows, runs and automations stay without the project; usage
   * and cost stay. Clones and worktrees on disk are removed after the commit. Audited without content.
   */
  app.delete('/api/projects/:id', { preHandler: auth.requireUser }, async (req) => {
    const id = uuid.parse((req.params as { id: string }).id);
    const existing = await identity.getProject(id);
    if (!existing) throw notFound();
    const user = auth.user(req);
    await auth.assertOrgRole(user.id, existing.orgId, 'admin');
    const notArchived = () => new HttpError(409, 'project_not_archived', sm('projectNotArchived'));
    if (!existing.archivedAt) throw notArchived();
    const afterCommit = await db.begin(async (tx) => {
      const [locked] = await tx<{ archivedAt: string | null }[]>`SELECT archived_at FROM projects WHERE id = ${id} FOR UPDATE`;
      if (!locked) throw notFound();
      if (!locked.archivedAt) throw notArchived();
      const after = deps.projectDeletion ? await deps.projectDeletion.run(tx, existing) : null;
      await tx`DELETE FROM projects WHERE id = ${id}`;
      return after;
    });
    await writeAudit(db, { orgId: existing.orgId, actor: { kind: 'user', id: user.id }, action: 'project.deleted', target: id, ip: req.ip });
    await bus.emit('project.deleted', { orgId: existing.orgId, projectId: id }, { audience: { org: existing.orgId } });
    if (afterCommit) await afterCommit();
    return { ok: true };
  });

  /** the project of a repository route, after the caller's role check */
  const projectFor = async (req: { params: unknown }, userId: string, role: 'member' | 'admin'): Promise<Project> => {
    const id = uuid.parse((req.params as { id: string }).id);
    const project = await identity.getProject(id);
    if (!project) throw notFound();
    await auth.assertOrgRole(userId, project.orgId, role);
    return project;
  };

  app.get('/api/repos', { preHandler: auth.requireOrgRole('member') }, async (req): Promise<ProjectReposResponse> => {
    return { repos: await identity.listOrgRepos(auth.org(req).id) };
  });

  app.get('/api/projects/:id/repos', { preHandler: auth.requireUser }, async (req): Promise<ProjectReposResponse> => {
    const project = await projectFor(req, auth.user(req).id, 'member');
    return { repos: await identity.listProjectRepos(project.id) };
  });

  app.post('/api/projects/:id/repos', { preHandler: auth.requireUser }, async (req, reply) => {
    const user = auth.user(req);
    const project = await projectFor(req, user.id, 'admin');
    const body = createProjectRepoBodySchema.parse(req.body);
    const change = await projectRepos.create(project, body);
    await writeAudit(db, {
      orgId: project.orgId,
      actor: { kind: 'user', id: user.id },
      action: 'project.repo.created',
      target: change.repo.id,
      data: { projectId: project.id, slug: change.repo.slug },
      ip: req.ip,
    });
    await announceRepos(change);
    return reply.status(201).send({ repo: change.repo, repos: change.repos });
  });

  app.patch('/api/projects/:id/repos/:repoId', { preHandler: auth.requireUser }, async (req) => {
    const user = auth.user(req);
    const project = await projectFor(req, user.id, 'admin');
    const repoId = uuid.parse((req.params as { repoId: string }).repoId);
    const body = updateProjectRepoBodySchema.parse(req.body);
    const change = await projectRepos.update(project, repoId, body);
    await writeAudit(db, {
      orgId: project.orgId,
      actor: { kind: 'user', id: user.id },
      action: 'project.repo.updated',
      target: repoId,
      data: { projectId: project.id, keys: Object.keys(body) },
      ip: req.ip,
    });
    await announceRepos(change);
    return { repo: change.repo, repos: change.repos };
  });

  app.delete('/api/projects/:id/repos/:repoId', { preHandler: auth.requireUser }, async (req) => {
    const user = auth.user(req);
    const project = await projectFor(req, user.id, 'admin');
    const repoId = uuid.parse((req.params as { repoId: string }).repoId);
    const change = await projectRepos.remove(project, repoId);
    await writeAudit(db, {
      orgId: project.orgId,
      actor: { kind: 'user', id: user.id },
      action: 'project.repo.deleted',
      target: repoId,
      data: { projectId: project.id, slug: change.repo.slug },
      ip: req.ip,
    });
    await announceRepos(change);
    return { repos: change.repos };
  });

  app.get('/api/audit', { preHandler: auth.requireOrgRole('admin') }, async (req) => {
    const { limit } = z.object({ limit: z.coerce.number().int().min(1).max(500).default(100) }).parse(req.query);
    const entries = await db`
      SELECT id, org_id, actor_kind, actor_id, action, target, data, created_at FROM audit_log
      WHERE org_id = ${auth.org(req).id} ORDER BY created_at DESC LIMIT ${limit}`;
    return { entries };
  });
}
