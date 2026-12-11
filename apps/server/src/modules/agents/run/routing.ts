import { randomUUID } from 'node:crypto';
import {
  chooseReviewer as pickReviewer,
  limitPauseWindow,
  parseRunnerTarget,
  resolveRepoRoute,
  resolveRunPayer,
  resolveRunRunner,
  type AgentRunContext,
  type Id,
  type Project,
  type ProjectRepo,
  type ReviewerCandidate,
  type ReviewerChoice,
  type ReviewerSkip,
  type ReviewerSpec,
  type RunAgentOptions,
  type RunnerJob,
  type RunRunnerResolution,
} from '@hive/contracts';
import { agentServerMode, HttpError, sm } from '../../../sdk.ts';
import { capabilitiesFor } from '../policy.ts';
import * as repo from '../repo.ts';
import { askForRepo, isUuid, planRunRepo, type RunRepoPlan } from '../repo-routing.ts';
import { isUnattendedStart, runnerBlockedError, runnerChoice, runQueue } from '../runner-choice.ts';
import type { LiveRun, RunIO, RunManagerDeps } from '../runner.ts';
import { RUNNER_SERVER, type AgentDetails } from '../types.ts';
import type { WorkspaceInfo } from '../workspace.ts';
import { claudeImportOf, type DeviceBackend } from './backends/device.ts';
import { DeviceSerial, queuedDevices, queuedRunIds, SLOT_WAIT_EXPIRED } from './queue.ts';
import type { FinalizeOut, RunOptions, StoredRun } from './backends/backend.ts';

export interface RunRoutingDeps extends Pick<RunManagerDeps, 'ctx' | 'providers' | 'workspaces'> {
  device: Pick<DeviceBackend, 'dispatch' | 'runAttachments'>;
  rehydrate(runId: Id): Promise<{ live: LiveRun; agent: AgentDetails; run: StoredRun; io: RunIO } | null>;
  finalize(live: LiveRun, agent: AgentDetails, io: RunIO, out: FinalizeOut, options: Pick<RunAgentOptions, 'actingUserId'> & { context: AgentRunContext }): Promise<void>;
  executeOnServer(live: LiveRun, agent: AgentDetails, options: RunOptions, io: RunIO): Promise<void>;
  payerExhausted(live: LiveRun, agent: AgentDetails): Promise<string | null>;
}

export function serverAgents(d: Pick<RunRoutingDeps, 'ctx'>): boolean {
  return d.ctx.config.legacyServerRuntime;
}

async function placeRun(
  d: RunRoutingDeps,
  input: {
    payerId: Id;
    orgId: Id;
    agent: Pick<AgentDetails, 'runnerTarget'>;
    option: string | null | undefined;
    context: AgentRunContext;
  },
): Promise<RunRunnerResolution & { choice: string | null }> {
  const runners = d.ctx.services.optional('runners');
  const devices = runners ? await runners.runRunnerDevices(input.payerId, input.orgId) : [];
  const preferredDeviceId = runners ? await runners.preferredDeviceOf(input.payerId, input.orgId) : null;
  const serverMode = serverAgents(d);
  const unattended = isUnattendedStart(input.context);
  if (unattended && serverMode && !input.option?.trim()) return { kind: 'server', pick: 'server_mode', choice: null };
  const carried = typeof input.context['runnerTarget'] === 'string' ? input.context['runnerTarget'] : null;
  const choice = runnerChoice({
    option: input.option,
    context: input.option?.trim() ? null : carried,
    agent: input.agent.runnerTarget,
    ownDeviceIds: new Set(devices.filter((d) => d.ownerId === input.payerId).map((d) => d.id)),
    serverMode,
    unattended,
  });
  const resolution = resolveRunRunner({
    payerUserId: input.payerId,
    choice,
    preferredDeviceId,
    devices,
    start: unattended ? 'unattended' : 'attended',
    queue: runQueue(input.context),
    serverMode: agentServerMode(d.ctx.config),
  });
  return { ...resolution, choice };
}

