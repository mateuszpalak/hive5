import {
  CLAUDE_SESSION_ID_RE,
  RESUME_WINDOW_MS,
  RUN_RUNNER_WAIT_MS,
  runEndOf,
  withoutMcpOrigins,
  type AgentRunContext,
  type AgentRunSandbox,
  type Attachment,
  type Id,
  type RunAgentOptions,
  type RunnerExecution,
  type RunnerJob,
  type RunnerSink,
  type TokenUsage,
  uuidOrNull,
} from '@hive/contracts';
import type { ModuleContext } from '../../../../sdk.ts';
import { HttpError, sm } from '../../../../sdk.ts';
import { deniedMessage } from '../../approvals.ts';
import { capabilitiesFor, effectivePermissionMode, executorPermissionMode } from '../../policy.ts';
import { buildSystemPrompt } from '../../prompt.ts';
import * as repo from '../../repo.ts';
import { deviceCannotRunRepo, runnerJobRepo } from '../../repo-routing.ts';
import { runQueue } from '../../runner-choice.ts';
import { runMcpUrl } from '../../run-mcp.ts';
import type { LiveRun, RunIO } from '../../runner.ts';
import { pendingExternalApprovals, setCoreLastSeq } from '../../runtime-repo.ts';
import { readOnlyToolNames } from '../../sandbox-policy.ts';
import { enterSlotQueue, mustQueue, queuesAtLimit } from '../queue.ts';
import { packSkills, skillsDeviceTooOldNote, unavailableSkillsNote } from '../../skills.ts';
import type { AgentDetails } from '../../types.ts';
import type { WorkspaceInfo } from '../../workspace.ts';
import { EGRESS_DEFAULT_DEVICE_OLD, EGRESS_DEVICE_TOO_OLD, egressFor, egressNote, pendingAttachments, recordNetwork, type BackendRun, type RunBackendDeps } from './backend.ts';

const NOT_SENT_BEFORE_STOP = 'The Hive5 server stopped before the device got this run; it starts by itself when the server and the device are connected again.';

export type ApprovalRelaySink = RunnerSink & Required<Pick<RunnerSink, 'approval'>>;
type DeviceSink = ApprovalRelaySink & { progress(seq: number): void; isolation(info: { sandbox: AgentRunSandbox }): void; snapshot: NonNullable<RunnerSink['snapshot']> };
type FinishOptions = Pick<RunAgentOptions, 'actingUserId'> & { context: AgentRunContext };
type StartedRun = Pick<BackendRun, 'live' | 'agent' | 'io'> & { options: FinishOptions };

export function claudeImportOf(context: AgentRunContext): { deviceId: Id; sessionId: string } | null {
  const v = context['claudeImport'];
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const { deviceId, sessionId } = v as Record<string, unknown>;
  const device = uuidOrNull(deviceId);
  return device && typeof sessionId === 'string' && CLAUDE_SESSION_ID_RE.test(sessionId) ? { deviceId: device, sessionId } : null;
}

async function cancelPendingApprovals(ctx: ModuleContext, runId: Id): Promise<void> {
  await ctx.db`UPDATE agent_approvals SET status = 'cancelled', decided_at = now() WHERE run_id = ${runId} AND status = 'pending'`;
}

function runAttachments(d: Pick<RunBackendDeps, 'ctx'>, attachments: Attachment[]): RunnerJob['attachments'] {
  if (!attachments.length) return [];
  const files = d.ctx.services.optional('files');
  return files ? files.toRunAttachments(attachments) : [];
}

async function resumeWindowMs(d: Pick<RunBackendDeps, 'ctx'>, payerId: Id): Promise<number> {
  const settings = await d.ctx.identity.getSettings(payerId).catch(() => null);
  return RESUME_WINDOW_MS[runEndOf(settings).window];
}

async function privateConversation(d: Pick<RunBackendDeps, 'ctx'>, context: AgentRunContext): Promise<Pick<RunnerJob, 'privateConversation'>> {
  const channelId = uuidOrNull(context.channelId);
  if (!channelId) return {};
  const chat = d.ctx.services.optional('chat');
  const channel = chat ? await chat.getChannel(channelId).catch(() => null) : null;
  return !channel || channel.kind === 'dm' || channel.kind === 'group_dm' ? { privateConversation: { channelId } } : {};
}

