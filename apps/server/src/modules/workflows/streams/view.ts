import {
  DEFAULT_PROVIDER,
  type Agent,
  type Id,
  type ProjectRepo,
  type WorkflowRunFacts,
  type WorkStreamCounts,
  type WorkStreamDetail,
  type WorkStreamGroup,
  type WorkStreamHold,
  type WorkStreamPlanTask,
  type WorkStreamReason,
  type WorkStreamResponse,
  type WorkStreamSummary,
  type WorkStreamTaskView,
} from '@hive/contracts';
import type { ModuleContext } from '../../../sdk.ts';
import { getRunRow } from '../store.ts';
import { mayManage, mayStop, type StreamActor } from './actions.ts';
import { pullRequestUrl } from './advance.ts';
import { streamPayerId, type WorkStreams } from './core.ts';
import { getPlan, listTasks, planIssuesOf, type StreamRow, type TaskRow } from './store.ts';

type Facts = Map<Id, WorkflowRunFacts>;

interface Placement {
  group: WorkStreamGroup;
  reason: WorkStreamReason | null;
}

export function placeTask(task: TaskRow, stream: Pick<StreamRow, 'status'>, facts: Facts): Placement {
  switch (task.state) {
    case 'waiting':
      return { group: 'not_started', reason: null };
    case 'started':
      if (task.runStatus === 'blocked') return { group: 'needs_you', reason: 'run_waits' };
      return task.runId && facts.get(task.runId)?.approvalWaits.some((w) => w.to === null) ? { group: 'needs_you', reason: 'approval_waits' } : { group: 'working', reason: null };
    case 'in_review':
      return { group: 'in_review', reason: task.reason };
    case 'done':
      return { group: 'done', reason: null };
    case 'failed':
      return { group: stream.status === 'cancelled' ? 'not_started' : 'needs_you', reason: task.reason };
  }
}

const noCounts = (): WorkStreamCounts => ({ needs_you: 0, working: 0, in_review: 0, done: 0, not_started: 0 });

function runFacts(ctx: ModuleContext, orgId: Id, tasks: readonly TaskRow[]): Promise<Facts> {
  const running = tasks.flatMap((t) => (t.state === 'started' && t.runId ? [t.runId] : []));
  return ctx.services.get('agents').usage.workflowRunFacts(orgId, running);
}

function countTasks(stream: StreamRow, tasks: readonly TaskRow[], facts: Facts): WorkStreamCounts {
  const counts = noCounts();
  for (const t of tasks) if (t.streamId === stream.id) counts[placeTask(t, stream, facts).group]++;
  return counts;
}

async function nameOf(ctx: ModuleContext, userId: Id): Promise<string> {
  const user = await ctx.identity.getUser(userId);
  return user?.name || user?.email || '';
}

async function summary(ctx: ModuleContext, stream: StreamRow, tasks: readonly TaskRow[], facts: Facts): Promise<WorkStreamSummary> {
  const payerId = streamPayerId(stream);
  return {
    id: stream.id,
    projectId: stream.projectId,
    title: stream.title,
    status: stream.status,
    paused: stream.paused,
    budgetUsedUp: stream.status === 'running' && stream.budgetHitAt !== null,
    payer: { id: payerId, name: await nameOf(ctx, payerId) },
    counts: countTasks(stream, tasks, facts),
    createdAt: stream.createdAt,
  };
}

export async function streamSummaries(core: WorkStreams, orgId: Id, streams: readonly StreamRow[]): Promise<WorkStreamSummary[]> {
  const tasks = await listTasks(
    core.ctx.db,
    streams.map((s) => s.id),
  );
  const facts = await runFacts(core.ctx, orgId, tasks);
  return Promise.all(streams.map((s) => summary(core.ctx, s, tasks, facts)));
}

function holdOf(stream: StreamRow, waitsFor: readonly string[]): WorkStreamHold {
  if (stream.status === 'cancelled') return 'stopped';
  if (stream.status !== 'running') return 'plan';
  if (stream.paused) return 'paused';
  if (waitsFor.length) return 'dependencies';
  return stream.budgetHitAt ? 'budget' : 'slots';
}

const NOT_STARTED: Omit<TaskRow, 'streamId' | 'key'> = {
  state: 'waiting',
  attempt: 0,
  branch: null,
  taskId: null,
  runId: null,
  reason: null,
  detail: null,
  prRepo: null,
  prNumber: null,
  pullRequestId: null,
  doneBy: null,
  runStatus: null,
  prState: null,
};

