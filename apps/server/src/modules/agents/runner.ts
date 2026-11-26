import { randomUUID } from 'node:crypto';
import type { AgentRunContext, AgentRunEvent, AgentRunHandle, AgentRunResult, Id, MemoryItem, RunAgentOptions, RunStatus, TokenUsage } from '@hive/contracts';
import type { ProviderSession, ToolDefinition } from '@hive/plugin-sdk';
import type { ModuleContext } from '../../sdk.ts';
import { badRequest, HttpError, notFound } from '../../sdk.ts';
import type { ApprovalCenter } from './approvals.ts';
import { loadAppTools } from './apps.ts';
import { buildSystemPrompt, type PromptInput } from './prompt.ts';
import type { ProvidersServiceImpl } from './providers.ts';
import * as repo from './repo.ts';
import { materializeSkills, resolveSkills } from './skills.ts';
import { aggregateStatus } from './status.ts';
import { buildHiveTools } from './tools.ts';
import { RUNNER_SERVER, type AgentDetails } from './types.ts';
import type { WorkspaceInfo, WorkspaceManager } from './workspace.ts';

/**
 * Executes agent runs on the server runner (PLAN §4 / §4a): resolves the workspace, skills,
 * tools and system prompt, opens a provider session with the acting user's account, streams
 * events to the bus (topic `agent.run:<runId>`), persists the transcript, and keeps the agent's
 * sidebar status in sync. Device runners (Tauri sidecar) are the next iteration.
 */

const KEEP_FINISHED_MS = 10 * 60_000;

/** In-memory live run: buffers events for late subscribers and exposes the AgentRunHandle API. */
export class LiveRun implements AgentRunHandle {
  readonly runId: Id;
  readonly agentId: Id;
  readonly orgId: Id;
  readonly actingUserId: Id;
  readonly abort = new AbortController();
  readonly done: Promise<AgentRunResult>;
  readonly #buffer: AgentRunEvent[] = [];
  readonly #listeners = new Set<(e: AgentRunEvent) => void>();
  readonly #waiters = new Set<() => void>();
  #finished = false;
  #resolve!: (r: AgentRunResult) => void;
  status: RunStatus = 'queued';
  blocked = 0;
  session: ProviderSession | null = null;
  cancelReason: string | null = null;