function deviceWorkspace(route: Awaited<ReturnType<RunBackendDeps['deviceRoute']>>): WorkspaceInfo {
  return route.repo
    ? { cwd: `local repository ${route.repo.name} (${route.repo.slug}) on the device`, kind: 'custom', branch: null, repoId: route.repo.id }
    : route.project
      ? { cwd: 'local project repository on the device', kind: 'custom', branch: null }
      : { cwd: 'agent working directory on the device', kind: 'scratch', branch: null, ...(route.note ? { note: route.note } : {}) };
}

async function buildJob(d: RunBackendDeps, { live, agent, options, io }: BackendRun, runner: string): Promise<{ job: RunnerJob; repoId: Id | null } | null> {
  const { ctx } = d;
  const caps = capabilitiesFor(options.context.provenance, options.actingUserId);
  const set = await d.tools.build(live, agent, io, { actingUserId: options.actingUserId, context: options.context });
  const route = await d.deviceRoute(agent, options, live, io);
  if (live.finished || (await endedByCancel(d, live, agent, io, options))) return null;
  for (const u of set.unavailable) io.emit({ type: 'thinking', text: `App ${u.slug} unavailable: ${u.reason}` });
  if (route.note) io.emit({ type: 'thinking', text: route.note });
  const systemPrompt = buildSystemPrompt(await d.promptInput(agent, options, deviceWorkspace(route), set.tools, live.runId));
  const claudeImport = claudeImportOf(options.context);
  const resumeSessionId = live.resumeSessionId ?? (await d.resumeSession(agent, options, runner)) ?? claudeImport?.sessionId ?? null;
  const project = route.project;
  const projectId = route.note ? null : (options.context.projectId ?? project?.id ?? null);
  const mcpUrl = runMcpUrl(ctx);
  const network = (await egressFor(d, agent, options, d.tokens ? [mcpUrl] : [], true))?.network ?? null;
  const job: RunnerJob = {
    runId: live.runId,
    agentId: agent.id,
    orgId: agent.orgId,
    actingUserId: options.actingUserId,
    prompt: options.prompt,
    systemPrompt,
    provider: agent.provider,
    model: options.model ?? agent.model,
    permissionMode: d.gates.permissionMode(live, effectivePermissionMode(agent.permissions, caps)),
    projectId,
    taskId: options.context.taskId ?? null,
    resumeSessionId,
    project: project
      ? {
          id: project.id,
          name: project.name,
          slug: project.slug,
          githubRepo: project.settings.githubRepo ?? null,
          defaultBranch: typeof project.settings.defaultBranch === 'string' ? project.settings.defaultBranch : null,
        }
      : null,
    ...(route.repo ? { repo: runnerJobRepo(route.repo) } : {}),
    workspace: options.context.workspace === 'none' || !project ? 'none' : 'task_worktree',
    mcp: null,
    attachments: runAttachments(d, pendingAttachments(options)),
    maxTurns: options.maxTurns ?? 60,
    systemPromptMode: 'append',
    idempotencyKey: live.executionKey ?? live.runId,
    guards: await d.guards(agent, options),
    ...(claudeImport ? { cwdSource: 'claude_session' as const } : {}),
    ...(network ? { network } : {}),
    resumeWindowMs: await resumeWindowMs(d, live.executorUserId),
    ...(options.context.continuation?.session === 'same' ? { continuesRunId: options.context.continuation.runId } : {}),
    ...(await privateConversation(d, options.context)),
    allowedTools: readOnlyToolNames(set.tools),
  };
  return { job, repoId: route.repo?.id ?? null };
}

async function tracked(dispatches: Set<Promise<boolean>>, dispatched: Promise<boolean>): Promise<boolean> {
  dispatches.add(dispatched);
  try {
    return await dispatched;
  } finally {
    dispatches.delete(dispatched);
  }
}

async function executeOnDevice(d: RunBackendDeps, dispatches: Set<Promise<boolean>>, run: BackendRun): Promise<void> {
  const { ctx } = d;
  const { live, agent, options, io } = run;
  try {
    const stored = await repo.getRun(ctx.db, live.runId);
    if (!stored) return;
    const built = await buildJob(d, run, stored.runner);
    if (!built) return;
    await repo.updateRun(ctx.db, live.runId, { runnerJob: built.job, runtime: 'device', repoId: built.repoId });
    await tracked(dispatches, dispatch(d, live, agent, io, built.job, stored.runner, options));
  } catch (err) {
    await failStart(d, run, err);
  }
}

