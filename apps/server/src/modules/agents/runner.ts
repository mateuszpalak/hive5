import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { parseRunnerTarget, type AgentRunContext, type AgentRunEvent, type AgentRunHandle, type AgentRunResult, type Id, type MemoryItem, type RunAgentOptions, type Runner, type RunnerExecution, type RunnerJob, type RunnerSink, type RunStatus, type TokenUsage } from '@hive/contracts';
import type { ProviderSession, ToolDefinition } from '@hive/plugin-sdk';
import type { ModuleContext } from '../../sdk.ts';
import { badRequest, HttpError, notFound, REPO_ROOT } from '../../sdk.ts';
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
  /** device runs: the execution on the device (steer / interrupt) */
  execution: RunnerExecution | null = null;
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
    await this.execution?.interrupt(this.cancelReason).catch(() => {});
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

/**
 * Filesystem policy for an agent run: only the workspace is reachable; the data dir (other users'
 * Claude logins, other workspaces), the server checkout, the secrets file and process info never are.
 */
export function agentSandbox(config: Pick<ModuleContext['config'], 'dataDir' | 'pluginsDir' | 'catalogDir' | 'secretsFile'>, workspace: Pick<WorkspaceInfo, 'cwd'>): { allowedRoots: string[]; deniedPaths: string[] } {
  return {
    allowedRoots: [workspace.cwd],
    deniedPaths: [config.dataDir, join(config.dataDir, 'users'), REPO_ROOT, config.pluginsDir, config.catalogDir, ...(config.secretsFile ? [config.secretsFile] : []), '/app', '/data'],
  };
}

/**
 * Server runner: executes a turn with a provider session in this process and reports through
 * the same `RunnerSink` (event format) as device runners. Preparation (workspace, tools, skills,
 * approvals) happens in RunManager because it needs the server's services.
 */
export class ServerRunner implements Runner {
  readonly id = 'server';
  readonly kind = 'server' as const;
  readonly #session: ProviderSession;
  readonly #signal: AbortSignal;

  constructor(session: ProviderSession, signal: AbortSignal) {
    this.#session = session;
    this.#signal = signal;
  }

  isAvailable(): boolean {
    return true;
  }

  async start(job: Pick<RunnerJob, 'runId' | 'prompt'>, sink: RunnerSink): Promise<RunnerExecution> {
    const session = this.#session;
    const signal = this.#signal;
    void (async () => {
      let final: Extract<AgentRunEvent, { type: 'done' }> | null = null;
      let lastError: string | null = null;
      try {
        for await (const event of session.run(job.prompt, { signal })) {
          if (event.type === 'done') {
            final = event;
            continue;
          }
          if (event.type === 'status') continue; // the run manager owns run status
          if (event.type === 'error') lastError = event.message;
          sink.event(event);
        }
        const status: RunStatus = signal.aborted ? 'cancelled' : (final?.status ?? (lastError ? 'failed' : 'succeeded'));
        sink.done({ status, result: final?.result ?? null, error: status === 'failed' ? (lastError ?? 'Uruchomienie agenta nie powiodło się') : null, providerSessionId: session.id });
      } catch (err) {
        if (signal.aborted) sink.done({ status: 'cancelled', result: null, error: 'Anulowano' });
        else {
          const message = err instanceof Error ? err.message : String(err);
          sink.event({ type: 'error', message });
          sink.done({ status: 'failed', result: null, error: message });
        }
      }
    })();
    return {
      steer: async () => {
        throw new HttpError(409, 'not_steerable', 'Przebieg na serwerze nie obsługuje korekty w trakcie tury');
      },
      interrupt: async () => {
        await session.interrupt().catch(() => {});
      },
    };
  }
}

