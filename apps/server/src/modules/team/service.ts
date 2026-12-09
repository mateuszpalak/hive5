import { randomUUID } from 'node:crypto';
import {
  createHandoffBodySchema,
  DEFAULT_TEAM_SETTINGS,
  decideHandoffBodySchema,
  parseRunnerTarget,
  payerBlockReason,
  teamSettingsBodySchema,
  type AgentRunContext,
  type Handoff,
  type HandoffSource,
  type Id,
  type JsonObject,
  type ProviderLimits,
  type TeamLimitsResponse,
  type TeamMemberLimits,
  type TeamService,
  type TeamSettings,
} from '@hive/contracts';
import type { ModuleContext, Localizable, ServerMessage } from '../../sdk.ts';
import { badRequest, conflict, forbidden, HttpError, notFound, sm, renderLocalizable, renderServerMessage } from '../../sdk.ts';
import * as repo from './repo.ts';

/** link of a chat handoff: the conversation, on its DM tab when there is one (PLQ-407) */
function chatLink(channelId: Id, conversationId: Id | null): string {
  return conversationId ? `/chat/${channelId}?c=${conversationId}` : `/chat/${channelId}`;
}

const PROVIDER = 'claude';

const windowOf = (limits: ProviderLimits | null, id: string) => {
  const w = limits?.windows.find((x) => x.id === id);
  return w ? { usedPercent: w.usedPercent, resetsAt: w.resetsAt } : null;
};

/** free share of the 5-hour window (100 - used); null when unknown */
export function availableOf(limits: ProviderLimits | null): number | null {
  const used = windowOf(limits, 'five_hour')?.usedPercent;
  return typeof used === 'number' ? Math.max(0, Math.round(100 - used)) : null;
}

/** may `viewerId` see the limits of a member with these settings? */
export function limitsVisible(settings: TeamSettings, viewerId: Id, userId: Id): boolean {
  if (viewerId === userId) return true;
  if (settings.visibility === 'org') return true;
  return settings.visibility === 'selected' && settings.selectedUserIds.includes(viewerId);
}

/** auto-accept rule of the executor for this requester, given the executor's current limits */
export function autoAccepts(settings: TeamSettings, requesterId: Id, limits: ProviderLimits | null): boolean {
  if (!settings.acceptsRequests || !settings.autoAcceptFrom.includes(requesterId)) return false;
  if (settings.autoAcceptMinFree5h === null) return true;
  const free = availableOf(limits);
  return free !== null && free >= settings.autoAcceptMinFree5h;
}

export interface TeamServiceImpl extends TeamService {
  settings(orgId: Id, userId: Id): Promise<TeamSettings>;
  saveSettings(orgId: Id, userId: Id, body: unknown): Promise<TeamSettings>;
  limits(orgId: Id, viewerId: Id): Promise<TeamLimitsResponse>;
  list(orgId: Id, userId: Id, box: 'incoming' | 'outgoing' | 'all', statuses?: Handoff['status'][]): Promise<Handoff[]>;
  get(id: Id, viewerId: Id): Promise<Handoff>;
  create(orgId: Id, requesterId: Id, body: unknown): Promise<Handoff>;
  decide(id: Id, executorId: Id, body: unknown): Promise<Handoff>;
  cancel(id: Id, userId: Id): Promise<Handoff>;
  /** bus hook: an agent run finished */
  onRunFinished(input: { runId: Id; status: string; result: string | null; error: string | null }): Promise<void>;
  /** periodic: expire old requests, stop runs past their time cap */
  sweep(): Promise<void>;
}

/**
 * PLQ-490: the handoff request DM (the agent and the scope only when known). The executor reads
 * "Accept or reject"; the requester reads `sent` ("Handoff request sent", waiting for an answer),
 * because only the executor decides.
 */