async function chooseReviewer(d: RunRoutingDeps, agent: AgentDetails, spec: ReviewerSpec, payerId: Id, options: RunAgentOptions, context: AgentRunContext): Promise<ReviewerChoice> {
  const { ctx, providers } = d;
  const given = Array.isArray(context.authorModels) ? context.authorModels.filter((a) => a && typeof a.provider === 'string') : [];
  const fromTask = context.taskId && isUuid(context.taskId) ? await repo.codeAuthorsOfTask(ctx.db, context.taskId).catch(() => []) : [];
  const authors = [...given, ...fromTask];
  const taken = Array.isArray(context.otherReviewers) ? context.otherReviewers.filter((a) => a && typeof a.provider === 'string') : [];
  if (spec.kind === 'model') return pickReviewer({ spec, authors, agent, candidates: [] });
  const requested = options.runnerTarget?.trim() || (typeof context['runnerTarget'] === 'string' ? context['runnerTarget'] : '') || agent.runnerTarget || RUNNER_SERVER;
  const onServer = serverAgents(d) && parseRunnerTarget(requested)?.kind === 'server';
  const candidates: ReviewerCandidate[] = [];
  for (const p of (await providers.info()).filter((x) => x.available)) {
    const limits = (await providers.latestLimits([payerId], p.id).catch(() => null))?.get(payerId) ?? null;
    const hit = limitPauseWindow(limits);
    let skip: ReviewerSkip | undefined = hit ? { provider: p.id, why: 'limit', window: hit.label, usedPercent: hit.usedPercent } : undefined;
    if (!skip && onServer) {
      const account = await providers.serverStatus(payerId, p.id).catch(() => null);
      if (!account?.connected) skip = { provider: p.id, why: 'no_account' };
    }
    candidates.push({ id: p.id, models: p.models.map((m) => m.id), ...(skip ? { skip } : {}) });
  }
  return pickReviewer({ spec, authors, agent, candidates, taken });
}

async function resumeSession(d: RunRoutingDeps, agent: AgentDetails, options: RunAgentOptions & { context: AgentRunContext }, runner: string): Promise<string | null> {
  const { db } = d.ctx;
  if (!capabilitiesFor(options.context.provenance, options.actingUserId).resume) return null;
  const key = options.context['conversationKey'];
  const byKey = typeof key === 'string' ? await repo.findConversationSession(db, agent.id, options.actingUserId, key, agent.provider, runner) : null;
  if (byKey) return byKey;
  const from = options.context['resumeRunId'];
  return typeof from === 'string' ? repo.findRunSession(db, from, { agentId: agent.id, executorId: options.executorUserId ?? options.actingUserId, provider: agent.provider, runner }) : null;
}

async function routeRepo(
  d: RunRoutingDeps,
  agent: AgentDetails,
  options: RunAgentOptions & { context: AgentRunContext },
  plan: RunRepoPlan,
  live: LiveRun | undefined,
  io: RunIO | undefined,
): Promise<{ kind: 'repo'; repo: ProjectRepo | null } | { kind: 'unanswered'; reason: string }> {
  const { ctx } = d;
  if (plan.route.kind !== 'ambiguous') return { kind: 'repo', repo: plan.route.kind === 'resolved' ? plan.route.repo : null };
  if (!live) return { kind: 'unanswered', reason: 'the project has several repositories and none was chosen. Using the agent working directory.' };
  const outcome = await askForRepo(ctx, {
    agent,
    actingUserId: options.actingUserId,
    runId: live.runId,
    context: options.context,
    plan: plan as RunRepoPlan & { route: { kind: 'ambiguous' } },
    taskKey: null,
    signal: live.abort.signal,
    onAsked: async () => {
      io?.emit({ type: 'thinking', text: 'The project has several repositories: waiting for a person to choose where to work.' });
      await io?.setStatus('blocked');
    },
  });
  if (!live.abort.signal.aborted && !live.finished) await io?.setStatus('running');
  if (outcome.kind === 'unanswered') return { kind: 'unanswered', reason: `${outcome.reason}. Using the agent working directory (without a repository).` };
  const repo = outcome.repo;
  io?.emit({ type: 'thinking', text: `Repository: ${repo.name} (chosen by: ${outcome.by})` });
  const task = plan.task;
  if (task && !task.repoId) {
    await ctx.services
      .optional('agentTasks')
      ?.updateTask(task.id, { repoId: repo.id }, { kind: 'agent', id: agent.id })
      .catch((err: unknown) => ctx.log.warn({ err, taskId: task.id }, 'agents: could not save the chosen repository on the task'));
  }
  return { kind: 'repo', repo };
}