interface RunIO {
  emit(event: AgentRunEvent): void;
  setStatus(status: RunStatus): Promise<void>;
  flush(): Promise<void>;
  seq(): number;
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
  readonly #ios = new Map<Id, RunIO>();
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
    const requested = typeof context['runnerTarget'] === 'string' && context['runnerTarget'] ? context['runnerTarget'] : agent.runnerTarget || RUNNER_SERVER;
    const target = parseRunnerTarget(requested);
    if (!target) throw badRequest('Niepoprawny runner — dozwolone: server, my-device, device:<id>');
    let runner = RUNNER_SERVER;
    if (target.kind !== 'server') {
      const runners = ctx.services.optional('runners');
      if (!runners) throw badRequest('Uruchamianie na urządzeniach jest niedostępne na tym serwerze — ustaw runner „Serwer”.');
      const resolved = await runners.resolveDevice(options.actingUserId, agent.orgId, requested);
      if (!resolved) {
        throw badRequest(
          target.kind === 'my-device'
            ? 'Nie masz zarejestrowanego urządzenia — dodaj je w Ustawienia → Urządzenia albo ustaw runner „Serwer”.'
            : 'Nie masz dostępu do tego urządzenia (albo zostało usunięte).',
        );
      }
      runner = `device:${resolved.deviceId}`;
      if (target.kind === 'my-device') context['requestedRunner'] = 'my-device';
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
    let live = this.#live.get(runId);
    if (!live || live.status === 'waiting_for_runner') {
      // a waiting run has nothing executing: finish it right away (also after a restart)
      const h = await this.#rehydrate(runId);
      if (h && h.run.status === 'waiting_for_runner' && !h.live.finished) {
        h.live.cancelReason = reason ?? 'Anulowano';
        await this.#finalize(h.live, h.agent, h.io, { status: 'cancelled', result: null, error: h.live.cancelReason, usage: null }, { actingUserId: h.run.actingUserId, context: h.run.context });
        return true;
      }
      live = this.#live.get(runId);
    }
    if (!live || live.finished) return false;
    await live.cancel(reason);
    await this.#d.approvals.cancelRun(runId);
    if (live.execution) {
      // the device confirms with run.done; don't hang forever if it never does
      const execLive = live;
      setTimeout(() => {
        if (execLive.finished) return;
        const io = this.#ios.get(runId);
        void repo.getRun(this.#d.ctx.db, runId).then(async (run) => {
          const agent = run ? await repo.getAgent(this.#d.ctx.db, run.agentId) : null;
          if (run && agent && io && !execLive.finished) {
            execLive.execution = null;
            await this.#finalize(execLive, agent, io, { status: 'cancelled', result: null, error: execLive.cancelReason ?? 'Anulowano', usage: null }, { actingUserId: run.actingUserId, context: run.context });
          }
        });
      }, 15_000).unref?.();
    }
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
          reason: status === 'done' ? (input.reason ?? null) : status === 'blocked' ? (statuses.includes('blocked') ? 'approval' : 'waiting_for_runner') : null,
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

  /** Event/status plumbing shared by the server and device runners (same event format everywhere). */
  #io(live: LiveRun, agent: Pick<AgentDetails, 'id'>, startSeq = 0): RunIO {
    const { ctx } = this.#d;
    const { runId } = live;
    let seq = startSeq;
    let persistChain: Promise<void> = Promise.resolve();
    const io: RunIO = {
      emit: (event: AgentRunEvent) => {
        live.push(event);
        void ctx.bus.emit('agent.run.event', { runId, agentId: agent.id, event }, { audience: { topic: `agent.run:${runId}` } });
        if (event.type === 'text_delta') return;
        const n = seq++;
        persistChain = persistChain.then(() => repo.insertRunEvent(ctx.db, runId, n, event)).catch((err: unknown) => ctx.log.warn({ err, runId }, 'persisting run event failed'));
      },
      setStatus: async (status: RunStatus) => {
        live.status = status;
        await repo.updateRun(ctx.db, runId, { status });
        io.emit({ type: 'status', status });
        await this.refreshAgentStatus(agent.id, { runId });
      },
      flush: () => persistChain,
      seq: () => seq,
    };
    return io;
  }

  async #execute(live: LiveRun, agent: AgentDetails, options: RunAgentOptions & { context: AgentRunContext }): Promise<void> {
    const run = await repo.getRun(this.#d.ctx.db, live.runId);
    const io = this.#io(live, agent);
    this.#ios.set(live.runId, io);
    if (run && run.runner.startsWith('device:')) return this.#executeOnDevice(live, agent, options, io);
    return this.#executeOnServer(live, agent, options, io);
  }

