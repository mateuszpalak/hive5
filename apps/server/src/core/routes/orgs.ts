import { updateMemberRoleBodySchema, type OrgMemberResponse, type OrgMembersResponse, type OrgWithRole, sm } from '@hive/contracts';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { writeAudit } from '../audit.ts';
import { badRequest, conflict, forbidden, notFound, parseRequest } from '../errors.ts';
import { routeParams } from '../route-params.ts';
import { uuid, type CoreRoutesDeps } from './deps.ts';

const userIdParams = z.object({ userId: uuid });

export function registerOrgRoutes(app: FastifyInstance, deps: CoreRoutesDeps): void {
  const { db, auth, identity, sessions, bus, hub } = deps;

  app.get('/api/orgs', { preHandler: auth.requireUser }, async (req): Promise<{ orgs: OrgWithRole[] }> => ({
    orgs: await identity.listOrgs(auth.user(req).id),
  }));

  app.patch('/api/orgs/:orgId', { preHandler: auth.requireOrgRole('admin') }, async (req) => {
    const { name } = parseRequest(z.object({ name: z.string().trim().min(1).max(120) }), req.body);
    const org = auth.org(req);
    const [row] = await db`UPDATE orgs SET name = ${name} WHERE id = ${org.id} RETURNING id, name, slug, created_at`;
    return { org: row };
  });

  app.get('/api/orgs/:orgId/members', { preHandler: auth.requireOrgRole('member') }, async (req): Promise<OrgMembersResponse> => {
    const members = await identity.listMembers(auth.org(req).id);
    return { members: members.map((m) => ({ ...m, online: hub.isOnline(m.userId) })) };
  });

  app.get('/api/orgs/:orgId/members/:userId', { preHandler: auth.requireOrgRole('member') }, async (req): Promise<OrgMemberResponse> => {
    const { userId } = routeParams(req, userIdParams);
    const [member] = await identity.listMembers(auth.org(req).id, userId);
    if (!member) throw notFound(sm('personNotMemberOrganization'));
    return { member: { ...member, online: hub.isOnline(member.userId) } };
  });

  app.patch('/api/orgs/:orgId/members/:userId', { preHandler: auth.requireOrgRole('admin') }, async (req) => {
    const org = auth.org(req);
    const actor = auth.user(req);
    const { userId } = routeParams(req, userIdParams);
    const { role } = parseRequest(updateMemberRoleBodySchema, req.body);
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

  app.delete('/api/orgs/:orgId/members/:userId', { preHandler: auth.requireOrgRole('admin') }, async (req) => {
    const org = auth.org(req);
    const actor = auth.user(req);
    const { userId } = routeParams(req, userIdParams);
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
    await hub.revalidateTopics(userId);
    await hub.refreshUser(userId);
    await bus.lookupsInFlightSettled();
    await writeAudit(db, { orgId: org.id, actor: { kind: 'user', id: actor.id }, action: 'org.member.removed', target: userId, data: { role: current }, ip: req.ip });
    await bus.emit('org.member.removed', { orgId: org.id, userId }, { audience: [{ org: org.id }, { users: [userId] }] });
    if (removed.remainingOrgs === 0) await sessions.revokeAllForUser(userId);
    return { ok: true };
  });
}