async function deviceRoute(
  d: RunRoutingDeps,
  agent: AgentDetails,
  options: RunAgentOptions & { context: AgentRunContext },
  live: LiveRun,
  io: RunIO,
): Promise<{ project: Project | null; repo: ProjectRepo | null; note: string | null }> {
  const { ctx } = d;
  const projectId = options.context.projectId ?? null;
  const contextProject = projectId ? await ctx.identity.getProject(projectId).catch(() => null) : null;
  const project = contextProject && contextProject.orgId === agent.orgId ? contextProject : null;
  if (options.context.workspace === 'none' || claudeImportOf(options.context)) return { project, repo: null, note: null };
  const plan = await planRunRepo(ctx, agent.orgId, options.context).catch((err: unknown) => {
    ctx.log.warn({ err }, 'agents: repository routing unavailable');
    return null;
  });
  if (plan) {
    const routed = await routeRepo(d, agent, options, plan, live, io);
    if (routed.kind === 'unanswered') return { project: null, repo: null, note: routed.reason };
    return { project: plan.project, repo: routed.repo, note: null };
  }
  if (!project) return { project: null, repo: null, note: null };
  const repos = await ctx.identity.listProjectRepos(project.id).catch(() => [] as ProjectRepo[]);
  const route = resolveRepoRoute({ repos });
  if (route.kind === 'resolved') return { project, repo: route.repo, note: null };
  if (route.kind === 'ambiguous') return { project: null, repo: null, note: 'the project has several repositories, and the run points to none. Using the agent working directory on the device.' };
  return { project, repo: null, note: null };
}

async function workspace(
  d: RunRoutingDeps,
  agent: AgentDetails,
  options: RunAgentOptions & { context: AgentRunContext },
  opts: { perUser?: boolean; live?: LiveRun; io?: RunIO } = {},
): Promise<WorkspaceInfo> {
  const { ctx, workspaces } = d;
  const owner = opts.perUser ? (options.executorUserId ?? options.actingUserId) : undefined;
  if (options.cwd) return { cwd: options.cwd, kind: 'custom', branch: null };
  const plan = await planRunRepo(ctx, agent.orgId, options.context).catch((err: unknown) => {
    ctx.log.warn({ err }, 'agents: repository routing unavailable');
    return null;
  });
  if (!plan) return workspaces.scratch(agent.id, owner);
  const { project, task } = plan;
  const fallback = async (reason: string): Promise<WorkspaceInfo> => ({ ...(await workspaces.scratch(agent.id, owner)), note: reason });
  try {
    const routed = await routeRepo(d, agent, options, plan, opts.live, opts.io);
    if (routed.kind === 'unanswered') return await fallback(routed.reason);
    const repo = routed.repo;
    const github = await ctx.services
      .optional('github')
      ?.access(agent.orgId, project.id)
      .catch(() => null);
    const access = github ? (repo ? { token: github.token } : github) : undefined;
    const info = task
      ? await workspaces.forTask({ task: { id: task.id, number: task.number }, project, repo, ...(access ? { github: access } : {}), ...(owner ? { owner } : {}) })
      : repo
        ? await workspaces.forRun({ runId: opts.live?.runId ?? randomUUID(), project, repo, ...(access ? { github: access } : {}), ...(owner ? { owner } : {}) })
        : await workspaces.scratch(agent.id, owner);
    return repo ? { ...info, repoId: repo.id } : info;
  } catch (err) {
    return fallback(`could not prepare a git worktree (${err instanceof Error ? err.message : String(err)}). Using the agent working directory.`);
  }
}