  /** Finish a run: final event, persisted row, agent status, bus + notifications. */
  async #finalize(
    live: LiveRun,
    agent: AgentDetails,
    io: RunIO,
    out: { status: RunStatus; result: string | null; error: string | null; usage: TokenUsage | null; providerSessionId?: string | null },
    options: Pick<RunAgentOptions, 'actingUserId'> & { context: AgentRunContext },
  ): Promise<void> {
    const { ctx } = this.#d;
    const { runId } = live;
    if (live.finished) return;
    const { status, result, error, usage } = out;
    io.emit({ type: 'done', result, status });
    await io.flush();
    if (out.providerSessionId !== undefined) await repo.updateRun(ctx.db, runId, { providerSessionId: out.providerSessionId });
    await repo.updateRun(ctx.db, runId, { status, result, error, usage, finished: true, eventCount: io.seq() });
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
      if (this.#live.get(runId) === live) {
        this.#live.delete(runId);
        this.#ios.delete(runId);
      }
    }, KEEP_FINISHED_MS).unref?.();
  }

  async #executeOnServer(live: LiveRun, agent: AgentDetails, options: RunAgentOptions & { context: AgentRunContext }, io: RunIO): Promise<void> {
    const { ctx, providers, approvals } = this.#d;
    const { runId } = live;
    const { emit, setStatus } = io;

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
        sandbox: agentSandbox(ctx.config, workspace),
        ...(workspace.env ? { env: workspace.env } : {}),
        requestApproval: async (r) => (await requestApproval({ kind: 'tool', title: r.title, detail: '', tool: r.tool, toolInput: r.input })).approved,
        ...(resumeSessionId ? { resumeSessionId } : {}),
      });
      live.session = session;
      if (live.abort.signal.aborted) throw new RunError(live.cancelReason ?? 'Anulowano');

      // the server runner implements the same Runner contract as device runners
      const outcome = await new Promise<{ status: RunStatus; result: string | null; error: string | null }>((resolve, reject) => {
        new ServerRunner(session!, live.abort.signal)
          .start({ runId, prompt: options.prompt } as RunnerJob, {
            event: (event) => {
              if (event.type === 'usage') usage = event.usage;
              emit(event);
            },
            done: (r) => resolve(r),
          })
          .catch(reject);
      });
      result = outcome.result;
      status = live.abort.signal.aborted ? 'cancelled' : outcome.status;
      error = status === 'cancelled' ? (live.cancelReason ?? 'Anulowano') : outcome.error;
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

    await this.#finalize(live, agent, io, { status, result, error, usage }, options);
  }

  // ---- device runners (PLAN §4a) ------------------------------------------------------------------

  /** Prepare the job on the server (instructions, guidelines, memories) and hand it to the device. */
  async #executeOnDevice(live: LiveRun, agent: AgentDetails, options: RunAgentOptions & { context: AgentRunContext }, io: RunIO): Promise<void> {
    const { ctx } = this.#d;
    try {
      const run = await repo.getRun(ctx.db, live.runId);
      if (!run) return;
      const tools = buildHiveTools({
        services: ctx.services,
        agent,
        orgId: agent.orgId,
        actingUserId: options.actingUserId,
        runId: live.runId,
        context: options.context,
        requestApproval: async () => ({ status: 'cancelled', approved: false, comment: null, decidedBy: null }),
      });
      const workspace: WorkspaceInfo = { cwd: 'lokalne repozytorium projektu na urządzeniu', kind: 'custom', branch: null };
      const systemPrompt = buildSystemPrompt(await this.#promptInput(agent, options, workspace, [], tools));
      const resumeSessionId =
        typeof options.context['conversationKey'] === 'string'
          ? await repo.findConversationSession(ctx.db, agent.id, options.actingUserId, options.context['conversationKey'])
          : null;
      const job: RunnerJob = {
        runId: live.runId,
        agentId: agent.id,
        orgId: agent.orgId,
        actingUserId: options.actingUserId,
        prompt: options.prompt,
        systemPrompt,
        provider: agent.provider,
        model: options.model ?? agent.model,
        permissionMode: agent.permissions,
        projectId: options.context.projectId ?? null,
        taskId: options.context.taskId ?? null,
        resumeSessionId,
      };
      await repo.updateRun(ctx.db, live.runId, { runnerJob: job });
      await this.#dispatch(live, agent, io, job, run.runner, options);
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err);
      ctx.log.error({ err, runId: live.runId }, 'device run preparation failed');
      io.emit({ type: 'error', message: error });
      await this.#finalize(live, agent, io, { status: 'failed', result: null, error, usage: null }, options);
    }
  }

  /** Send the job to its device, or park the run in `waiting_for_runner` when the device is offline. */
  async #dispatch(live: LiveRun, agent: AgentDetails, io: RunIO, job: RunnerJob, runnerTarget: string, options: Pick<RunAgentOptions, 'actingUserId'> & { context: AgentRunContext }): Promise<boolean> {
    const { ctx } = this.#d;
    const deviceId = runnerTarget.startsWith('device:') ? runnerTarget.slice('device:'.length) : null;
    const runner = deviceId ? (ctx.services.optional('runners')?.deviceRunner(deviceId) ?? null) : null;
    if (!runner || !runner.isAvailable()) {
      if (live.status !== 'waiting_for_runner') {
        await io.setStatus('waiting_for_runner');
        io.emit({ type: 'thinking', text: 'Urządzenie jest offline — przebieg wystartuje, gdy wróci online (albo przenieś go na serwer).' });
        await this.#notify(options.actingUserId, { kind: 'agent', title: `${agent.name} czeka na Twoje urządzenie`, body: 'Włącz aplikację Hive na urządzeniu albo przenieś przebieg na serwer.', link: `/agents/runs/${live.runId}` });
      }
      return false;
    }
    let usage: TokenUsage | null = null;
    await io.setStatus('running');
    live.execution = await runner.start(job, {
      event: (event) => {
        if (event.type === 'status' || event.type === 'done') return;
        if (event.type === 'usage') usage = event.usage;
        io.emit(event);
      },
      done: (r) => {
        live.execution = null;
        const status = live.abort.signal.aborted && r.status !== 'succeeded' ? 'cancelled' : r.status;
        void this.#finalize(live, agent, io, { status, result: r.result, error: status === 'cancelled' ? (live.cancelReason ?? r.error ?? 'Anulowano') : r.error, usage, ...(r.providerSessionId !== undefined ? { providerSessionId: r.providerSessionId } : {}) }, options).catch((err) =>
          ctx.log.error({ err, runId: live.runId }, 'finishing device run failed'),
        );
      },
    });
    return true;
  }

  /** In-memory handle for a persisted run (after a restart the waiting run only exists in the DB). */
  async #rehydrate(runId: Id): Promise<{ live: LiveRun; agent: AgentDetails; run: NonNullable<Awaited<ReturnType<typeof repo.getRun>>>; io: RunIO } | null> {
    const { ctx } = this.#d;
    const run = await repo.getRun(ctx.db, runId);
    if (!run) return null;
    const agent = await repo.getAgent(ctx.db, run.agentId);
    if (!agent) return null;
    let live = this.#live.get(runId);
    let io = live ? this.#ios.get(runId) : undefined;
    if (!live) {
      live = new LiveRun({ runId, agentId: run.agentId, orgId: run.orgId, actingUserId: run.actingUserId });
      live.status = run.status;
      this.#live.set(runId, live);
    }
    if (!io) {
      io = this.#io(live, agent, await repo.maxEventSeq(ctx.db, runId));
      this.#ios.set(runId, io);
    }
    return { live, agent, run, io };
  }

  /** Waiting run → its device (or, for `my-device`, any online device of the user). */
  async resume(runId: Id): Promise<boolean> {
    const { ctx } = this.#d;
    const h = await this.#rehydrate(runId);
    if (!h || h.run.status !== 'waiting_for_runner') throw new HttpError(409, 'not_waiting', 'Ten przebieg nie czeka na urządzenie');
    const job = await repo.getRunnerJob(ctx.db, runId);
    if (!job) throw new HttpError(409, 'no_job', 'Brak danych zlecenia — przenieś przebieg na serwer');
    let target = h.run.runner;
    if (h.run.context['requestedRunner'] === 'my-device') {
      const online = await ctx.services.optional('runners')?.onlineDeviceOf(h.run.actingUserId, h.run.orgId);
      if (online && `device:${online}` !== target) {
        target = `device:${online}`;
        await repo.updateRun(ctx.db, runId, { runner: target });
      }
    }
    return this.#dispatch(h.live, h.agent, h.io, job, target, { actingUserId: h.run.actingUserId, context: h.run.context });
  }

  /** Waiting run → execute it on the server runner instead. */
  async moveToServer(runId: Id): Promise<void> {
    const { ctx } = this.#d;
    const h = await this.#rehydrate(runId);
    if (!h || h.run.status !== 'waiting_for_runner') throw new HttpError(409, 'not_waiting', 'Ten przebieg nie czeka na urządzenie');
    await repo.updateRun(ctx.db, runId, { runner: RUNNER_SERVER });
    h.io.emit({ type: 'thinking', text: 'Przeniesiono na serwer.' });
    const options = { prompt: h.run.prompt, actingUserId: h.run.actingUserId, context: h.run.context, ...(h.run.model ? { model: h.run.model } : {}) };
    void this.#executeOnServer(h.live, h.agent, options, h.io).catch((err: unknown) => ctx.log.error({ err, runId }, 'agent run crashed'));
  }

  /** A device came online: start the runs that were waiting for it. */
  async onDeviceOnline(device: { id: Id; ownerId: Id; orgId: Id }): Promise<number> {
    const ids = await repo.waitingRunsFor(this.#d.ctx.db, { deviceId: device.id, ownerId: device.ownerId, orgId: device.orgId });
    let started = 0;
    for (const id of ids) {
      try {
        if (await this.resume(id)) started++;
      } catch (err) {
        this.#d.ctx.log.warn({ err, runId: id }, 'resuming waiting run failed');
      }
    }
    return started;
  }

  /** Extra instruction for a device run in progress (server runs are turn based). */
  async steer(runId: Id, text: string): Promise<void> {
    const live = this.#live.get(runId);
    if (!live?.execution) throw new HttpError(409, 'not_steerable', 'Można korygować tylko przebieg trwający na urządzeniu');
    await live.execution.steer(text);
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
            const github = await ctx.services
              .optional('automations')
              ?.githubAccess(agent.orgId, project.id)
              .catch(() => null);
            return await workspaces.forTask({ task: { id: task.id, number: task.number }, project, ...(github ? { github } : {}) });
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
