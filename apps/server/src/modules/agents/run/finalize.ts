import { randomUUID } from 'node:crypto';
import {
  BACKGROUND_RUN_MS,
  DEFAULT_PROVIDER,
  RUN_WAITING_HASH,
  resumeWindowEndsAt,
  type AgentRunContext,
  type AgentRunEvent,
  type Id,
  type RunAgentOptions,
  type RunStatus,
  type TokenUsage,
} from '@hive/contracts';
import type { Localizable, Tx } from '../../../sdk.ts';
import { renderLocalizable, sm } from '../../../sdk.ts';
import { runParticipants } from '../access.ts';
import { ActivityTracker } from '../activity.ts';
import { decodeRunEvents } from '../run-event-codec.ts';
import { pauseLink } from '../limit-pause.ts';
import { agentOwnerId } from '../policy.ts';
import * as repo from '../repo.ts';
import type { LiveRun, RunIO, RunManagerDeps } from '../runner.ts';
import { aggregateStatus } from '../status.ts';
import type { AgentDetails } from '../types.ts';
import { UsageRecorder, type TurnUsageInput } from '../usage.ts';
import type { CoreRunEntry } from './backends/backend.ts';
import type { RunGates } from './gates.ts';
import type { RunParking } from './parking.ts';
import type { RunTools } from './tools.ts';

const KEEP_FINISHED_MS = 10 * 60_000;

const uuidOrNull = (v: unknown): Id | null => (typeof v === 'string' && /^[0-9a-f-]{36}$/i.test(v) ? v : null);

export interface RunFinalizeDeps extends Pick<RunManagerDeps, 'ctx' | 'providers' | 'core' | 'tokens' | 'reviews'> {
  live: Map<Id, LiveRun>;
  ios: Map<Id, RunIO>;
  coreRuns: Map<Id, CoreRunEntry>;
  deviceRuns: Set<Id>;
  tools: Pick<RunTools, 'forget'>;
  gates: Pick<RunGates, 'parkForPlan'>;
  parking: Pick<RunParking, 'park' | 'cancelPendingPlan' | 'noteLimits' | 'atStepBoundary' | 'flowAtStepBoundary'>;
}

interface FinalizeCtx extends RunFinalizeDeps {
  usage: UsageRecorder;
  usageMeta: Map<Id, Promise<{ input: TurnUsageInput; audience: Id[] } | null>>;
  activity: Map<Id, { tracker: ActivityTracker; chain: Promise<void> }>;
  statusLocks: Map<Id, Promise<unknown>>;
}