async function resume(d: RunRoutingDeps, runId: Id): Promise<boolean> {
  const { ctx } = d;
  const h = await d.rehydrate(runId);
  if (!h || h.run.status !== 'waiting_for_runner') throw new HttpError(409, 'not_waiting', sm('runNotWaitingDevice'));
  const job = await repo.getRunnerJob(ctx.db, runId);
  if (!job) throw new HttpError(409, 'no_job', sm('noJobDataMoveRunServer'));
  const options = { actingUserId: h.run.actingUserId, context: h.run.context };
  const anyDevice = h.run.context['requestedRunner'] === 'my-device';
  const placed = await placeRun(d, {
    payerId: resolveRunPayer(h.run).userId,
    orgId: h.run.orgId,
    agent: h.agent,
    option: anyDevice ? 'my-device' : h.run.runner,
    context: h.run.context,
  });
  if (placed.kind === 'blocked') {
    const error = runnerBlockedError(placed.reason, runQueue(h.run.context));
    h.io.emit({ type: 'error', message: error });
    await d.finalize(h.live, h.agent, h.io, { status: 'failed', result: null, error, usage: null }, options);
    return false;
  }
  if (placed.kind === 'server') return false;
  const exhausted = await d.payerExhausted(h.live, h.agent);
  if (exhausted) {
    h.io.emit({ type: 'error', message: exhausted });
    await d.finalize(h.live, h.agent, h.io, { status: 'failed', result: null, error: exhausted, usage: null }, options);
    return false;
  }
  let target = h.run.runner;
  if (`device:${placed.deviceId}` !== target) {
    target = `device:${placed.deviceId}`;
    await repo.updateRun(ctx.db, runId, { runner: target });
  }
  const fresh: RunnerJob = job.attachments?.length ? { ...job, attachments: d.device.runAttachments(job.attachments.map((a) => ({ ...a, url: a.url.split('?')[0]! }))) } : job;
  return d.device.dispatch(h.live, h.agent, h.io, fresh, target, options);
}

async function expireRunnerWaits(d: RunRoutingDeps, now: Date = new Date()): Promise<number> {
  const { ctx } = d;
  let blocked = 0;
  for (const runId of await repo.expiredRunnerWaits(ctx.db, now)) {
    try {
      const h = await d.rehydrate(runId);
      if (!h || h.run.status !== 'waiting_for_runner' || h.live.finished) continue;
      const error =
        h.run.runnerWaitReason === 'busy' ? SLOT_WAIT_EXPIRED : runnerBlockedError('wait_expired', runQueue(h.run.context), { continuation: h.run.context.continuation?.session === 'same' });
      h.io.emit({ type: 'error', message: error });
      await d.finalize(h.live, h.agent, h.io, { status: 'failed', result: null, error, usage: null }, { actingUserId: h.run.actingUserId, context: h.run.context });
      blocked++;
    } catch (err) {
      ctx.log.warn({ err, runId }, 'blocking a run that waited for a device failed');
    }
  }
  return blocked;
}

