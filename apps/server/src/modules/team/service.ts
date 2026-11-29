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
import type { ModuleContext } from '../../sdk.ts';
import { badRequest, conflict, forbidden, notFound } from '../../sdk.ts';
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

export function createTeamService(ctx: ModuleContext): TeamServiceImpl {
  const { db } = ctx;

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

  async function notify(userId: Id, n: { title: string; body: string; link: string; kind?: 'agent' | 'approval' | 'system' }): Promise<void> {
    await ctx.bus.emit(
      'notification',
      { notification: { id: randomUUID(), kind: n.kind ?? 'agent', title: n.title, body: n.body, link: n.link, createdAt: new Date().toISOString() } },
      { audience: { users: [userId] } },
    );
  }

  /** a DM between the two people with the request (best effort: chat is optional) */
  async function dm(orgId: Id, from: Id, to: Id, body: string): Promise<void> {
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
      await chat.postMessage({ channelId, author: { kind: 'system' }, body, orgId, onBehalfOf: from, metadata: { team: 'handoff' } });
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
        if (!src.id || !agents) throw badRequest('Brak przebiegu do przekazania');
        const run = await agents.getRun(src.id);
        if (!run || run.orgId !== orgId) throw notFound('Nie znaleziono przebiegu');
        if (run.actingUserId !== requesterId) throw forbidden('Przekazać przebieg może osoba, która go uruchomiła');
        const { runnerTarget: _r, requestedRunner: _q, idempotencyKey: _i, handoffId: _h, ...context } = run.context as Record<string, unknown>;
        const agent = await agents.getAgent(run.agentId);
        const title = src.title || `Przebieg agenta ${agent?.name ?? ''}`.trim();
        // PLQ-414: a chat turn that could not run on the caller's limit — the executor's answer
        // goes back into the same conversation / thread (as a chat handoff does)
        const channelId = typeof run.context.channelId === 'string' ? run.context.channelId : null;
        if (channelId && typeof run.context['chatMessageId'] === 'string') {
          const chat = ctx.services.optional('chat');
          if (chat && !(await chat.canWrite(requesterId, channelId))) throw forbidden('Nie masz dostępu do tej rozmowy');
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
        if (!src.id || !tasks) throw badRequest('Brak zadania do przekazania');
        const task = await tasks.getTask(src.id);
        if (!task || task.orgId !== orgId) throw notFound('Nie znaleziono zadania');
        const agentId = body.agentId ?? (task.assignee?.kind === 'agent' ? task.assignee.id : null);
        if (!agentId) throw badRequest('Wybierz agenta, który ma wykonać zadanie');
        const prompt = body.prompt?.trim() || `Wykonaj zadanie #${task.number}: ${task.title}\n\n${task.description}`.trim();
        return {
          agentId,
          prompt,
          context: { taskId: task.id, projectId: task.projectId, trigger: 'handoff' },
          source: { kind: 'task', id: task.id, title: src.title || `#${task.number} ${task.title}`, link: `/tasks/${task.id}` },
        };
      }
      case 'workflow_step': {
        const workflows = ctx.services.optional('workflows');
        if (!src.id || !src.nodeId || !workflows?.handoffStep) throw badRequest('Brak kroku workflow do przekazania');
        const run = await workflows.getRun(src.id);
        if (!run || run.orgId !== orgId) throw notFound('Nie znaleziono przebiegu workflow');
        return {
          agentId: null,
          prompt: body.prompt?.trim() ?? '',
          context: {},
          source: { kind: 'workflow_step', id: run.id, nodeId: src.nodeId, title: src.title || `Krok ${src.nodeId}`, link: `/workflows/runs/${run.id}` },
        };
      }
      case 'chat': {
        const chat = ctx.services.optional('chat');
        if (!src.channelId || !chat) throw badRequest('Brak rozmowy do przekazania');
        if (!(await chat.canWrite(requesterId, src.channelId))) throw forbidden('Nie masz dostępu do tej rozmowy');
        const channel = await chat.getChannel(src.channelId);
        if (!channel || channel.orgId !== orgId) throw notFound('Nie znaleziono rozmowy');
        if (!body.agentId) throw badRequest('Wybierz agenta, który ma odpowiedzieć');
        if (!body.prompt?.trim()) throw badRequest('Napisz, co agent ma zrobić');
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
            title: src.title || 'Rozmowa z agentem',
            link: chatLink(src.channelId, conversationId),
          },
        };
      }
      case 'manual': {
        if (!body.agentId || !body.prompt?.trim()) throw badRequest('Wybierz agenta i napisz polecenie');
        return { agentId: body.agentId, prompt: body.prompt.trim(), context: { trigger: 'handoff' }, source: { kind: 'manual', title: src.title || 'Zlecenie', link: '/team' } };
      }
    }
  }

  async function start(row: repo.HandoffRow): Promise<repo.HandoffRow> {
    const runnerTarget = row.runnerTarget ?? 'server';
    if (row.source.kind === 'workflow_step') {
      const workflows = ctx.services.optional('workflows');
      if (!workflows?.handoffStep || !row.source.id || !row.source.nodeId) throw badRequest('Moduł workflow jest niedostępny');
      await workflows.handoffStep({ runId: row.source.id, nodeId: row.source.nodeId, executorUserId: row.executorId, runnerTarget, maxTurns: row.maxTurns, actingUserId: row.requesterId });
      // the workflow drives the step from here (its own status, gates, results)
      return (await repo.transition(db, row.id, ['accepted'], 'done', { finished: true })) ?? row;
    }
    const agents = ctx.services.optional('agents');
    if (!agents || !row.agentId) throw badRequest('Moduł agentów jest niedostępny');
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
    const deadline = row.maxMinutes ? new Date(Date.now() + row.maxMinutes * 60_000) : null;
    return (await repo.transition(db, row.id, ['accepted'], 'running', { runId: handle.runId, deadlineAt: deadline })) ?? row;
  }

  async function accept(row: repo.HandoffRow, input: { runnerTarget: string; maxTurns: number | null; auto: boolean; actor: Id }): Promise<Handoff> {
    const target = parseRunnerTarget(input.runnerTarget);
    if (!target) throw badRequest('Niepoprawny runner');
    if (target.kind !== 'server') {
      const runners = ctx.services.optional('runners');
      const resolved = runners ? await runners.resolveDevice(row.executorId, row.orgId, input.runnerTarget) : null;
      if (!resolved) throw badRequest('Nie masz dostępu do wybranego urządzenia — wybierz serwer albo własne urządzenie');
    }
    const accepted = await repo.transition(db, row.id, ['pending'], 'accepted', { runnerTarget: input.runnerTarget, maxTurns: input.maxTurns, autoAccepted: input.auto, decided: true });
    if (!accepted) throw conflict('Ta prośba została już rozstrzygnięta');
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
      await notify(row.requesterId, { title: 'Nie udało się uruchomić zleconej pracy', body: message, link: `/team?handoff=${row.id}` });
      throw err;
    }
    const h = await emit(started);
    await notify(row.requesterId, {
      title: input.auto ? `${h.executorName} automatycznie przyjął(a) zlecenie` : `${h.executorName} przyjął(a) zlecenie`,
      body: h.source.title,
      link: h.runId ? `/agents/runs/${h.runId}` : (h.source.link ?? `/team?handoff=${h.id}`),
    });
    return h;
  }

  const service: TeamServiceImpl = {
    settings: (orgId, userId) => repo.getSettings(db, orgId, userId),

    async saveSettings(orgId, userId, body) {
      const patch = teamSettingsBodySchema.parse(body);
      const members = new Set((await ctx.identity.listMembers(orgId)).map((m) => m.userId));
      for (const id of [...(patch.selectedUserIds ?? []), ...(patch.autoAcceptFrom ?? [])]) if (!members.has(id)) throw badRequest('Wybrana osoba nie należy do organizacji');
      if (patch.defaultRunner && patch.defaultRunner.startsWith('device:')) {
        const runners = ctx.services.optional('runners');
        if (!runners || !(await runners.resolveDevice(userId, orgId, patch.defaultRunner))) throw badRequest('Nie masz dostępu do wybranego urządzenia');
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
      return limitsVisible(await repo.getSettings(db, orgId, userId), viewerId, userId);
    },

    async limits(orgId, viewerId) {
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
      return service.list(orgId, userId, 'incoming', ['pending']);
    },

    async get(id, viewerId) {
      const row = await repo.getHandoff(db, id);
      if (!row || (row.requesterId !== viewerId && row.executorId !== viewerId)) throw notFound('Nie znaleziono zlecenia');
      return view(row);
    },

    async create(orgId, requesterId, raw) {
      const body = createHandoffBodySchema.parse(raw);
      if (body.executorId === requesterId) throw badRequest('Nie możesz zlecić pracy samemu sobie');
      if (!(await ctx.auth.getOrgRole(body.executorId, orgId))) throw badRequest('Ta osoba nie należy do organizacji');
      const executorSettings = await repo.getSettings(db, orgId, body.executorId);
      if (!executorSettings.acceptsRequests) throw badRequest('Ta osoba nie przyjmuje zleceń (Ustawienia → Limity zespołu)');
      const resolved = await resolveSource(orgId, requesterId, body);
      if (resolved.agentId) {
        const agent = await ctx.services.optional('agents')?.getAgent(resolved.agentId);
        if (!agent || agent.orgId !== orgId) throw notFound('Nie znaleziono agenta');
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
        title: `${h.requesterName} prosi o wykonanie pracy na Twoim koncie`,
        body: [h.source.title, h.estimate].filter(Boolean).join(' · '),
        link: `/team?handoff=${h.id}`,
      });
      await dm(
        orgId,
        requesterId,
        body.executorId,
        `**Prośba o wykonanie** (Limity zespołu): ${h.source.title}${h.agentName ? ` — agent ${h.agentName}` : ''}${h.estimate ? `\nZakres: ${h.estimate}` : ''}\n[Przyjmij albo odrzuć](/team?handoff=${h.id})`,
      );
      return h;
    },

    async decide(id, executorId, raw) {
      const body = decideHandoffBodySchema.parse(raw);
      const row = await repo.getHandoff(db, id);
      if (!row || (row.executorId !== executorId && row.requesterId !== executorId)) throw notFound('Nie znaleziono zlecenia');
      if (row.executorId !== executorId) throw forbidden('O zleceniu decyduje osoba, która ma je wykonać');
      if (row.status !== 'pending') throw conflict('Ta prośba została już rozstrzygnięta');
      if (new Date(row.expiresAt).getTime() < Date.now()) throw conflict('Ta prośba wygasła');
      if (body.decision === 'reject') {
        const rejected = await repo.transition(db, id, ['pending'], 'rejected', { comment: body.comment ?? null, decided: true, finished: true });
        if (!rejected) throw conflict('Ta prośba została już rozstrzygnięta');
        await ctx.audit({ orgId: row.orgId, actor: { kind: 'user', id: executorId }, action: 'team.handoff.rejected', target: id, data: { comment: body.comment ?? null } });
        const h = await emit(rejected);
        await notify(row.requesterId, { title: `${h.executorName} odrzucił(a) zlecenie`, body: body.comment || h.source.title, link: `/team?handoff=${id}` });
        return h;
      }
      const settings = await repo.getSettings(db, row.orgId, executorId);
      const maxTurns = body.maxTurns !== undefined ? body.maxTurns : row.maxTurns;
      return accept(row, { runnerTarget: body.runnerTarget ?? settings.defaultRunner, maxTurns, auto: false, actor: executorId });
    },

    async cancel(id, userId) {
      const row = await repo.getHandoff(db, id);
      if (!row || (row.requesterId !== userId && row.executorId !== userId)) throw notFound('Nie znaleziono zlecenia');
      if (row.status === 'running' && row.runId) {
        await ctx.services.optional('agents')?.cancelRun?.(row.runId, userId === row.executorId ? 'Wykonawca przerwał pracę' : 'Zlecający anulował zlecenie');
        return view((await repo.getHandoff(db, id)) ?? row);
      }
      if (row.requesterId !== userId) throw forbidden('Oczekujące zlecenie może anulować zlecający');
      const cancelled = await repo.transition(db, id, ['pending'], 'cancelled', { finished: true });
      if (!cancelled) throw conflict('Tego zlecenia nie można już anulować');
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
          title: ok ? `Zlecona praca gotowa (${h.executorName})` : `Zlecona praca nie powiodła się (${h.executorName})`,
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
      const { suggestedUserId, members } = await service.limits(run.orgId, run.actingUserId);
      const best = members.find((m) => m.userId === suggestedUserId);
      await notify(run.actingUserId, {
        title: blocked === 'limit' ? 'Wyczerpany limit Claude — zleć wykonanie' : 'Brak połączonego konta Claude — zleć wykonanie',
        body: best ? `${best.name} ma wolne ${best.available}% okna 5 h i przyjmuje zlecenia.` : 'Sprawdź, kto w zespole ma wolny limit.',
        // a workflow step waits on its own page, where „Zleć wykonanie…” hands off the step
        link: typeof run.context.workflowRunId === 'string' && run.context.workflowRunId ? `/workflows/runs/${run.context.workflowRunId}` : `/agents/runs/${run.id}?handoff=1`,
      });
    },

    async sweep() {
      for (const row of await repo.expirePending(db)) {
        await emit(row);
        await notify(row.requesterId, { title: 'Prośba o wykonanie wygasła', body: row.source.title, link: `/team?handoff=${row.id}` });
      }
      for (const row of await repo.pastDeadline(db)) {
        if (row.runId)
          await ctx.services
            .optional('agents')
            ?.cancelRun?.(row.runId, `Przekroczono limit czasu zlecenia (${row.maxMinutes} min)`)
            .catch(() => {});
      }
    },
  };
  return service;
}
