import {
  chooseReviewer as pickReviewer,
  limitPauseWindow,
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
  isUuid,
} from '@hive/contracts';
import { HttpError, sm } from '../../../sdk.ts';
import { capabilitiesFor } from '../policy.ts';
import * as repo from '../repo.ts';
import { askForRepo, planRunRepo, type RunRepoPlan } from '../repo-routing.ts';
import { isUnattendedStart, runnerBlockedError, runnerChoice, runQueue } from '../runner-choice.ts';
import type { LiveRun, RunIO, RunManagerDeps } from '../runner.ts';
import type { AgentDetails } from '../types.ts';
import { claudeImportOf, type DeviceBackend } from './backends/device.ts';
import { KeyedSerial, queuedDevices, queuedRunIds, SLOT_WAIT_EXPIRED } from './queue.ts';
import type { FinalizeOut, RunOptions, StoredRun } from './backends/backend.ts';

export interface RunRoutingDeps extends Pick<RunManagerDeps, 'ctx' | 'providers'> {
  device: Pick<DeviceBackend, 'dispatchWaiting' | 'runAttachments'>;
  rehydrate(runId: Id): Promise<{ live: LiveRun; agent: AgentDetails; run: StoredRun; io: RunIO } | null>;
  finalize(live: LiveRun, agent: AgentDetails, io: RunIO, out: FinalizeOut, options: Pick<RunAgentOptions, 'actingUserId'> & { context: AgentRunContext }): Promise<void>;
  payerExhausted(live: LiveRun, agent: AgentDetails): Promise<string | null>;
}

async function placeRun(
  d: RunRoutingDeps,
  input: {
    payerId: Id;
    orgId: Id;
    option: string | null | undefined;
    context: AgentRunContext;
  },
): Promise<RunRunnerResolution & { choice: string | null }> {
  const runners = d.ctx.services.optional('runners');
  const devices = runners ? await runners.runRunnerDevices(input.payerId, input.orgId) : [];
  const preferredDeviceId = runners ? await runners.preferredDeviceOf(input.payerId, input.orgId) : null;
  const unattended = isUnattendedStart(input.context);
  const carried = typeof input.context['runnerTarget'] === 'string' ? input.context['runnerTarget'] : null;
  const choice = runnerChoice({
    option: input.option,
    context: input.option?.trim() ? null : carried,
    ownDeviceIds: new Set(devices.filter((d) => d.ownerId === input.payerId).map((d) => d.id)),
    unattended,
  });
  const resolution = resolveRunRunner({
    payerUserId: input.payerId,
    choice,
    preferredDeviceId,
    devices,
    start: unattended ? 'unattended' : 'attended',
    queue: runQueue(input.context),
  });
  return { ...resolution, choice };
}