async function failStart(d: RunBackendDeps, { live, agent, io, options }: StartedRun, err: unknown): Promise<void> {
  const error = err instanceof Error ? err.message : String(err);
  d.ctx.log.error({ err, runId: live.runId }, 'starting a device run failed');
  if (await endedByCancel(d, live, agent, io, options)) return;
  io.emit({ type: 'error', message: error });
  await d.finalize(live, agent, io, { status: 'failed', result: null, error, usage: null }, options);
}

async function dispatchWaiting(
  d: RunBackendDeps,
  dispatches: Set<Promise<boolean>>,
  live: LiveRun,
  agent: AgentDetails,
  io: RunIO,
  job: RunnerJob,
  runnerTarget: string,
  options: FinishOptions,
): Promise<boolean> {
  try {
    return await tracked(dispatches, dispatch(d, live, agent, io, job, runnerTarget, options));
  } catch (err) {
    if (live.status === 'waiting_for_runner') throw err;
    await failStart(d, { live, agent, io, options }, err);
    return false;
  }
}

async function waitForDevice(d: RunBackendDeps, live: LiveRun, agent: AgentDetails, io: RunIO, options: FinishOptions): Promise<false> {
  const { ctx } = d;
  const startsToWait = live.status !== 'waiting_for_runner';
  if (startsToWait) {
    const queue = runQueue(options.context);
    await repo.setRunnerWaitUntil(ctx.db, live.runId, new Date(Date.now() + RUN_RUNNER_WAIT_MS[queue]));
    await io.setStatus('waiting_for_runner');
    io.emit({
      type: 'thinking',
      text: `The device is offline; the run starts when it is back online. It waits up to ${queue === 'workflow' ? '24 hours' : '30 minutes'}; meanwhile you can hand it off ("Hand off…").`,
    });
    await d.notify(live.executorUserId, {
      kind: 'agent',
      title: sm('notify.waitingDevice', { agent: agent.name }),
      body: sm('notify.waitingDeviceBody'),
      link: `/agents/runs/${live.runId}`,
    });
  }
  if (!(await endedByCancel(d, live, agent, io, options)) && startsToWait) d.startIfDeviceOnline(live.runId);
  return false;
}

async function waitForServerStart(d: RunBackendDeps, live: LiveRun, agent: AgentDetails, io: RunIO, options: FinishOptions): Promise<false> {
  if ((await endedByCancel(d, live, agent, io, options)) || live.status === 'waiting_for_runner') return false;
  await d.tokens?.discard(live.runId);
  const until = new Date(Date.now() + RUN_RUNNER_WAIT_MS[runQueue(options.context)]);
  if (await io.setStatus('waiting_for_runner', (tx) => repo.restartRunnerWait(tx, live.runId, until))) io.emit({ type: 'thinking', text: NOT_SENT_BEFORE_STOP });
  await io.flush();
  await endedByCancel(d, live, agent, io, options);
  return false;
}

async function deviceNetwork(d: RunBackendDeps, live: LiveRun, agent: AgentDetails, io: RunIO, job: RunnerJob, deviceId: Id, options: FinishOptions): Promise<RunnerJob | null> {
  const { ctx } = d;
  if (!job.network) return job;
  const supports = (f: 'egress_proxy' | 'egress_mcp') => ctx.services.optional('runners')?.supportsFeature(deviceId, f) ?? false;
  const [proxy, mcp] = [supports('egress_proxy'), supports('egress_mcp')];
  if (!proxy || !mcp) {
    const byDefault = (await egressFor(d, agent, options, [], true))?.byDefault ?? false;
    if (byDefault) {
      job = { ...job, network: null };
      io.emit({ type: 'thinking', text: EGRESS_DEFAULT_DEVICE_OLD });
    } else if (!proxy) {
      io.emit({ type: 'error', message: EGRESS_DEVICE_TOO_OLD });
      await d.finalize(live, agent, io, { status: 'failed', result: null, error: EGRESS_DEVICE_TOO_OLD, usage: null }, options);
      return null;
    } else {
      job = { ...job, network: withoutMcpOrigins(job.network) };
    }
  }
  if (job.network) io.emit({ type: 'thinking', text: egressNote(job.network) });
  return job;
}

