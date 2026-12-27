import { createRemoteAgentBodySchema, updateRemoteAgentBodySchema, type CreateRemoteAgentBody, type Id, type JsonObject, type RemoteAgent, errorMessage } from '@hive/contracts';
import { badRequest, conflict, notFound, sm, parseRequest } from '../../../sdk.ts';
import { cardToJson, fetchRemoteCard, normalizeCardUrl, summarizeCard } from '../card.ts';
import * as repo from '../repo.ts';
import type { RemoteDeps } from './deps.ts';
import { classifyError } from './tracker.ts';

export function createRemoteAgentRegistry(deps: Pick<RemoteDeps, 'ctx' | 'running' | 'emitAgent' | 'storeAuth' | 'assertCredentialTransport' | 'fetchFor' | 'uniqueSlug' | 'assertAdmin'>) {
  const { ctx, running, emitAgent, storeAuth, assertCredentialTransport, fetchFor, uniqueSlug, assertAdmin } = deps;

  const api = {
    async list(orgId: Id): Promise<RemoteAgent[]> {
      return (await repo.listRemoteAgents(ctx.db, orgId)).map(repo.toPublic);
    },

    async get(id: Id): Promise<repo.StoredRemoteAgent | null> {
      return repo.getRemoteAgent(ctx.db, id);
    },

    async create(orgId: Id, actingUserId: Id, rawBody: CreateRemoteAgentBody): Promise<RemoteAgent> {
      await assertAdmin(actingUserId, orgId);
      const body = parseRequest(createRemoteAgentBodySchema, rawBody);
      let cardUrl: string;
      try {
        cardUrl = normalizeCardUrl(body.cardUrl);
      } catch (err) {
        throw badRequest(errorMessage(err));
      }
      assertCredentialTransport(body.auth, cardUrl);
      const auth = storeAuth(body.auth);
      let fetched;
      try {
        fetched = await fetchRemoteCard(cardUrl, fetchFor(auth, cardUrl), AbortSignal.timeout(15_000));
      } catch (err) {
        throw badRequest(classifyError(err).message);
      }
      const summary = summarizeCard(fetched.card);
      let slug: string;
      if (body.slug) {
        if (await repo.slugTaken(ctx.db, orgId, body.slug)) throw conflict(sm('remoteAgentAlreadyExists', { slug: body.slug }));
        slug = body.slug;
      } else slug = await uniqueSlug(orgId, body.name ?? summary.name);
      const agent = await repo.insertRemoteAgent(ctx.db, {
        orgId,
        slug,
        name: body.name ?? summary.name,
        cardUrl: fetched.url,
        card: summary,
        cardRaw: cardToJson(fetched.card) as JsonObject,
        auth,
        createdBy: actingUserId,
      });
      await emitAgent(agent, 'created');
      await ctx.audit({ orgId, actor: { kind: 'user', id: actingUserId }, action: 'a2a.remote_agent.created', target: agent.id, data: { name: agent.name, cardUrl: agent.cardUrl } });
      return repo.toPublic(agent);
    },

    async update(id: Id, actingUserId: Id, rawBody: unknown): Promise<RemoteAgent> {
      const existing = await repo.getRemoteAgent(ctx.db, id);
      if (!existing) throw notFound(sm('remoteAgentNotFound'));
      await assertAdmin(actingUserId, existing.orgId);
      const body = parseRequest(updateRemoteAgentBodySchema, rawBody);
      const patch: repo.RemoteAgentPatch = {};
      if (body.name !== undefined) patch.name = body.name;
      if (body.enabled !== undefined) patch.enabled = body.enabled;
      if (body.auth) {
        assertCredentialTransport(body.auth, existing.cardUrl);
        patch.auth = storeAuth(body.auth, existing.storedAuth);
      }
      const updated = await repo.updateRemoteAgent(ctx.db, id, patch);
      if (!updated) throw notFound(sm('remoteAgentNotFound'));
      await emitAgent(updated, 'updated');
      await ctx.audit({ orgId: updated.orgId, actor: { kind: 'user', id: actingUserId }, action: 'a2a.remote_agent.updated', target: id, data: { fields: Object.keys(body) } });
      return body.auth ? api.refresh(id, actingUserId) : repo.toPublic(updated);
    },

    async remove(id: Id, actingUserId: Id): Promise<void> {
      const existing = await repo.getRemoteAgent(ctx.db, id);
      if (!existing) throw notFound(sm('remoteAgentNotFound'));
      await assertAdmin(actingUserId, existing.orgId);
      for (const [taskId, ctl] of running) {
        const t = await repo.getRemoteTask(ctx.db, taskId);
        if (t?.remoteAgentId === id) ctl.abort(new Error('The remote agent was deleted'));
      }
      await repo.deleteRemoteAgent(ctx.db, id);
      await emitAgent(existing, 'deleted');
      await ctx.audit({ orgId: existing.orgId, actor: { kind: 'user', id: actingUserId }, action: 'a2a.remote_agent.deleted', target: id, data: { name: existing.name } });
    },

    async refresh(id: Id, actingUserId: Id): Promise<RemoteAgent> {
      const existing = await repo.getRemoteAgent(ctx.db, id);
      if (!existing) throw notFound(sm('remoteAgentNotFound'));
      await ctx.auth.assertOrgRole(actingUserId, existing.orgId);
      let updated: repo.StoredRemoteAgent | null;
      try {
        const fetched = await fetchRemoteCard(existing.cardUrl, fetchFor(existing.storedAuth, existing.cardUrl), AbortSignal.timeout(15_000));
        updated = await repo.updateRemoteAgent(ctx.db, id, {
          card: summarizeCard(fetched.card),
          cardRaw: cardToJson(fetched.card) as JsonObject,
          cardUrl: fetched.url,
          status: 'ok',
          statusMessage: null,
          checked: true,
        });
      } catch (err) {
        const { status, message } = classifyError(err);
        ctx.log.warn({ err, remoteAgentId: id }, 'a2a remote card refresh failed');
        updated = await repo.updateRemoteAgent(ctx.db, id, { status: status ?? 'unreachable', statusMessage: message, checked: true });
      }
      if (!updated) throw notFound(sm('remoteAgentNotFound'));
      await emitAgent(updated, 'updated');
      return repo.toPublic(updated);
    },
  };
  return api;
}