async function chooseReviewer(d: RunRoutingDeps, agent: AgentDetails, spec: ReviewerSpec, payerId: Id, context: AgentRunContext): Promise<ReviewerChoice> {
  const { ctx, providers } = d;
  const given = Array.isArray(context.authorModels) ? context.authorModels.filter((a) => a && typeof a.provider === 'string') : [];
  const fromTask = isUuid(context.taskId) ? await repo.codeAuthorsOfTask(ctx.db, context.taskId).catch(() => []) : [];
  const authors = [...given, ...fromTask];
  const taken = Array.isArray(context.otherReviewers) ? context.otherReviewers.filter((a) => a && typeof a.provider === 'string') : [];
  if (spec.kind === 'model') return pickReviewer({ spec, authors, agent, candidates: [] });
  const candidates: ReviewerCandidate[] = [];
  for (const p of (await providers.info()).filter((x) => x.available)) {
    const limits = (await providers.latestLimits([payerId], p.id).catch(() => null))?.get(payerId) ?? null;
    const hit = limitPauseWindow(limits);
    const skip: ReviewerSkip | undefined = hit ? { provider: p.id, why: 'limit', window: hit.label, usedPercent: hit.usedPercent } : undefined;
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

const PROJECT_REPO_AMBIGUOUS = 'the project has several repositories, and the run points to none (choose one with the repository chip in the message composer). Using the agent working directory.';

async function routeRepo(
  d: RunRoutingDeps,
  agent: AgentDetails,
  options: RunAgentOptions & { context: AgentRunContext },
  plan: RunRepoPlan,
  live: LiveRun,
  io: RunIO,
): Promise<{ kind: 'repo'; repo: ProjectRepo | null } | { kind: 'unanswered'; reason: string }> {
  const { ctx } = d;
  if (plan.route.kind !== 'ambiguous') return { kind: 'repo', repo: plan.route.kind === 'resolved' ? plan.route.repo : null };
  if (plan.source === 'project') return { kind: 'unanswered', reason: PROJECT_REPO_AMBIGUOUS };
  const outcome = await askForRepo(ctx, {
    agent,
    actingUserId: options.actingUserId,
    runId: live.runId,
    context: options.context,
    plan: plan as RunRepoPlan & { route: { kind: 'ambiguous' } },
    taskKey: null,
    signal: live.abort.signal,
    onAsked: async () => {
      io.emit({ type: 'thinking', text: 'The project has several repositories: waiting for a person to choose where to work.' });
      await io.setStatus('blocked');
    },
  });
  if (!live.abort.signal.aborted && !live.finished) await io.setStatus('running');
  if (outcome.kind === 'unanswered') return { kind: 'unanswered', reason: `${outcome.reason}. Using the agent working directory (without a repository).` };
  const repo = outcome.repo;
  io.emit({ type: 'thinking', text: `Repository: ${repo.name} (chosen by: ${outcome.by})` });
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
  if (!plan) return { project, repo: null, note: null };
  const routed = await routeRepo(d, agent, options, plan, live, io);
  if (routed.kind === 'unanswered') return { project: null, repo: null, note: routed.reason };
  return { project: plan.project, repo: routed.repo, note: null };
}

async function resume(d: RunRoutingDeps, runId: Id): Promise<boolean> {
  const { ctx } = d;
  const h = await d.rehydrate(runId);
  if (!h || h.run.status !== 'waiting_for_runner') throw new HttpError(409, 'not_waiting', sm('runNotWaitingDevice'));
  const job = await repo.getRunnerJob(ctx.db, runId);
  if (!job) throw new HttpError(409, 'no_job', sm('noJobData'));
  const options = { actingUserId: h.run.actingUserId, context: h.run.context };
  const anyDevice = h.run.context['requestedRunner'] === 'my-device';
  const placed = await placeRun(d, {
    payerId: resolveRunPayer(h.run).userId,
    orgId: h.run.orgId,
    option: anyDevice ? 'my-device' : h.run.runner,
    context: h.run.context,
  });
  if (placed.kind === 'blocked') {
    const error = runnerBlockedError(placed.reason, runQueue(h.run.context));
    h.io.emit({ type: 'error', message: error });
    await d.finalize(h.live, h.agent, h.io, { status: 'failed', result: null, error, usage: null }, options);
    return false;
  }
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
  return d.device.dispatchWaiting(h.live, h.agent, h.io, fresh, target, options);
}

async function expireWait(d: RunRoutingDeps, runId: Id, now: Date): Promise<boolean> {
  const h = await d.rehydrate(runId);
  if (!h || h.run.status !== 'waiting_for_runner' || h.live.finished) return false;
  if (!h.run.runnerWaitUntil || new Date(h.run.runnerWaitUntil) > now) return false;
  const error = h.run.runnerWaitReason === 'busy' ? SLOT_WAIT_EXPIRED : runnerBlockedError('wait_expired', runQueue(h.run.context), { continuation: h.run.context.continuation?.session === 'same' });
  h.io.emit({ type: 'error', message: error });
  await d.finalize(h.live, h.agent, h.io, { status: 'failed', result: null, error, usage: null }, { actingUserId: h.run.actingUserId, context: h.run.context });
  return true;
}

async function expireRunnerWaits(d: RunRoutingDeps, runSerial: KeyedSerial, now: Date = new Date()): Promise<number> {
  let blocked = 0;
  for (const runId of await repo.expiredRunnerWaits(d.ctx.db, now)) {
    try {
      if (await runSerial.run(runId, () => expireWait(d, runId, now))) blocked++;
    } catch (err) {
      d.ctx.log.warn({ err, runId }, 'blocking a run that waited for a device failed');
    }
  }
  return blocked;
}

interface ResumeDeps extends RunRoutingDeps {
  resumeOnce(runId: Id): Promise<boolean>;
}

async function onlineDeviceFor(d: RunRoutingDeps, run: StoredRun): Promise<Id | null> {
  const runners = d.ctx.services.optional('runners');
  if (!runners) return null;
  const chosen = run.runner.slice('device:'.length);
  if (runners.deviceRunner(chosen)?.isAvailable()) return chosen;
  if (run.context['requestedRunner'] !== 'my-device') return null;
  const devices = await runners.runRunnerDevices(resolveRunPayer(run).userId, run.orgId);
  return devices.find((device) => device.online && device.myDevice)?.id ?? null;
}

async function startIfDeviceOnline(d: ResumeDeps, serial: KeyedSerial, runId: Id): Promise<void> {
  try {
    const run = await repo.getRun(d.ctx.db, runId);
    const deviceId = run?.status === 'waiting_for_runner' ? await onlineDeviceFor(d, run) : null;
    if (!deviceId) return;
    await serial.run(deviceId, async () => {
      if ((await repo.getRun(d.ctx.db, runId))?.status === 'waiting_for_runner') await d.resumeOnce(runId);
    });
  } catch (err) {
    d.ctx.log.warn({ err, runId }, 'starting a run whose device came online while it started to wait failed');
  }
}

async function onDeviceOnline(d: ResumeDeps, serial: KeyedSerial, device: { id: Id; ownerId: Id; orgId: Id }): Promise<number> {
  return serial.run(device.id, async () => {
    const ids = await repo.waitingRunsFor(d.ctx.db, { deviceId: device.id, ownerId: device.ownerId, orgId: device.orgId });
    let started = 0;
    for (const id of ids) {
      try {
        if (await d.resumeOnce(id)) started++;
      } catch (err) {
        d.ctx.log.warn({ err, runId: id }, 'resuming waiting run failed');
      }
    }
    return started;
  });
}

async function startQueued(d: ResumeDeps, deviceId: Id): Promise<number> {
  const runners = d.ctx.services.optional('runners');
  let started = 0;
  for (const id of await queuedRunIds(d.ctx.db, `device:${deviceId}`)) {
    const free = runners?.freeSlots(deviceId) ?? null;
    if (!runners?.deviceRunner(deviceId)?.isAvailable() || free === 0) break;
    const ok = await d.resumeOnce(id).catch((err: unknown) => {
      d.ctx.log.warn({ err, runId: id }, 'starting a queued run failed');
      return false;
    });
    if (ok) started++;
    else if ((await repo.getRun(d.ctx.db, id))?.status === 'waiting_for_runner') break;
    if (free === null) break;
  }
  return started;
}

async function drainQueues(d: ResumeDeps, serial: KeyedSerial, deviceId?: Id): Promise<number> {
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
  const serial = new KeyedSerial();
  const runSerial = new KeyedSerial();
  const resumeOnce = (runId: Id) => runSerial.run(runId, () => resume(d, runId));
  const resuming: ResumeDeps = { ...d, resumeOnce };
  return {
    placeRun: (input: Parameters<typeof placeRun>[1]) => placeRun(d, input),
    chooseReviewer: (agent: AgentDetails, spec: ReviewerSpec, payerId: Id, context: AgentRunContext) => chooseReviewer(d, agent, spec, payerId, context),
    resumeSession: (agent: AgentDetails, options: RunOptions, runner: string) => resumeSession(d, agent, options, runner),
    deviceRoute: (agent: AgentDetails, options: RunOptions, live: LiveRun, io: RunIO) => deviceRoute(d, agent, options, live, io),
    resume: resumeOnce,
    startIfDeviceOnline: (runId: Id) => startIfDeviceOnline(resuming, serial, runId),
    expireRunnerWaits: (now?: Date) => expireRunnerWaits(d, runSerial, now),
    onDeviceOnline: (device: { id: Id; ownerId: Id; orgId: Id }) => onDeviceOnline(resuming, serial, device),
    drainQueues: (deviceId?: Id) => drainQueues(resuming, serial, deviceId),
  };
}

export type RunRouting = ReturnType<typeof createRunRouting>;