async function deviceSkills({ ctx }: RunBackendDeps, agent: AgentDetails, io: RunIO, deviceId: Id): Promise<Pick<RunnerJob, 'skills'>> {
  if (!agent.skills.length) return {};
  if (!ctx.services.optional('runners')?.supportsFeature(deviceId, 'run_skills')) {
    io.emit({ type: 'thinking', text: skillsDeviceTooOldNote(agent.skills) });
    return {};
  }
  const { skills, unavailable } = await packSkills(agent.skills, { orgId: agent.orgId, marketplace: ctx.services.optional('marketplace'), catalogDir: ctx.config.catalogDir, log: ctx.log });
  if (unavailable.length) io.emit({ type: 'thinking', text: unavailableSkillsNote(unavailable) });
  return { skills };
}

async function runMcpAccess(d: RunBackendDeps, runId: Id): Promise<RunnerJob['mcp']> {
  if (!d.tokens) return null;
  const { token, expiresAt } = await d.tokens.issue(runId);
  return { url: runMcpUrl(d.ctx), token, expiresAt };
}

async function endedByCancel(d: RunBackendDeps, live: LiveRun, agent: AgentDetails, io: RunIO, options: FinishOptions): Promise<boolean> {
  if (live.cancelledWhileWaiting) return true;
  if (!live.abort.signal.aborted) return false;
  await d.finalize(live, agent, io, { status: 'cancelled', result: null, error: live.cancelReason ?? 'Cancelled', usage: null }, options);
  return true;
}

async function dispatch(d: RunBackendDeps, live: LiveRun, agent: AgentDetails, io: RunIO, job: RunnerJob, runnerTarget: string, options: FinishOptions): Promise<boolean> {
  if (await endedByCancel(d, live, agent, io, options)) return false;
  if (d.closing()) return waitForServerStart(d, live, agent, io, options);
  const { ctx } = d;
  const deviceId = runnerTarget.startsWith('device:') ? runnerTarget.slice('device:'.length) : null;
  const runner = deviceId ? (ctx.services.optional('runners')?.deviceRunner(deviceId) ?? null) : null;
  if (!runner || !runner.isAvailable()) return waitForDevice(d, live, agent, io, options);
  if (await mustQueue(ctx, live.runId, deviceId!, options.context)) {
    const startsToQueue = await enterSlotQueue(ctx.db, live, io);
    if (await endedByCancel(d, live, agent, io, options)) return false;
    if (startsToQueue && ctx.services.optional('runners')?.freeSlots(deviceId!)) d.drainQueue(deviceId!);
    return false;
  }
  if (deviceCannotRunRepo(job, ctx.services.optional('runners')?.supportsFeature(deviceId!, 'repo_paths') ?? false)) {
    const error = `The device has an older Hive5 Core version that does not know repository paths, and this run works in the repository ${job.repo!.name}. Update the Hive5 app on the device or choose another one.`;
    io.emit({ type: 'error', message: error });
    await d.finalize(live, agent, io, { status: 'failed', result: null, error, usage: null }, options);
    return false;
  }
  const networked = await deviceNetwork(d, live, agent, io, job, deviceId!, options);
  if (!networked) return false;
  job = networked;
  await recordNetwork(d, live.runId, agent, options, Boolean(job.network), io.emit, true);
  await repo.clearSessionDirectory(ctx.db, live.runId);
  if (job.resumeWindowMs) await repo.setResumeWindow(ctx.db, live.runId, job.resumeWindowMs);
  const skills = await deviceSkills(d, agent, io, deviceId!);
  if (await endedByCancel(d, live, agent, io, options)) return false;
  await io.setStatus('running');
  const sink = deviceSink(d, live, agent, io, options, deviceId!);
  const sent: RunnerJob = job.permissionMode === 'full' ? { ...job, permissionMode: executorPermissionMode('full', { autoApproveTools: true }, Boolean(d.stopRules), job.provider) } : job;
  const mcp = await runMcpAccess(d, live.runId);
  if (await endedByCancel(d, live, agent, io, options)) return false;
  try {
    live.execution = await runner.start({ ...sent, ...skills, mcp }, sink);
  } catch (err) {
    if (err instanceof HttpError && err.code === 'shutting_down') return waitForServerStart(d, live, agent, io, options);
    throw err;
  }
  d.deviceRuns.add(live.runId);
  if (live.abort.signal.aborted) await live.execution.interrupt(live.cancelReason ?? 'Cancelled').catch(() => {});
  return true;
}