function taskViews(
  stream: StreamRow,
  plan: readonly WorkStreamPlanTask[],
  tasks: readonly TaskRow[],
  facts: Facts,
  names: { agents: readonly Agent[]; repos: readonly ProjectRepo[] },
): WorkStreamTaskView[] {
  const rows = new Map(tasks.map((t) => [t.key, t]));
  return plan.map((spec) => {
    const row: TaskRow = rows.get(spec.key) ?? { ...NOT_STARTED, streamId: stream.id, key: spec.key };
    const placed = placeTask(row, stream, facts);
    const waitsFor = row.state === 'waiting' ? spec.dependsOn.filter((d) => rows.get(d)?.state !== 'done') : [];
    return {
      ...spec,
      agentName: names.agents.find((a) => a.id === spec.agentId)?.name ?? '',
      repoName: names.repos.find((r) => r.id === spec.repoId)?.name ?? null,
      state: row.state,
      ...placed,
      detail: row.detail,
      hold: row.state === 'waiting' ? holdOf(stream, waitsFor) : null,
      waitsFor,
      taskId: row.taskId,
      runId: row.runId,
      branch: spec.repoId ? row.branch : null,
      attempt: row.attempt,
      pullRequest: row.prRepo && row.prNumber ? { repo: row.prRepo, number: row.prNumber, url: pullRequestUrl(row.prRepo, row.prNumber), state: row.prState ?? 'unchecked' } : null,
      doneByHand: row.doneBy !== null,
    };
  });
}

const FIVE_HOURS = 'five_hour';

async function payerAccounts(ctx: ModuleContext, payerId: Id, agents: readonly Agent[]): Promise<WorkStreamDetail['accounts']> {
  const providers = ctx.services.optional('providers');
  if (!providers) return [];
  const used = [...new Set(agents.map((a) => a.provider || DEFAULT_PROVIDER))];
  return Promise.all(
    used.map(async (provider) => {
      const [status, limits] = await Promise.all([providers.status(payerId, provider).catch(() => null), providers.latestLimits([payerId], provider).catch(() => null)]);
      const window = limits?.get(payerId)?.windows.find((w) => w.id === FIVE_HOURS);
      return { provider, connected: status?.connected ?? null, windowId: window?.id ?? null, usedPercent: window?.usedPercent ?? null, resetsAt: window?.resetsAt ?? null };
    }),
  );
}

export async function streamView(core: WorkStreams, stream: StreamRow, actor: StreamActor): Promise<WorkStreamResponse> {
  const { ctx } = core;
  const tasks = await listTasks(ctx.db, [stream.id]);
  const facts = await runFacts(ctx, stream.orgId, tasks);
  const base = { ...(await summary(ctx, stream, tasks, facts)), canStop: mayStop(stream, actor) };
  if (!mayManage(stream, actor.userId)) return { stream: { ...base, restricted: true } };
  const [plan, agents, repos, spend, planRun] = await Promise.all([
    stream.planVersion === null ? null : getPlan(ctx.db, stream.id, stream.planVersion),
    ctx.services.get('agents').listAgents(stream.orgId),
    ctx.identity.listProjectRepos(stream.projectId),
    core.spend(stream),
    stream.planRunId ? getRunRow(ctx.db, stream.planRunId) : null,
  ]);
  const { budgetUsd, maxStarts, maxParallel } = stream;
  const planned = plan?.tasks ?? [];
  return {
    stream: {
      ...base,
      restricted: false,
      goal: stream.goal,
      planner: { id: stream.plannerAgentId, name: agents.find((a) => a.id === stream.plannerAgentId)?.name ?? '', runId: stream.planRunId, waits: planRun?.status === 'blocked' },
      plan: plan && { version: plan.version, hash: plan.hash, approved: plan.version === stream.approvedVersion, author: plan.authorKind, note: plan.note, createdAt: plan.createdAt },
      approvedVersion: stream.approvedVersion,
      issues: planIssuesOf(stream),
      limits: budgetUsd !== null && maxStarts !== null && maxParallel !== null ? { budgetUsd, maxStarts, maxParallel } : null,
      spend: { ...spend, starts: stream.starts },
      accounts: await payerAccounts(
        ctx,
        base.payer.id,
        agents.filter((a) => planned.some((t) => t.agentId === a.id)),
      ),
      tasks: taskViews(stream, planned, tasks, facts, { agents, repos }),
      canManage: true,
    },
  };
}