export function handoffRequestMessage(h: { title: string; agent: string | null; scope: string | null; url: string }, sent = false): ServerMessage {
  const { title, url } = h;
  if (h.agent && h.scope) return sm(sent ? 'notice.handoffSentAgentScope' : 'notice.handoffRequestAgentScope', { title, agent: h.agent, scope: h.scope, url });
  if (h.agent) return sm(sent ? 'notice.handoffSentAgent' : 'notice.handoffRequestAgent', { title, agent: h.agent, url });
  if (h.scope) return sm(sent ? 'notice.handoffSentScope' : 'notice.handoffRequestScope', { title, scope: h.scope, url });
  return sm(sent ? 'notice.handoffSent' : 'notice.handoffRequest', { title, url });
}

export function createTeamService(ctx: ModuleContext): TeamServiceImpl {
  const { db } = ctx;

  /**
   * PLQ-641 (D86): while an admin has the module off in the org, limit sharing and handoffs are
   * refused with 404 `module_off` (like its routes). Data is kept; running handoffs finish.
   */
  async function moduleOn(orgId: Id): Promise<boolean> {
    return (await ctx.services.optional('modules')?.isEnabled(orgId, 'team')) ?? true;
  }
  async function assertModuleOn(orgId: Id): Promise<void> {
    if (!(await moduleOn(orgId))) throw new HttpError(404, 'module_off', sm('moduleOff', { module: 'team' }), { module: 'team' });
  }

  async function agentName(agentId: Id | null): Promise<string | null> {
    if (!agentId) return null;
    return (
      (
        await ctx.services
          .optional('agents')
          ?.getAgent(agentId)
          .catch(() => null)
      )?.name ?? null
    );
  }

  async function view(row: repo.HandoffRow): Promise<Handoff> {
    return repo.toHandoff(row, await agentName(row.agentId));
  }

  /** PLQ-485 (D42): title and body in the recipient's language */
  async function notify(userId: Id, n: { title: Localizable; body: Localizable; link: string; kind?: 'agent' | 'approval' | 'system' }): Promise<void> {
    const locale = await ctx.identity.localeOf(userId);
    const title = renderLocalizable(locale, n.title);
    const body = renderLocalizable(locale, n.body);
    await ctx.bus.emit(
      'notification',
      { notification: { id: randomUUID(), kind: n.kind ?? 'agent', title, body, link: n.link, createdAt: new Date().toISOString() } },
      { audience: { users: [userId] } },
    );
  }

  /** a DM between the two people with the request (best effort: chat is optional) */
  /** PLQ-490: an English body plus `metadata.i18n`, so both people read it in their own language */
  /** `forSender`: the sender's own version of the message (`metadata.i18nFor`), e.g. "request sent" */
  async function dm(orgId: Id, from: Id, to: Id, message: ServerMessage, forSender?: ServerMessage): Promise<void> {
    const chat = ctx.services.optional('chat');
    if (!chat) return;
    try {
      const { channelId } = await chat.ensureDirectChannel({
        orgId,
        members: [
          { kind: 'user', id: from },
          { kind: 'user', id: to },
        ],
        createdBy: from,
      });
      const asJson = (m: ServerMessage): JsonObject => (m.params ? { key: m.key, params: { ...m.params } } : { key: m.key });
      const metadata: JsonObject = { team: 'handoff', i18n: asJson(message), ...(forSender && from !== to ? { i18nFor: { [from]: asJson(forSender) } } : {}) };
      await chat.postMessage({ channelId, author: { kind: 'system' }, body: renderServerMessage('en', message), orgId, onBehalfOf: from, metadata });
    } catch (err) {
      ctx.log.warn({ err }, 'handoff DM failed');
    }
  }

  async function emit(row: repo.HandoffRow): Promise<Handoff> {
    const h = await view(row);
    await ctx.bus.emit('team.handoff.changed', { handoff: h }, { audience: { users: [...new Set([row.requesterId, row.executorId])] } });
    return h;
  }

  async function latest(userIds: Id[]): Promise<Map<Id, ProviderLimits>> {
    const providers = ctx.services.optional('providers');
    if (!providers) return new Map();
    return providers.latestLimits(userIds, PROVIDER).catch(() => new Map<Id, ProviderLimits>());
  }

  /** the source → agent, prompt and run context (checked against what the requester may do) */
  async function resolveSource(
    orgId: Id,
    requesterId: Id,
    body: ReturnType<typeof createHandoffBodySchema.parse>,
  ): Promise<{ agentId: Id | null; prompt: string; context: JsonObject; source: HandoffSource }> {
    const src = body.source;
    const agents = ctx.services.optional('agents');
    switch (src.kind) {
      case 'run': {
        if (!src.id || !agents) throw badRequest(sm('noRunHandOff'));
        const run = await agents.getRun(src.id);
        if (!run || run.orgId !== orgId) throw notFound(sm('runNotFound'));
        if (run.actingUserId !== requesterId) throw forbidden(sm('onlyPersonWhoStartedRunHand'));
        const { runnerTarget: _r, requestedRunner: _q, idempotencyKey: _i, handoffId: _h, handedOffRunId: _w, ...rest } = run.context as Record<string, unknown>;
        // D60 (PLQ-573, a1): a run still waiting for the requester's device is cancelled once the
        // executor's run starts (it would otherwise run twice, or end blocked after its wait)
        const context = run.status === 'waiting_for_runner' ? { ...rest, handedOffRunId: run.id } : rest;
        const agent = await agents.getAgent(run.agentId);
        const title = src.title || `Agent run ${agent?.name ?? ''}`.trim();
        // PLQ-414: a chat turn that could not run on the caller's limit: the executor's answer
        // goes back into the same conversation / thread (as a chat handoff does)
        const channelId = typeof run.context.channelId === 'string' ? run.context.channelId : null;
        if (channelId && typeof run.context['chatMessageId'] === 'string') {
          const chat = ctx.services.optional('chat');
          if (chat && !(await chat.canWrite(requesterId, channelId))) throw forbidden(sm('youHaveNoAccessConversation'));
          const threadId = typeof run.context.threadId === 'string' ? run.context.threadId : null;
          // PLQ-407: a turn in a DM tab is answered in that tab
          const conversationId = typeof run.context['conversationId'] === 'string' ? run.context['conversationId'] : null;
          return {
            agentId: run.agentId,
            prompt: body.prompt?.trim() || run.prompt,
            context: context as JsonObject,
            source: { kind: 'chat', id: run.context['chatMessageId'] as string, channelId, threadId, ...(conversationId ? { conversationId } : {}), title, link: chatLink(channelId, conversationId) },
          };
        }
        return {
          agentId: run.agentId,
          prompt: body.prompt?.trim() || run.prompt,
          context: context as JsonObject,
          source: { kind: 'run', id: run.id, title, link: `/agents/runs/${run.id}` },
        };
      }
      case 'task': {
        const tasks = ctx.services.optional('tasks');
        if (!src.id || !tasks) throw badRequest(sm('noTaskHandOff'));
        const task = await tasks.getTask(src.id);
        if (!task || task.orgId !== orgId) throw notFound(sm('taskNotFound'));
        const agentId = body.agentId ?? (task.assignee?.kind === 'agent' ? task.assignee.id : null);
        if (!agentId) throw badRequest(sm('chooseAgentShouldDoTask'));
        const prompt = body.prompt?.trim() || `Do the task #${task.number}: ${task.title}\n\n${task.description}`.trim();
        return {
          agentId,
          prompt,
          context: { taskId: task.id, projectId: task.projectId, trigger: 'handoff' },
          source: { kind: 'task', id: task.id, title: src.title || `#${task.number} ${task.title}`, link: `/tasks/${task.id}` },
        };
      }
      case 'workflow_step': {
        const workflows = ctx.services.optional('workflows');
        if (!src.id || !src.nodeId || !workflows?.handoffStep) throw badRequest(sm('noWorkflowStepHandOff'));
        const run = await workflows.getRun(src.id);
        if (!run || run.orgId !== orgId) throw notFound(sm('workflowRunNotFound'));
        return {
          agentId: null,
          prompt: body.prompt?.trim() ?? '',
          context: {},
          source: { kind: 'workflow_step', id: run.id, nodeId: src.nodeId, title: src.title || `Step ${src.nodeId}`, link: `/workflows/runs/${run.id}` },
        };
      }
      case 'chat': {
        const chat = ctx.services.optional('chat');
        if (!src.channelId || !chat) throw badRequest(sm('noConversationHandOff'));
        if (!(await chat.canWrite(requesterId, src.channelId))) throw forbidden(sm('youHaveNoAccessConversation'));
        const channel = await chat.getChannel(src.channelId);
        if (!channel || channel.orgId !== orgId) throw notFound(sm('conversationNotFound'));
        if (!body.agentId) throw badRequest(sm('chooseAgentShouldReply'));
        if (!body.prompt?.trim()) throw badRequest(sm('writeWhatAgentShouldDo'));
        const threadId = src.threadId ?? null;
        // PLQ-407: the tab of a DM the request came from (tabs exist only in private conversations)
        const conversationId = channel.kind === 'dm' || channel.kind === 'group_dm' ? (src.conversationId ?? null) : null;
        return {
          agentId: body.agentId,
          prompt: body.prompt.trim(),
          context: {
            channelId: src.channelId,
            ...(threadId ? { threadId } : {}),
            ...(conversationId ? { conversationId } : {}),
            ...(channel.projectId ? { projectId: channel.projectId } : {}),
            trigger: 'handoff',
          },
          source: {
            kind: 'chat',
            channelId: src.channelId,
            threadId,
            ...(conversationId ? { conversationId } : {}),
            title: src.title || 'Conversation with an agent',
            link: chatLink(src.channelId, conversationId),
          },
        };
      }
      case 'manual': {
        if (!body.agentId || !body.prompt?.trim()) throw badRequest(sm('chooseAgentWriteInstruction'));
        return { agentId: body.agentId, prompt: body.prompt.trim(), context: { trigger: 'handoff' }, source: { kind: 'manual', title: src.title || 'Request', link: '/team' } };
      }
    }
  }

  async function start(row: repo.HandoffRow): Promise<repo.HandoffRow> {
    // D60 (PLQ-573): the executor's own devices unless the handoff chose one
    const runnerTarget = row.runnerTarget ?? 'my-device';
    if (row.source.kind === 'workflow_step') {
      const workflows = ctx.services.optional('workflows');
      if (!workflows?.handoffStep || !row.source.id || !row.source.nodeId) throw badRequest(sm('workflowModuleUnavailable'));
      await workflows.handoffStep({ runId: row.source.id, nodeId: row.source.nodeId, executorUserId: row.executorId, runnerTarget, maxTurns: row.maxTurns, actingUserId: row.requesterId });
      // the workflow drives the step from here (its own status, gates, results)
      return (await repo.transition(db, row.id, ['accepted'], 'done', { finished: true })) ?? row;
    }
    const agents = ctx.services.optional('agents');
    if (!agents || !row.agentId) throw badRequest(sm('agentsModuleUnavailable'));
    const context: AgentRunContext = { ...(row.context as AgentRunContext), handoffId: row.id, trigger: 'handoff' };
    const handle = await agents.runAgent(row.agentId, {
      prompt: row.prompt,
      actingUserId: row.requesterId,
      executorUserId: row.executorId,
      runnerTarget,
      ...(row.maxTurns ? { maxTurns: row.maxTurns } : {}),
      context,
      idempotencyKey: `handoff:${row.id}`,
    });
    const waiting = typeof row.context['handedOffRunId'] === 'string' ? row.context['handedOffRunId'] : null;
    if (waiting) await agents.cancelRun?.(waiting, 'Handed off').catch((err: unknown) => ctx.log.warn({ err, runId: waiting }, 'cancelling the handed-off waiting run failed'));
    const deadline = row.maxMinutes ? new Date(Date.now() + row.maxMinutes * 60_000) : null;
    return (await repo.transition(db, row.id, ['accepted'], 'running', { runId: handle.runId, deadlineAt: deadline })) ?? row;
  }

  async function accept(row: repo.HandoffRow, input: { runnerTarget: string; maxTurns: number | null; auto: boolean; actor: Id }): Promise<Handoff> {
    const target = parseRunnerTarget(input.runnerTarget);
    if (!target) throw badRequest(sm('invalidRunner'));
    // D60 (c1): a fixed device must be the executor's own; `my-device` is resolved when the run
    // starts (no device at all → the run is blocked with "Hand off…", a1)
    if (target.kind === 'device') {
      const runners = ctx.services.optional('runners');
      const resolved = runners ? await runners.resolveDevice(row.executorId, row.orgId, input.runnerTarget) : null;
      if (!resolved) throw badRequest(sm('noAccessChosenDeviceChooseServer'));
    }
    const accepted = await repo.transition(db, row.id, ['pending'], 'accepted', { runnerTarget: input.runnerTarget, maxTurns: input.maxTurns, autoAccepted: input.auto, decided: true });
    if (!accepted) throw conflict(sm('requestAlreadyDecided'));
    await ctx.audit({
      orgId: row.orgId,
      actor: input.auto ? { kind: 'system' } : { kind: 'user', id: input.actor },
      action: 'team.handoff.accepted',
      target: row.id,
      data: { requesterId: row.requesterId, executorId: row.executorId, runnerTarget: input.runnerTarget, maxTurns: input.maxTurns, auto: input.auto },
    });
    let started: repo.HandoffRow;
    try {
      started = await start(accepted);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const failed = (await repo.transition(db, row.id, ['accepted'], 'failed', { comment: message, finished: true })) ?? accepted;
      await emit(failed);
      await notify(row.requesterId, { title: sm('notify.handoffStartFailed'), body: message, link: `/team?handoff=${row.id}` });
      throw err;
    }
    const h = await emit(started);
    await notify(row.requesterId, {
      title: input.auto ? sm('notify.handoffAcceptedAuto', { name: h.executorName }) : sm('notify.handoffAccepted', { name: h.executorName }),
      body: h.source.title,
      link: h.runId ? `/agents/runs/${h.runId}` : (h.source.link ?? `/team?handoff=${h.id}`),
    });
    return h;
  }

  const service: TeamServiceImpl = {
    settings: (orgId, userId) => repo.getSettings(db, orgId, userId),

    async saveSettings(orgId, userId, body) {
      await assertModuleOn(orgId);
      const patch = teamSettingsBodySchema.parse(body);
      const members = new Set((await ctx.identity.listMembers(orgId)).map((m) => m.userId));
      for (const id of [...(patch.selectedUserIds ?? []), ...(patch.autoAcceptFrom ?? [])]) if (!members.has(id)) throw badRequest(sm('chosenPersonNotMemberOrganization'));
      if (patch.defaultRunner && patch.defaultRunner.startsWith('device:')) {
        const runners = ctx.services.optional('runners');
        if (!runners || !(await runners.resolveDevice(userId, orgId, patch.defaultRunner))) throw badRequest(sm('noAccessChosenDevice'));
      }
      const settings = await repo.saveSettings(db, orgId, userId, patch);
      await ctx.audit({
        orgId,
        actor: { kind: 'user', id: userId },
        action: 'team.settings.updated',
        target: userId,
        data: { visibility: settings.visibility, acceptsRequests: settings.acceptsRequests, autoAcceptFrom: settings.autoAcceptFrom.length },
      });
      await ctx.bus.emit('team.settings.changed', { userId, orgId, settings }, { audience: { users: [userId] } });
      return settings;
    },

    async canSeeLimits(orgId, viewerId, userId) {
      if (!(await moduleOn(orgId))) return viewerId === userId;
      return limitsVisible(await repo.getSettings(db, orgId, userId), viewerId, userId);
    },

    async limits(orgId, viewerId) {
      await assertModuleOn(orgId);
      const members = await ctx.identity.listMembers(orgId);
      const settings = await repo.settingsOf(
        db,
        orgId,
        members.map((m) => m.userId),
      );
      const visible = members.filter((m) => limitsVisible(settings.get(m.userId) ?? { ...DEFAULT_TEAM_SETTINGS }, viewerId, m.userId));
      const limits = await latest(visible.map((m) => m.userId));
      const runners = ctx.services.optional('runners');
      const out: TeamMemberLimits[] = [];
      for (const m of visible) {
        const s = settings.get(m.userId) ?? { ...DEFAULT_TEAM_SETTINGS };
        const l = limits.get(m.userId) ?? null;
        const devices = runners?.devicesOf ? await runners.devicesOf(m.userId, orgId).catch(() => []) : [];
        out.push({
          userId: m.userId,
          name: m.user.name || m.user.email,
          email: m.user.email,
          avatarUrl: m.user.avatarUrl,
          me: m.userId === viewerId,
          limits: l,
          fiveHour: windowOf(l, 'five_hour'),
          sevenDay: windowOf(l, 'seven_day'),
          available: availableOf(l),
          acceptsRequests: s.acceptsRequests,
          autoAcceptsViewer: m.userId !== viewerId && autoAccepts(s, viewerId, l),
          devices: devices.map((d) => ({ id: d.id, name: d.name, online: d.online })),
          online: ctx.presence.isOnline(m.userId),
        });
      }
      // most free limit first (unknown last), the viewer at the top
      out.sort((a, b) => Number(b.me) - Number(a.me) || (b.available ?? -1) - (a.available ?? -1) || a.name.localeCompare(b.name, 'pl'));
      const candidates = out.filter((x) => !x.me && x.acceptsRequests && (x.available ?? 0) > 0);
      candidates.sort((a, b) => (b.available ?? 0) - (a.available ?? 0) || Number(b.online) - Number(a.online));
      return { members: out, suggestedUserId: candidates[0]?.userId ?? null };
    },

    async list(orgId, userId, box, statuses) {
      const rows = await repo.listHandoffs(db, { orgId, userId, box, ...(statuses ? { statuses } : {}) });
      return Promise.all(rows.map(view));
    },

    async pendingFor(orgId, userId) {
      if (!(await moduleOn(orgId))) return [];
      return service.list(orgId, userId, 'incoming', ['pending']);
    },

    async get(id, viewerId) {
      const row = await repo.getHandoff(db, id);
      if (!row || (row.requesterId !== viewerId && row.executorId !== viewerId)) throw notFound(sm('requestNotFound'));
      return view(row);
    },

    async create(orgId, requesterId, raw) {
      await assertModuleOn(orgId);
      const body = createHandoffBodySchema.parse(raw);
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

    async decide(id, executorId, raw) {
      const body = decideHandoffBodySchema.parse(raw);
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

    async cancel(id, userId) {
      const row = await repo.getHandoff(db, id);
      if (!row || (row.requesterId !== userId && row.executorId !== userId)) throw notFound(sm('requestNotFound'));
      if (row.status === 'running' && row.runId) {
        await ctx.services.optional('agents')?.cancelRun?.(row.runId, userId === row.executorId ? 'The executor stopped the work' : 'The requester cancelled the request');
        return view((await repo.getHandoff(db, id)) ?? row);
      }
      if (row.requesterId !== userId) throw forbidden(sm('pendingRequestCancelledRequester'));
      const cancelled = await repo.transition(db, id, ['pending'], 'cancelled', { finished: true });
      if (!cancelled) throw conflict(sm('requestNoLongerCancelled'));
      await ctx.audit({ orgId: row.orgId, actor: { kind: 'user', id: userId }, action: 'team.handoff.cancelled', target: id });
      return emit(cancelled);
    },

    async onRunFinished(input) {
      const row = await repo.handoffByRun(db, input.runId);
      if (row) {
        const run = await ctx.services
          .optional('agents')
          ?.getRun(input.runId)
          .catch(() => null);
        const usage = run?.usage ? { inputTokens: run.usage.inputTokens, outputTokens: run.usage.outputTokens, ...(run.usage.costUsd !== undefined ? { costUsd: run.usage.costUsd } : {}) } : null;
        const ok = input.status === 'succeeded';
        const done = await repo.transition(db, row.id, ['running', 'accepted'], ok ? 'done' : 'failed', { usage, comment: ok ? null : (input.error ?? input.status), finished: true });
        if (!done) return;
        await ctx.audit({
          orgId: row.orgId,
          actor: { kind: 'system' },
          action: 'team.handoff.finished',
          target: row.id,
          data: { status: input.status, runId: input.runId, requesterId: row.requesterId, executorId: row.executorId, usage: usage as JsonObject | null },
        });
        const h = await emit(done);
        await notify(row.requesterId, {
          title: ok ? sm('notify.handoffDone', { name: h.executorName }) : sm('notify.handoffFailed', { name: h.executorName }),
          body: (ok ? input.result : input.error)?.slice(0, 200) ?? '',
          link: `/agents/runs/${input.runId}`,
        });
        // a handed-off chat turn answers in the conversation it came from
        const chat = ctx.services.optional('chat');
        const { channelId, threadId, conversationId } = row.source;
        if (ok && chat && row.source.kind === 'chat' && channelId && row.agentId && input.result?.trim()) {
          const message = {
            channelId,
            threadId: threadId ?? null,
            author: { kind: 'agent' as const, id: row.agentId },
            body: input.result,
            orgId: row.orgId,
            onBehalfOf: row.requesterId,
            metadata: { handoffId: row.id, agentRunId: input.runId, executorId: row.executorId, payerId: row.executorId },
          };
          // into the DM tab it came from (PLQ-407); a tab that no longer exists → the main one
          await chat
            .postMessage({ ...message, conversationId: conversationId ?? null })
            .catch((err: unknown) => (conversationId ? chat.postMessage(message) : Promise.reject(err)))
            .catch((err: unknown) => ctx.log.warn({ err, handoffId: row.id }, 'posting the handoff result failed'));
        }
        return;
      }
      // automatic fallback: a run stopped by exhausted limits (or no connected account) of its
      // payer → propose handing it off; never run it on someone else's account unasked (PLQ-414)
      const blocked = input.status === 'failed' ? payerBlockReason(input.error) : null;
      if (!blocked) return;
      const run = await ctx.services
        .optional('agents')
        ?.getRun(input.runId)
        .catch(() => null);
      if (!run || run.executorUserId) return;
      // module off: no handoff to propose; the run stays blocked for its payer (D9 unchanged)
      if (!(await moduleOn(run.orgId))) return;
      const { suggestedUserId, members } = await service.limits(run.orgId, run.actingUserId);
      const best = members.find((m) => m.userId === suggestedUserId);
      await notify(run.actingUserId, {
        title: blocked === 'limit' ? sm('notify.limitUsedUp') : blocked === 'no_runner' ? sm('notify.noRunner') : sm('notify.noClaudeAccount'),
        body: best ? sm('notify.handoffSuggest', { name: best.name, available: best.available ?? 0 }) : sm('notify.handoffCheckTeam'),
        // a workflow step waits on its own page, where "Hand off…" hands off the step
        link: typeof run.context.workflowRunId === 'string' && run.context.workflowRunId ? `/workflows/runs/${run.context.workflowRunId}` : `/agents/runs/${run.id}?handoff=1`,
      });
    },

    async sweep() {
      for (const row of await repo.expirePending(db)) {
        await emit(row);
        await notify(row.requesterId, { title: sm('notify.handoffExpired'), body: row.source.title, link: `/team?handoff=${row.id}` });
      }
      for (const row of await repo.pastDeadline(db)) {
        if (row.runId)
          await ctx.services
            .optional('agents')
            ?.cancelRun?.(row.runId, `The request time limit was exceeded (${row.maxMinutes} min)`)
            .catch(() => {});
      }
    },
  };
  return service;
}
