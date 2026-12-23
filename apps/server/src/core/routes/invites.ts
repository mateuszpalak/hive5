import { createOrgInviteBodySchema, type OrgInviteResponse, type OrgInvitesResponse, sm } from '@hive/contracts';
import type { FastifyInstance } from 'fastify';
import { writeAudit } from '../audit.ts';
import { conflict, notFound, parseRequest } from '../errors.ts';
import { routeParams } from '../route-params.ts';
import { idParams, type CoreRoutesDeps } from './deps.ts';

export function registerInviteRoutes(app: FastifyInstance, deps: CoreRoutesDeps): void {
  const { db, auth, invites, bus, serverUrl } = deps;

  const inviteId = (req: { params: unknown }) => routeParams(req, idParams).id;
  const invitesChanged = (orgId: string) => bus.emit('org.invites.changed', { orgId }, { audience: { org: orgId } });

  app.get('/api/orgs/:orgId/invites', { preHandler: auth.requireOrgRole('admin') }, async (req): Promise<OrgInvitesResponse> => ({
    invites: await invites.listPending(auth.org(req).id),
    serverUrl,
  }));

  app.post('/api/orgs/:orgId/invites', { preHandler: auth.requireOrgRole('admin') }, async (req, reply): Promise<OrgInviteResponse> => {
    const org = auth.org(req);
    const actor = auth.user(req);
    const { email, role } = parseRequest(createOrgInviteBodySchema, req.body);
    const result = await invites.create(org.id, email, role, actor.id);
    if ('error' in result) {
      throw conflict(result.error === 'member' ? sm('alreadyOrgMember') : sm('invitePending'));
    }
    await writeAudit(db, { orgId: org.id, actor: { kind: 'user', id: actor.id }, action: 'org.invite.created', target: result.invite.id, data: { email, role }, ip: req.ip });
    await invitesChanged(org.id);
    reply.status(201);
    return { invite: result.invite, serverUrl, inviteToken: result.inviteToken };
  });

  app.post('/api/orgs/:orgId/invites/:id/resend', { preHandler: auth.requireOrgRole('admin') }, async (req): Promise<OrgInviteResponse> => {
    const org = auth.org(req);
    const sent = await invites.resend(org.id, inviteId(req));
    if (!sent) throw notFound(sm('noSuchPendingInvite'));
    const { invite, inviteToken } = sent;
    await writeAudit(db, { orgId: org.id, actor: { kind: 'user', id: auth.user(req).id }, action: 'org.invite.resent', target: invite.id, data: { email: invite.email }, ip: req.ip });
    await invitesChanged(org.id);
    return { invite, serverUrl, inviteToken };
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
}