function deviceSink(d: RunBackendDeps, live: LiveRun, agent: AgentDetails, io: RunIO, options: FinishOptions, deviceId: Id): DeviceSink {
  const { ctx } = d;
  let usage: TokenUsage | null = null;
  let seqTimer: NodeJS.Timeout | null = null;
  let lastSeq = 0;
  let directoryRecorded: Promise<void> = Promise.resolve();
  const requestApproval = d.gates.approvalRequester(live, agent, io, live.executorUserId);
  const sink: DeviceSink = {
    event: (event) => {
      if (event.type === 'status' || event.type === 'done') return;
      if (event.type === 'usage') usage = event.usage;
      io.emit(event);
    },
    approval: async (req) => {
      await directoryRecorded;
      const outcome = await requestApproval({ kind: 'tool', title: req.title, detail: req.detail ?? '', tool: req.tool, toolInput: req.input, externalId: req.requestId });
      return {
        decision: outcome.approved ? 'allow' : 'deny',
        message: outcome.approved ? null : deniedMessage(outcome),
      };
    },
    isolation: ({ sandbox }) => {
      void repo.updateRun(ctx.db, live.runId, { sandbox }).catch((err: unknown) => ctx.log.warn({ err, runId: live.runId }, 'could not record the sandbox of a device run'));
    },
    snapshot: (info) => {
      directoryRecorded = repo
        .recordSessionDirectory(ctx.db, { runId: live.runId, deviceId, cwd: info.cwd })
        .catch((err: unknown) => ctx.log.warn({ err, runId: live.runId }, 'could not record the working directory of a device run'));
      void directoryRecorded.then(() => d.reviews?.beginDeviceRun(live.runId, info)).catch((err: unknown) => ctx.log.warn({ err, runId: live.runId }, 'could not record the snapshot of a device run'));
    },
    progress: (seq) => {
      lastSeq = Math.max(lastSeq, seq);
      seqTimer ??= setTimeout(() => {
        seqTimer = null;
        void io
          .flush()
          .then(() => setCoreLastSeq(ctx.db, live.runId, lastSeq))
          .catch(() => {});
      }, 500);
      seqTimer.unref?.();
    },
    done: (r) => {
      live.execution = null;
      if (seqTimer) clearTimeout(seqTimer);
      const status = live.abort.signal.aborted && r.status !== 'succeeded' ? 'cancelled' : r.status;
      void (async () => {
        await io.flush();
        if (lastSeq) await setCoreLastSeq(ctx.db, live.runId, lastSeq).catch(() => {});
        await d.finalize(
          live,
          agent,
          io,
          {
            status,
            result: r.result,
            error: status === 'cancelled' ? (live.cancelReason ?? r.error ?? 'Cancelled') : r.error,
            usage: (r as { usage?: TokenUsage | null }).usage ?? usage,
            ...(r.providerSessionId !== undefined ? { providerSessionId: r.providerSessionId } : {}),
            ...(r.interrupted ? { interrupted: r.interrupted } : {}),
          },
          options,
        );
        d.drainQueue(deviceId);
      })().catch((err: unknown) => ctx.log.error({ err, runId: live.runId }, 'finishing device run failed'));
    },
    busy: (error) => {
      if (live.abort.signal.aborted || !queuesAtLimit(options.context)) return sink.done({ status: 'failed', result: null, error });
      live.execution = null;
      d.deviceRuns.delete(live.runId);
      void enterSlotQueue(ctx.db, live, io)
        .then(() => endedByCancel(d, live, agent, io, options))
        .catch((err: unknown) => ctx.log.error({ err, runId: live.runId }, 'queueing a device run failed'));
    },
  };
  return sink;
}