  constructor(input: { runId: Id; agentId: Id; orgId: Id; actingUserId: Id }) {
    this.runId = input.runId;
    this.agentId = input.agentId;
    this.orgId = input.orgId;
    this.actingUserId = input.actingUserId;
    this.done = new Promise((resolve) => (this.#resolve = resolve));
  }

  get finished(): boolean {
    return this.#finished;
  }

  push(event: AgentRunEvent): void {
    this.#buffer.push(event);
    for (const l of this.#listeners) {
      try {
        l(event);
      } catch {
        /* listener errors never break a run */
      }
    }
    this.#wakeAll();
  }

  #wakeAll(): void {
    const waiters = [...this.#waiters];
    this.#waiters.clear();
    for (const w of waiters) w();
  }

  finish(result: AgentRunResult): void {
    this.#finished = true;
    this.status = result.status;
    this.#wakeAll();
    this.#resolve(result);
  }

  onEvent(listener: (event: AgentRunEvent) => void): () => void {
    this.#listeners.add(listener);
    return () => this.#listeners.delete(listener);
  }

  get events(): AsyncIterable<AgentRunEvent> {
    const self = this;
    return {
      async *[Symbol.asyncIterator]() {
        let i = 0;
        while (true) {
          while (i < self.#buffer.length) yield self.#buffer[i++]!;
          if (self.#finished) return;
          await new Promise<void>((resolve) => self.#waiters.add(resolve));
        }
      },
    };
  }

  async cancel(reason?: string): Promise<void> {
    if (this.#finished) return;
    this.cancelReason = reason ?? 'Anulowano';
    this.abort.abort();
    await this.session?.interrupt().catch(() => {});
  }
}

/** Drop `context.transcript` when the prompt already contains it. */
export function transcriptInPrompt(prompt: string, context: AgentRunContext): AgentRunContext {
  const t = context.transcript?.trim();
  if (!t) return context;
  const probe = t.slice(0, 200);
  if (!prompt.includes(probe)) return context;
  const { transcript: _t, ...rest } = context;
  return rest;
}

class RunError extends Error {
  override name = 'RunError';
}

export interface RunManagerDeps {
  ctx: ModuleContext;
  providers: ProvidersServiceImpl;
  approvals: ApprovalCenter;
  workspaces: WorkspaceManager;
}

export class RunManager {
  readonly #d: RunManagerDeps;
  readonly #live = new Map<Id, LiveRun>();
  readonly #statusLocks = new Map<Id, Promise<unknown>>();
  #closing = false;

  constructor(deps: RunManagerDeps) {
    this.#d = deps;
  }

  get(runId: Id): LiveRun | null {
    return this.#live.get(runId) ?? null;
  }

  activeCount(): number {
    return [...this.#live.values()].filter((r) => !r.finished).length;
  }

  async start(agentId: Id, options: RunAgentOptions): Promise<LiveRun> {
    const { ctx } = this.#d;
    if (this.#closing) throw new HttpError(503, 'shutting_down', 'Serwer jest zamykany');
    const agent = await repo.getAgent(ctx.db, agentId);
    if (!agent || agent.archivedAt) throw notFound('Nie znaleziono agenta');
    await ctx.auth.assertOrgRole(options.actingUserId, agent.orgId);
    const context: AgentRunContext = { ...(options.context ?? {}) };
    const runner = typeof context['runnerTarget'] === 'string' ? context['runnerTarget'] : agent.runnerTarget;
    if (runner !== RUNNER_SERVER) {
      throw badRequest('Uruchamianie agentów na urządzeniach (runner lokalny) będzie dostępne wkrótce — ustaw runner agenta na „Serwer”.');
    }
    if (context.projectId) {
      const project = await ctx.identity.getProject(context.projectId);
      if (!project || project.orgId !== agent.orgId) throw badRequest('Projekt nie należy do organizacji agenta');
    }
    const prompt = options.prompt.trim();
    if (!prompt) throw badRequest('Puste polecenie');

    const run = await repo.insertRun(ctx.db, {
      agentId,
      orgId: agent.orgId,
      actingUserId: options.actingUserId,
      prompt,
      context,
      provider: agent.provider,
      model: options.model ?? agent.model,
      runner,
    });
    const live = new LiveRun({ runId: run.id, agentId, orgId: agent.orgId, actingUserId: options.actingUserId });
    this.#live.set(run.id, live);
    if (options.signal) {
      if (options.signal.aborted) void live.cancel('Anulowano');
      else options.signal.addEventListener('abort', () => void live.cancel('Anulowano'), { once: true });
    }
    await ctx.bus.emit('agent.run.started', { runId: run.id, agentId, orgId: agent.orgId, actingUserId: options.actingUserId }, { audience: { org: agent.orgId } });
    void this.#execute(live, agent, { ...options, prompt, context }).catch((err: unknown) => ctx.log.error({ err, runId: run.id }, 'agent run crashed'));
    return live;
  }

  async cancel(runId: Id, reason?: string): Promise<boolean> {
    const live = this.#live.get(runId);
    if (!live || live.finished) return false;
    await live.cancel(reason);
    await this.#d.approvals.cancelRun(runId);
    return true;
  }

  async close(): Promise<void> {
    this.#closing = true;
    const active = [...this.#live.values()].filter((r) => !r.finished);
    await Promise.all(active.map((r) => this.cancel(r.runId, 'Serwer jest zamykany')));
    await Promise.race([Promise.all(active.map((r) => r.done)), new Promise((r) => setTimeout(r, 10_000))]);
  }

  /** Recompute the agent's raw status from its active runs (serialised per agent). */
  async refreshAgentStatus(agentId: Id, input: { runId: Id; finishedTurn?: boolean; reason?: string | null }): Promise<void> {
    const { ctx } = this.#d;
    const prev = this.#statusLocks.get(agentId) ?? Promise.resolve();
    const next = prev
      .catch(() => {})
      .then(async () => {
        const statuses = await repo.activeRunStatuses(ctx.db, agentId);
        const status = aggregateStatus(statuses, true);
        const row = await repo.setAgentStatus(ctx.db, agentId, {
          status,
          reason: status === 'done' ? (input.reason ?? null) : status === 'blocked' ? 'approval' : null,
          runId: input.runId,
          finishedTurn: input.finishedTurn ?? false,
        });
        if (row) {
          await ctx.bus.emit(
            'agent.status.changed',
            { agentId, orgId: row.orgId, status: row.status, runId: input.runId, ...(input.reason ? { reason: input.reason } : {}) },
            { audience: { org: row.orgId } },
          );
        }
      });
    this.#statusLocks.set(agentId, next);
    try {
      await next;
    } finally {
      if (this.#statusLocks.get(agentId) === next) this.#statusLocks.delete(agentId);
    }
  }

  async #execute(live: LiveRun, agent: AgentDetails, options: RunAgentOptions & { context: AgentRunContext }): Promise<void> {
    const { ctx, providers, approvals } = this.#d;
    const { runId } = live;
    let seq = 0;
    let persistChain: Promise<void> = Promise.resolve();
    const emit = (event: AgentRunEvent) => {
      live.push(event);
      void ctx.bus.emit('agent.run.event', { runId, agentId: agent.id, event }, { audience: { topic: `agent.run:${runId}` } });
      if (event.type === 'text_delta') return;
      const n = seq++;
      persistChain = persistChain.then(() => repo.insertRunEvent(ctx.db, runId, n, event)).catch((err: unknown) => ctx.log.warn({ err, runId }, 'persisting run event failed'));
    };
    const setStatus = async (status: RunStatus) => {
      live.status = status;
      await repo.updateRun(ctx.db, runId, { status });
      emit({ type: 'status', status });
      await this.refreshAgentStatus(agent.id, { runId });
    };

    let status: RunStatus = 'failed';
    let result: string | null = null;
    let error: string | null = null;
    let usage: TokenUsage | null = null;
    let session: ProviderSession | null = null;

    try {
      await setStatus('running');
      const account = await providers.status(options.actingUserId, agent.provider);
      if (!account.connected) {
        throw new RunError(
          account.error && account.error !== 'Wkrótce'
            ? `${account.error}`
            : `Osoba uruchamiająca agenta nie ma połączonego konta ${agent.provider === 'claude' ? 'Claude' : agent.provider} — połącz je w Ustawieniach → Konta AI.`,
        );
      }

      const workspace = await this.#workspace(agent, options);
      if (workspace.note) emit({ type: 'thinking', text: `Workspace: ${workspace.note}` });
      await repo.updateRun(ctx.db, runId, { cwd: workspace.cwd });

      const { found, missing } = await resolveSkills(agent.skills, { orgId: agent.orgId, marketplace: ctx.services.optional('marketplace'), catalogDir: ctx.config.catalogDir });
      const skills = await materializeSkills(workspace.cwd, found);
      if (missing.length) emit({ type: 'thinking', text: `Niedostępne skille: ${missing.join(', ')}` });

      const requestApproval = async (input: { kind: 'tool' | 'request'; title: string; detail: string; tool?: string | null; toolInput?: unknown }) => {
        live.blocked += 1;
        try {
          return await approvals.request(
            {
              runId,
              agentId: agent.id,
              orgId: agent.orgId,
              actingUserId: options.actingUserId,
              kind: input.kind,
              title: input.title,
              detail: input.detail,
              tool: input.tool ?? null,
              input: input.toolInput ?? null,
            },
            {
              signal: live.abort.signal,
              onCreated: async (approval) => {
                emit({ type: 'approval_request', requestId: approval.id, title: approval.title, ...(approval.detail ? { detail: approval.detail } : {}) });
                if (live.blocked === 1) await setStatus('blocked');
                await this.#notify(options.actingUserId, {
                  kind: 'approval',
                  title: `${agent.name} czeka na Twoją decyzję`,
                  body: approval.title,
                  link: `/agents/runs/${runId}`,
                });
              },
            },
          );
        } finally {
          live.blocked -= 1;
          if (live.blocked === 0 && !live.abort.signal.aborted) await setStatus('running');
        }
      };

      const toolContextBase = { orgId: agent.orgId, actingUserId: options.actingUserId, agentId: agent.id, runId, ...(options.context.projectId ? { projectId: options.context.projectId } : {}) };
      const hiveTools = buildHiveTools({
        services: ctx.services,
        agent,
        orgId: agent.orgId,
        actingUserId: options.actingUserId,
        runId,
        context: options.context,
        requestApproval: (r) => requestApproval({ kind: 'request', title: r.title, detail: r.detail }),
      });
      const apps = await loadAppTools(ctx, { orgId: agent.orgId, apps: agent.apps });
      for (const u of apps.unavailable) emit({ type: 'thinking', text: `Aplikacja ${u.slug} niedostępna: ${u.reason}` });
      const tools: ToolDefinition[] = [...hiveTools, ...apps.tools];

      const systemPrompt = buildSystemPrompt(await this.#promptInput(agent, options, workspace, skills, tools));
      const resumeSessionId =
        typeof options.context['conversationKey'] === 'string'
          ? await repo.findConversationSession(ctx.db, agent.id, options.actingUserId, options.context['conversationKey'])
          : null;

      const plugin = await providers.plugin(agent.provider);
      const userCtx = providers.userContext(options.actingUserId, agent.provider, live.abort.signal);
      session = await plugin.createSession(userCtx, {
        cwd: workspace.cwd,
        model: options.model ?? agent.model,
        systemPrompt,
        tools,
        toolContext: toolContextBase,
        permissionMode: agent.permissions,
        requestApproval: async (r) => (await requestApproval({ kind: 'tool', title: r.title, detail: '', tool: r.tool, toolInput: r.input })).approved,
        ...(resumeSessionId ? { resumeSessionId } : {}),
      });
      live.session = session;
      if (live.abort.signal.aborted) throw new RunError(live.cancelReason ?? 'Anulowano');

      let final: Extract<AgentRunEvent, { type: 'done' }> | null = null;
      let lastError: string | null = null;
      for await (const event of session.run(options.prompt, { signal: live.abort.signal })) {
        if (event.type === 'done') {
          final = event;
          continue;
        }
        if (event.type === 'status') continue; // the runner owns run status
        if (event.type === 'usage') usage = event.usage;
        if (event.type === 'error') lastError = event.message;
        emit(event);
      }
      result = final?.result ?? null;
      status = live.abort.signal.aborted ? 'cancelled' : (final?.status ?? (lastError ? 'failed' : 'succeeded'));
      if (status === 'failed') error = lastError ?? 'Uruchomienie agenta nie powiodło się';
      if (status === 'cancelled') error = live.cancelReason ?? 'Anulowano';
      await repo.updateRun(ctx.db, runId, { providerSessionId: session.id });
    } catch (err) {
      if (live.abort.signal.aborted) {
        status = 'cancelled';
        error = live.cancelReason ?? 'Anulowano';
      } else {
        status = 'failed';
        error = err instanceof Error ? err.message : String(err);
        if (!(err instanceof RunError) && !(err instanceof HttpError)) ctx.log.error({ err, runId }, 'agent run failed');
        emit({ type: 'error', message: error });
      }
    } finally {
      await session?.close().catch(() => {});
      await approvals.cancelRun(runId).catch(() => {});
    }

    emit({ type: 'done', result, status });
    await persistChain;
    await repo.updateRun(ctx.db, runId, { status, result, error, usage, finished: true, eventCount: seq });
    live.status = status;
    await this.refreshAgentStatus(agent.id, { runId, finishedTurn: true, reason: status === 'succeeded' ? null : status });
    await ctx.bus.emit('agent.run.finished', { runId, agentId: agent.id, status, result, error }, { audience: { org: agent.orgId } });
    live.finish({ runId, status, result, error });

    const fromChat = Boolean(options.context.channelId) || Boolean(options.context.workflowRunId);
    if (status === 'failed') {
      await this.#notify(options.actingUserId, { kind: 'agent', title: `${agent.name}: błąd`, body: error ?? '', link: `/agents/runs/${runId}` });
    } else if (status === 'succeeded' && !fromChat) {
      await this.#notify(options.actingUserId, { kind: 'agent', title: `${agent.name} skończył pracę`, body: (result ?? '').slice(0, 200), link: `/agents/runs/${runId}` });
    }
    setTimeout(() => {
      if (this.#live.get(runId) === live) this.#live.delete(runId);
    }, KEEP_FINISHED_MS).unref?.();
  }

  async #notify(userId: Id, n: { kind: 'approval' | 'agent'; title: string; body: string; link: string }): Promise<void> {
    await this.#d.ctx.bus.emit(
      'notification',
      { notification: { id: randomUUID(), kind: n.kind, title: n.title, body: n.body, link: n.link, createdAt: new Date().toISOString() } },
      { audience: { users: [userId] } },
    );
  }

  async #workspace(agent: AgentDetails, options: RunAgentOptions & { context: AgentRunContext }): Promise<WorkspaceInfo> {
    const { ctx, workspaces } = this.#d;
    if (options.cwd) return { cwd: options.cwd, kind: 'custom', branch: null };
    const taskId = options.context.taskId;
    // workflows mark non-coding steps (PRD, triage …) with workspace 'none'
    if (taskId && options.context.workspace !== 'none') {
      const task = await ctx.services
        .optional('tasks')
        ?.getTask(taskId)
        .catch(() => null);
      if (task && task.orgId === agent.orgId) {
        const project = await ctx.identity.getProject(task.projectId);
        if (project) {
          try {
            return await workspaces.forTask({ task: { id: task.id, number: task.number }, project });
          } catch (err) {
            const scratch = await workspaces.scratch(agent.id);
            return { ...scratch, note: `nie udało się przygotować git worktree (${err instanceof Error ? err.message : String(err)}) — używam katalogu roboczego agenta.` };
          }
        }
      }
    }
    return workspaces.scratch(agent.id);
  }

  async #promptInput(
    agent: AgentDetails,
    options: RunAgentOptions & { context: AgentRunContext },
    workspace: WorkspaceInfo,
    skills: { name: string; description: string }[],
    tools: ToolDefinition[],
  ): Promise<PromptInput> {
    const { ctx } = this.#d;
    const knowledge = ctx.services.optional('knowledge');
    const projectId = options.context.projectId ?? (agent.knowledgeScope.kind === 'project' ? agent.knowledgeScope.projectId : null);
    const safe = async <T>(fn: () => Promise<T>, fallback: T): Promise<T> => {
      try {
        return await fn();
      } catch (err) {
        ctx.log.warn({ err }, 'prompt context unavailable');
        return fallback;
      }
    };
    const [user, orgs, project, task, guidelines, userMemories, agentMemories] = await Promise.all([
      ctx.identity.getUser(options.actingUserId),
      safe(() => ctx.identity.listOrgs(options.actingUserId), []),
      projectId ? safe(() => ctx.identity.getProject(projectId), null) : Promise.resolve(null),
      options.context.taskId ? safe(async () => (await ctx.services.optional('tasks')?.getTask(options.context.taskId!)) ?? null, null) : Promise.resolve(null),
      knowledge ? safe(async () => (await knowledge.guidelinesFor(projectId, agent.orgId)).text, '') : Promise.resolve(''),
      knowledge ? safe(() => knowledge.recall({ orgId: agent.orgId, owner: { kind: 'user', id: options.actingUserId }, limit: 20 }), [] as MemoryItem[]) : Promise.resolve([] as MemoryItem[]),
      knowledge ? safe(() => knowledge.recall({ orgId: agent.orgId, owner: { kind: 'agent', id: agent.id }, limit: 20 }), [] as MemoryItem[]) : Promise.resolve([] as MemoryItem[]),
    ]);
    return {
      agent,
      user: user ? { name: user.name || user.email, email: user.email } : null,
      org: orgs.find((o) => o.id === agent.orgId) ?? null,
      project: project && project.orgId === agent.orgId ? { name: project.name, description: project.description, githubRepo: project.settings.githubRepo ?? null } : null,
      task: task && task.orgId === agent.orgId ? { number: task.number, title: task.title, description: task.description, status: task.status } : null,
      guidelines,
      userMemories,
      agentMemories,
      // chat already embeds the conversation in the prompt — don't repeat it in the system prompt
      context: transcriptInPrompt(options.prompt, options.context),
      skills,
      tools: tools.map((t) => ({ name: t.name, description: t.description })),
      workspace,
    };
  }
}
