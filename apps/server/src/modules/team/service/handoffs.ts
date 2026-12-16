import { createHandoffBodySchema, decideHandoffBodySchema, type Handoff, type Id } from '@hive/contracts';
import { badRequest, conflict, forbidden, notFound, sm, parseRequest } from '../../../sdk.ts';
import * as repo from '../repo.ts';
import type { TeamDeps } from './deps.ts';
import { autoAccepts, handoffRequestMessage } from './policy.ts';
import type { HandoffSourceInput } from './source.ts';
import type { createHandoffStarter } from './start.ts';

type HandoffRequestDeps = Pick<TeamDeps, 'ctx' | 'db' | 'assertModuleOn' | 'view' | 'notify' | 'dm' | 'emit' | 'latest'> & {
  resolveSource(orgId: Id, requesterId: Id, body: ReturnType<typeof createHandoffBodySchema.parse>): Promise<HandoffSourceInput>;
  accept: ReturnType<typeof createHandoffStarter>['accept'];
};

export function createHandoffRequests(deps: HandoffRequestDeps) {
  const { ctx, db, assertModuleOn, view, notify, dm, emit, latest, resolveSource, accept } = deps;

  return {
    async list(orgId: Id, userId: Id, box: 'incoming' | 'outgoing' | 'all', statuses?: Handoff['status'][]): Promise<Handoff[]> {
      const rows = await repo.listHandoffs(db, { orgId, userId, box, ...(statuses ? { statuses } : {}) });
      return Promise.all(rows.map(view));
    },

    async get(id: Id, viewerId: Id): Promise<Handoff> {
      const row = await repo.getHandoff(db, id);
      if (!row || (row.requesterId !== viewerId && row.executorId !== viewerId)) throw notFound(sm('requestNotFound'));
      return view(row);
    },

    async create(orgId: Id, requesterId: Id, raw: unknown): Promise<Handoff> {
      await assertModuleOn(orgId);
      const body = parseRequest(createHandoffBodySchema, raw);
      if (body.executorId === requesterId) throw badRequest(sm('cannotHandWorkOffYourself'));
      if (!(await ctx.auth.getOrgRole(body.executorId, orgId))) throw badRequest(sm('personNotMemberOrganization'));
      const executorSettings = await repo.getSettings(db, orgId, body.executorId);
      if (!executorSettings.acceptsRequests) throw badRequest(sm('personDoesNotAcceptRequestsSettings'));
      const resolved = await resolveSource(orgId, requesterId, body);
      if (resolved.agentId) {
        const agent = await ctx.services.optional('agents')?.getAgent(resolved.agentId);
        if (!agent || agent.orgId !== orgId) throw notFound(sm('agentNotFound'));
      }
      const row = await repo.insertHandoff(db, {
        orgId,
        requesterId,
        executorId: body.executorId,
        agentId: resolved.agentId,
        prompt: resolved.prompt,
        context: resolved.context,
        source: resolved.source,
        estimate: body.estimate ?? '',
        maxTurns: body.maxTurns ?? null,
        maxMinutes: body.maxMinutes ?? null,
      });
      await ctx.audit({
        orgId,
        actor: { kind: 'user', id: requesterId },
        action: 'team.handoff.requested',
        target: row.id,
        data: { executorId: body.executorId, source: resolved.source.kind, agentId: resolved.agentId },
      });
      const executorLimits = (await latest([body.executorId])).get(body.executorId) ?? null;
      if (autoAccepts(executorSettings, requesterId, executorLimits)) {
        const maxTurns = [row.maxTurns, executorSettings.autoAcceptMaxTurns].filter((x): x is number => typeof x === 'number');
        try {
          return await accept(row, { runnerTarget: executorSettings.defaultRunner, maxTurns: maxTurns.length ? Math.min(...maxTurns) : null, auto: true, actor: body.executorId });
        } catch (err) {
          ctx.log.warn({ err, handoffId: row.id }, 'auto-accepting a handoff failed');
          return view((await repo.getHandoff(db, row.id)) ?? row);
        }
      }
      const h = await emit(row);
      await notify(body.executorId, {
        kind: 'approval',
        title: sm('notify.handoffAsk', { name: h.requesterName }),
        body: [h.source.title, h.estimate].filter(Boolean).join(' · '),
        link: `/team?handoff=${h.id}`,
      });
      const request = { title: h.source.title, agent: h.agentName, scope: h.estimate, url: `/team?handoff=${h.id}` };
      await dm(orgId, requesterId, body.executorId, handoffRequestMessage(request), handoffRequestMessage(request, true));
      return h;
    },

    async decide(id: Id, executorId: Id, raw: unknown): Promise<Handoff> {
      const body = parseRequest(decideHandoffBodySchema, raw);
      const row = await repo.getHandoff(db, id);
      if (!row || (row.executorId !== executorId && row.requesterId !== executorId)) throw notFound(sm('requestNotFound'));
      if (row.executorId !== executorId) throw forbidden(sm('requestDecidedPersonWhoShouldRun'));
      await assertModuleOn(row.orgId);
      if (row.status !== 'pending') throw conflict(sm('requestAlreadyDecided'));
      if (new Date(row.expiresAt).getTime() < Date.now()) throw conflict(sm('requestExpired'));
      if (body.decision === 'reject') {
        const rejected = await repo.transition(db, id, ['pending'], 'rejected', { comment: body.comment ?? null, decided: true, finished: true });
        if (!rejected) throw conflict(sm('requestAlreadyDecided'));
        await ctx.audit({ orgId: row.orgId, actor: { kind: 'user', id: executorId }, action: 'team.handoff.rejected', target: id, data: { comment: body.comment ?? null } });
        const h = await emit(rejected);
        await notify(row.requesterId, { title: sm('notify.handoffRejected', { name: h.executorName }), body: body.comment || h.source.title, link: `/team?handoff=${id}` });
        return h;
      }
      const settings = await repo.getSettings(db, row.orgId, executorId);
      const maxTurns = body.maxTurns !== undefined ? body.maxTurns : row.maxTurns;
      return accept(row, { runnerTarget: body.runnerTarget ?? settings.defaultRunner, maxTurns, auto: false, actor: executorId });
    },

    async cancel(id: Id, userId: Id): Promise<Handoff> {
      const row = await repo.getHandoff(db, id);
      if (!row || (row.requesterId !== userId && row.executorId !== userId)) throw notFound(sm('requestNotFound'));
      if (row.status === 'running' && row.runId) {
        await ctx.services.optional('agents')?.cancelRun(row.runId, userId === row.executorId ? 'The executor stopped the work' : 'The requester cancelled the request');
        return view((await repo.getHandoff(db, id)) ?? row);
      }
      if (row.requesterId !== userId) throw forbidden(sm('pendingRequestCancelledRequester'));
      const cancelled = await repo.transition(db, id, ['pending'], 'cancelled', { finished: true });
      if (!cancelled) throw conflict(sm('requestNoLongerCancelled'));
      await ctx.audit({ orgId: row.orgId, actor: { kind: 'user', id: userId }, action: 'team.handoff.cancelled', target: id });
      return emit(cancelled);
    },
  };
}