async function finalize(
  d: FinalizeCtx,
  live: LiveRun,
  agent: AgentDetails,
  io: RunIO,
  out: { status: RunStatus; result: string | null; error: string | null; usage: TokenUsage | null; providerSessionId?: string | null; interrupted?: 'restart' },
  options: Pick<RunAgentOptions, 'actingUserId'> & { context: AgentRunContext },
): Promise<void> {
  const { ctx } = d;
  const { runId } = live;
  if (live.finished) return;
  if (live.planSubmitted && !live.abort.signal.aborted) return d.gates.parkForPlan(live, agent, io, out);
  if (live.limitPausing && !live.abort.signal.aborted && out.status !== 'succeeded') return d.parking.park(live, agent, io, out);
  if (live.flowPausing && !live.abort.signal.aborted && out.status !== 'succeeded') return d.parking.park(live, agent, io, out, 'flow_budget');
  live.flowPausing = null;
  if (out.interrupted === 'restart' && !live.abort.signal.aborted && out.status !== 'succeeded') return d.parking.park(live, agent, io, out, 'restart');
  live.limitPausing = null;
  const { status, result, error, usage } = out;
  io.emit({ type: 'done', result, status });
  await io.flush();
  await d.usageMeta.get(runId)?.catch(() => null);
  await d.usage.finish(runId);
  await d.activity.get(runId)?.chain;
  if (out.providerSessionId !== undefined) await repo.updateRun(ctx.db, runId, { providerSessionId: out.providerSessionId });
  await repo.updateRun(ctx.db, runId, { status, result, error, usage, finished: true, eventCount: io.seq() });
  live.status = status;
  if (live.planPhase !== null) await d.parking.cancelPendingPlan(runId);
  d.tools.forget(runId);
  d.deviceRuns.delete(runId);
  await d.tokens?.finish(runId).catch((err: unknown) => ctx.log.warn({ err, runId }, 'expiring run tokens failed'));
  const core = d.coreRuns.get(runId);
  if (core) {
    d.coreRuns.delete(runId);
    d.core?.unbind(runId);
    if (core.sessionId) void core.client.kill({ sessionId: core.sessionId }).catch(() => {});
  }
  const participants = runParticipants({ actingUserId: live.actingUserId, executorUserId: live.executorUserId });
  if (await repo.clearRunStatusLine(ctx.db, agent.id, runId).catch(() => false)) {
    await ctx.bus.emit('agent.status_line.changed', { agentId: agent.id, orgId: agent.orgId, statusLine: null }, { audience: { users: participants } });
  }
  await refreshAgentStatus(d, agent.id, { runId, finishedTurn: true, reason: status === 'succeeded' ? null : status });
  await d.reviews?.completeRun(runId).catch((err: unknown) => ctx.log.warn({ err, runId }, 'result review failed'));
  const channelId = typeof options.context.channelId === 'string' ? options.context.channelId : null;
  await ctx.bus.emit('agent.run.finished', { runId, agentId: agent.id, status, result, error }, { audience: { users: participants } });
  live.finish({ runId, status, result, error });

  const background = Date.now() - live.startedAt >= BACKGROUND_RUN_MS;
  const fromChat = (Boolean(options.context.channelId) && !background) || Boolean(options.context.workflowRunId);
  if (status === 'failed') {
    await notify(d, options.actingUserId, { kind: 'agent', title: sm('notify.agentError', { agent: agent.name }), body: error ?? '', link: `/agents/runs/${runId}` });
  } else if (options.context.waitForMe && (await waitsForPerson(d, runId))) {
    await notify(d, options.actingUserId, {
      kind: 'agent',
      title: sm('notify.agentWaiting', { agent: agent.name }),
      body: (result ?? error ?? '').slice(0, 200),
      link: `/agents/runs/${runId}${RUN_WAITING_HASH}`,
    });
  } else if (status === 'succeeded' && !fromChat) {
    const link =
      background && channelId
        ? pauseLink({
            runId,
            chat: { channelId, threadId: null, triggerMessageId: null, conversationId: typeof options.context['conversationId'] === 'string' ? options.context['conversationId'] : null },
          })
        : `/agents/runs/${runId}`;
    await notify(d, options.actingUserId, {
      kind: 'agent',
      title: background ? sm('notify.agentFinishedBackground', { agent: agent.name }) : sm('notify.agentFinished', { agent: agent.name }),
      body: (result ?? '').slice(0, 200),
      link,
    });
  }
  setTimeout(() => {
    if (d.live.get(runId) === live) {
      d.live.delete(runId);
      d.ios.delete(runId);
      d.activity.delete(runId);
      d.usageMeta.delete(runId);
    }
  }, KEEP_FINISHED_MS).unref?.();
}

async function waitsForPerson(d: FinalizeCtx, runId: Id): Promise<boolean> {
  const w = await repo.getResumeWindow(d.ctx.db, runId).catch(() => null);
  const end = w ? resumeWindowEndsAt(w) : null;
  return Boolean(end && end.getTime() > Date.now());
}

async function notify(d: FinalizeCtx, userId: Id, n: { kind: 'approval' | 'agent'; title: Localizable; body: Localizable; link: string }): Promise<void> {
  const locale = await d.ctx.identity.localeOf(userId);
  await d.ctx.bus.emit(
    'notification',
    {
      notification: {
        id: randomUUID(),
        kind: n.kind,
        title: renderLocalizable(locale, n.title),
        body: renderLocalizable(locale, n.body),
        link: n.link,
        createdAt: new Date().toISOString(),
      },
    },
    { audience: { users: [userId] } },
  );
}

async function refreshAgentStatus(d: FinalizeCtx, agentId: Id, input: { runId: Id; finishedTurn?: boolean; reason?: string | null }): Promise<void> {
  const { ctx } = d;
  const prev = d.statusLocks.get(agentId) ?? Promise.resolve();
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
  d.statusLocks.set(agentId, next);
  try {
    await next;
  } finally {
    if (d.statusLocks.get(agentId) === next) d.statusLocks.delete(agentId);
  }
}