async function keepDeviceRuns(d: RunBackendDeps, orphans: Set<Id>, graceMs: number): Promise<Id[]> {
  const { ctx } = d;
  const rows = await ctx.db<{ id: Id }[]>`
    SELECT id FROM agent_runs r WHERE runtime = 'device' AND status IN ('running', 'blocked')
      AND NOT EXISTS (SELECT 1 FROM agent_run_pauses p WHERE p.run_id = r.id AND p.status IN ('pending', 'scheduled'))
      AND NOT EXISTS (SELECT 1 FROM agent_run_plans pl WHERE pl.run_id = r.id AND pl.status = 'pending')`;
  if (!rows.length) return [];
  for (const r of rows) orphans.add(r.id);
  setTimeout(() => {
    for (const id of [...orphans]) {
      orphans.delete(id);
      void failOrphan(d, id, 'The device did not resume the run after the server restart; start it again.').catch((err: unknown) => ctx.log.warn({ err, runId: id }, 'failing device run failed'));
    }
  }, graceMs).unref?.();
  return rows.map((r) => r.id);
}

async function failOrphan(d: RunBackendDeps, runId: Id, error: string): Promise<void> {
  const h = await d.rehydrate(runId);
  if (!h || h.live.finished || !['running', 'blocked'].includes(h.run.status)) return;
  await d.approvals.cancelRun(runId).catch(() => {});
  await cancelPendingApprovals(d.ctx, runId);
  h.io.emit({ type: 'error', message: error });
  await d.finalize(h.live, h.agent, h.io, { status: 'failed', result: null, error, usage: null }, { actingUserId: h.run.actingUserId, context: h.run.context });
}

export interface AdoptedDeviceRun {
  sink: ApprovalRelaySink;
  lastSeq: number;
  attach(execution: RunnerExecution): void;
  approvals: { requestId: string; tool: string; input: unknown; title: string; detail?: string }[];
}

async function adoptDeviceRun(d: RunBackendDeps, orphans: Set<Id>, input: { deviceId: Id; runId: Id }): Promise<AdoptedDeviceRun | null> {
  if (!orphans.has(input.runId)) return null;
  const h = await d.rehydrate(input.runId);
  if (!h || h.run.runner !== `device:${input.deviceId}` || !['running', 'blocked'].includes(h.run.status)) return null;
  orphans.delete(input.runId);
  const [row] = await d.ctx.db<{ coreLastSeq: string | number }[]>`SELECT core_last_seq FROM agent_runs WHERE id = ${input.runId}`;
  const options = { actingUserId: h.run.actingUserId, context: h.run.context };
  const pending = await pendingExternalApprovals(d.ctx.db, input.runId);
  await cancelPendingApprovals(d.ctx, input.runId);
  h.io.emit({ type: 'thinking', text: 'The Hive5 server was restarted; the device resumed the run.' });
  return {
    sink: deviceSink(d, h.live, h.agent, h.io, options, input.deviceId),
    lastSeq: Number(row?.coreLastSeq ?? 0),
    attach: (execution) => {
      h.live.execution = execution;
      d.deviceRuns.add(input.runId);
    },
    approvals: pending.map((a) => ({ requestId: a.externalId, tool: a.tool ?? '', input: a.input, title: a.title, ...(a.detail ? { detail: a.detail } : {}) })),
  };
}

async function settled(dispatches: ReadonlySet<Promise<boolean>>): Promise<void> {
  while (dispatches.size) await Promise.allSettled(dispatches);
}

export function createDeviceBackend(d: RunBackendDeps) {
  const orphans = new Set<Id>();
  const dispatches = new Set<Promise<boolean>>();
  return {
    execute: (run: BackendRun) => executeOnDevice(d, dispatches, run),
    dispatchWaiting: (live: LiveRun, agent: AgentDetails, io: RunIO, job: RunnerJob, runnerTarget: string, options: FinishOptions) =>
      dispatchWaiting(d, dispatches, live, agent, io, job, runnerTarget, options),
    dispatchesSettled: () => settled(dispatches),
    runAttachments: (attachments: Attachment[]) => runAttachments(d, attachments),
    keepDeviceRuns: (graceMs: number) => keepDeviceRuns(d, orphans, graceMs),
    adoptDeviceRun: (input: { deviceId: Id; runId: Id }) => adoptDeviceRun(d, orphans, input),
  };
}

export type DeviceBackend = ReturnType<typeof createDeviceBackend>;