async function moveToServer(d: RunRoutingDeps, runId: Id): Promise<void> {
  const { ctx } = d;
  if (!serverAgents(d)) throw new HttpError(409, 'server_disabled', sm('serverAgentsOff'));
  const h = await d.rehydrate(runId);
  if (!h || h.run.status !== 'waiting_for_runner') throw new HttpError(409, 'not_waiting', sm('runNotWaitingDevice'));
  await repo.updateRun(ctx.db, runId, { runner: RUNNER_SERVER });
  h.io.emit({ type: 'thinking', text: 'Moved to the server.' });
  const options = {
    prompt: h.run.prompt,
    actingUserId: h.run.actingUserId,
    executorUserId: h.live.executorUserId,
    context: h.run.context,
    ...(h.run.model ? { model: h.run.model } : {}),
  };
  void d.executeOnServer(h.live, h.agent, options, h.io).catch((err: unknown) => ctx.log.error({ err, runId }, 'agent run crashed'));
}

async function onDeviceOnline(d: RunRoutingDeps, serial: DeviceSerial, device: { id: Id; ownerId: Id; orgId: Id }): Promise<number> {
  return serial.run(device.id, async () => {
    const ids = await repo.waitingRunsFor(d.ctx.db, { deviceId: device.id, ownerId: device.ownerId, orgId: device.orgId });
    let started = 0;
    for (const id of ids) {
      try {
        if (await resume(d, id)) started++;
      } catch (err) {
        d.ctx.log.warn({ err, runId: id }, 'resuming waiting run failed');
      }
    }
    return started;
  });
}

async function startQueued(d: RunRoutingDeps, deviceId: Id): Promise<number> {
  const runners = d.ctx.services.optional('runners');
  let started = 0;
  for (const id of await queuedRunIds(d.ctx.db, `device:${deviceId}`)) {
    const free = runners?.freeSlots(deviceId) ?? null;
    if (!runners?.deviceRunner(deviceId)?.isAvailable() || free === 0) break;
    const ok = await resume(d, id).catch((err: unknown) => {
      d.ctx.log.warn({ err, runId: id }, 'starting a queued run failed');
      return false;
    });
    if (ok) started++;
    else if ((await repo.getRun(d.ctx.db, id))?.status === 'waiting_for_runner') break;
    if (free === null) break;
  }
  return started;
}

async function drainQueues(d: RunRoutingDeps, serial: DeviceSerial, deviceId?: Id): Promise<number> {
  let started = 0;
  for (const id of deviceId ? [deviceId] : await queuedDevices(d.ctx.db)) {
    started += await serial
      .run(id, () => startQueued(d, id))
      .catch((err: unknown) => {
        d.ctx.log.warn({ err, deviceId: id }, 'starting queued runs failed');
        return 0;
      });
  }
  return started;
}

export function createRunRouting(d: RunRoutingDeps) {
  const serial = new DeviceSerial();
  return {
    placeRun: (input: Parameters<typeof placeRun>[1]) => placeRun(d, input),
    chooseReviewer: (agent: AgentDetails, spec: ReviewerSpec, payerId: Id, options: RunAgentOptions, context: AgentRunContext) => chooseReviewer(d, agent, spec, payerId, options, context),
    resumeSession: (agent: AgentDetails, options: RunOptions, runner: string) => resumeSession(d, agent, options, runner),
    deviceRoute: (agent: AgentDetails, options: RunOptions, live: LiveRun, io: RunIO) => deviceRoute(d, agent, options, live, io),
    workspace: (agent: AgentDetails, options: RunOptions, opts?: { perUser?: boolean; live?: LiveRun; io?: RunIO }) => workspace(d, agent, options, opts),
    resume: (runId: Id) => resume(d, runId),
    expireRunnerWaits: (now?: Date) => expireRunnerWaits(d, now),
    moveToServer: (runId: Id) => moveToServer(d, runId),
    onDeviceOnline: (device: { id: Id; ownerId: Id; orgId: Id }) => onDeviceOnline(d, serial, device),
    drainQueues: (deviceId?: Id) => drainQueues(d, serial, deviceId),
  };
}

export type RunRouting = ReturnType<typeof createRunRouting>;