function openIO(d: FinalizeCtx, live: LiveRun, agent: Pick<AgentDetails, 'id' | 'provider'>, startSeq = 0): RunIO {
  const { ctx } = d;
  const { runId } = live;
  let seq = startSeq;
  let persistChain: Promise<void> = Promise.resolve();
  let closed = false;
  activityEntry(d, runId, startSeq);
  const io: RunIO = {
    emit: (event: AgentRunEvent) => {
      if (closed) return;
      if (event.type === 'done') closed = true;
      if (event.type === 'rate_limit') {
        void d.providers
          .recordLimits(live.executorUserId, event.limits.provider || DEFAULT_PROVIDER, event.limits, { runId })
          .catch((err: unknown) => ctx.log.warn({ err, runId }, 'recording pushed limits failed'));
        d.parking.noteLimits(live, event.limits);
      }
      if (event.type === 'usage') recordUsage(d, live, agent.id, event.usage);
      live.push(event);
      void ctx.bus.emit('agent.run.event', { runId, agentId: agent.id, event }, { audience: { topic: `agent.run:${runId}` } });
      if (event.type === 'text_delta') return;
      const n = seq++;
      persistChain = persistChain.then(() => repo.insertRunEvent(ctx.db, runId, n, event)).catch((err: unknown) => ctx.log.warn({ err, runId }, 'persisting run event failed'));
      trackActivity(d, runId, agent.id, n, event);
      if (event.type === 'tool_result' || event.type === 'usage') {
        void d.parking.atStepBoundary(live, agent);
        void d.parking.flowAtStepBoundary(live, agent);
      }
    },
    setStatus: async (status: RunStatus, alongside?: (tx: Tx) => Promise<void>) => {
      live.status = status;
      if (alongside)
        await ctx.db.begin(async (tx) => {
          await repo.updateRun(tx, runId, { status });
          await alongside(tx);
        });
      else await repo.updateRun(ctx.db, runId, { status });
      io.emit({ type: 'status', status });
      await refreshAgentStatus(d, agent.id, { runId });
    },
    flush: () => persistChain,
    seq: () => seq,
  };
  return io;
}

function recordUsage(d: FinalizeCtx, live: LiveRun, agentId: Id, usage: TokenUsage): void {
  const { ctx } = d;
  let meta = d.usageMeta.get(live.runId);
  if (!meta) {
    meta = (async () => {
      const [run, agent] = await Promise.all([repo.getRun(ctx.db, live.runId), repo.getAgent(ctx.db, agentId)]);
      if (!run || !agent) return null;
      const owner = agentOwnerId(agent);
      return {
        input: {
          runId: run.id,
          agentId,
          orgId: run.orgId,
          userId: live.executorUserId,
          provider: run.provider,
          model: run.model,
          trigger: run.provenance?.kind ?? null,
          workflowRunId: uuidOrNull(run.context.workflowRunId),
        },
        audience: [live.executorUserId, run.actingUserId, ...(owner ? [owner] : [])],
      };
    })().catch((err: unknown) => {
      ctx.log.warn({ err, runId: live.runId }, 'usage metadata unavailable');
      return null;
    });
    d.usageMeta.set(live.runId, meta);
  }
  void meta.then((m) => (m ? d.usage.record(m.input, usage, m.audience) : null));
}

function trackActivity(d: FinalizeCtx, runId: Id, agentId: Id, seq: number, event: AgentRunEvent): void {
  const entry = activityEntry(d, runId, 0);
  entry.chain = entry.chain
    .then(async () => {
      const rows = entry.tracker.push(seq, event);
      for (const row of rows) await d.ctx.bus.emit('agent.activity.row', { runId, agentId, row }, { audience: { topic: `agent.run:${runId}` } });
    })
    .catch((err: unknown) => d.ctx.log.debug({ err, runId }, 'activity row failed'));
}

function activityEntry(d: FinalizeCtx, runId: Id, startSeq: number): { tracker: ActivityTracker; chain: Promise<void> } {
  let entry = d.activity.get(runId);
  if (entry) return entry;
  const tracker = new ActivityTracker(runId);
  const seeded = (entry = {
    tracker,
    chain:
      startSeq > 0
        ? Promise.all([repo.listRunEvents(d.ctx.db, runId), repo.getRun(d.ctx.db, runId)])
            .then(([events, run]) => {
              if (run?.cwd) tracker.setCwd(run.cwd);
              for (const e of decodeRunEvents(runId, events, d.ctx.log)) tracker.push(e.seq, e.data, e.createdAt);
            })
            .catch(() => {})
        : Promise.resolve(),
  });
  d.activity.set(runId, seeded);
  return seeded;
}

export function createRunFinalize(deps: RunFinalizeDeps) {
  const d: FinalizeCtx = { ...deps, usage: new UsageRecorder(deps.ctx), usageMeta: new Map(), activity: new Map(), statusLocks: new Map() };
  return {
    finalize: (live: LiveRun, agent: AgentDetails, io: RunIO, out: Parameters<typeof finalize>[4], options: Pick<RunAgentOptions, 'actingUserId'> & { context: AgentRunContext }) =>
      finalize(d, live, agent, io, out, options),
    notify: (userId: Id, n: { kind: 'approval' | 'agent'; title: Localizable; body: Localizable; link: string }) => notify(d, userId, n),
    refreshAgentStatus: (agentId: Id, input: { runId: Id; finishedTurn?: boolean; reason?: string | null }) => refreshAgentStatus(d, agentId, input),
    openIO: (live: LiveRun, agent: Pick<AgentDetails, 'id' | 'provider'>, startSeq?: number) => openIO(d, live, agent, startSeq),
    setCwd: (runId: Id, cwd: string) => d.activity.get(runId)?.tracker.setCwd(cwd),
  };
}

export type RunFinalize = ReturnType<typeof createRunFinalize>;
