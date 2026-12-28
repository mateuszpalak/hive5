import type { Id, ProjectRepo, WorkStreamPlanIssue, WorkStreamPlanTask, WorkStreamReason } from '@hive/contracts';
import { HttpError, isModuleOn } from '../../../sdk.ts';
import type { BuiltinWorkflow } from '../definition-row.ts';
import { pullRequestOfTask } from '../gates.ts';
import { linkRelatedRuns, linkRuns, upsertPullRequest } from '../results/recording.ts';
import { getRunByIdempotencyKey, getRunRow, latestSteps } from '../store.ts';
import { streamPayerId, type WorkStreams } from './core.ts';
import { builtinWorkflowId, STREAM_AGENT_NODE } from './definitions.ts';
import { isLocked, planHash, planScope, readProposal } from './plan.ts';
import { boardDescription, plannerPrompt, taskPrompt } from './prompts.ts';
import { claimTasks, getPlan, getStream, insertPlan, listTasks, patchTask, streamRunKey, type PlanVersion, type StreamRow, type TaskPatch, type TaskRow } from './store.ts';

const ACTIVE_RUN: ReadonlySet<string> = new Set(['pending', 'running', 'blocked']);
const MAX_DETAIL = 500;

const isRefusal = (err: unknown): err is HttpError => err instanceof HttpError && err.status < 500;

export async function advanceStream(core: WorkStreams, streamId: Id): Promise<void> {
  const stream = await getStream(core.ctx.db, streamId);
  if (!stream) return;
  if (stream.status === 'cancelled') await stopRuns(core, stream);
  if (stream.status === 'planning') await advancePlanning(core, stream);
  if (stream.approvedVersion === null) return;
  const plan = await getPlan(core.ctx.db, stream.id, stream.approvedVersion);
  if (!plan) return;
  const settled = await settleTasks(core, stream, plan);
  if (settled) await core.changed(stream);
  const current = await getStream(core.ctx.db, streamId);
  if (current?.status !== 'running') return;
  if (await finishWhenDone(core, current)) return;
  if (!current.paused) await startReady(core, current, plan);
}

async function startStreamRun(core: WorkStreams, stream: StreamRow, input: { builtin: BuiltinWorkflow; key: string; agentId: Id; instruction: string; taskId?: Id }): Promise<Id> {
  const run = await core.engine.startRun({
    workflowId: await builtinWorkflowId(core.ctx, stream.orgId, input.builtin),
    builtin: input.builtin,
    orgId: stream.orgId,
    projectId: stream.projectId,
    ...(input.taskId ? { taskId: input.taskId } : {}),
    context: { workStream: { id: stream.id, agentId: input.agentId, instruction: input.instruction } },
    startedBy: { kind: 'user', id: streamPayerId(stream) },
    idempotencyKey: streamRunKey(stream.id, input.key),
  });
  return run.id;
}

export async function lockedTasks(core: WorkStreams, stream: StreamRow): Promise<{ approved: WorkStreamPlanTask[]; locked: WorkStreamPlanTask[]; rows: TaskRow[] }> {
  if (stream.approvedVersion === null) return { approved: [], locked: [], rows: [] };
  const [plan, rows] = await Promise.all([getPlan(core.ctx.db, stream.id, stream.approvedVersion), listTasks(core.ctx.db, [stream.id])]);
  const approved = plan?.tasks ?? [];
  const keys = new Set(rows.filter(isLocked).map((r) => r.key));
  return { approved, locked: approved.filter((t) => keys.has(t.key)), rows };
}

async function advancePlanning(core: WorkStreams, stream: StreamRow): Promise<void> {
  const { db } = core.ctx;
  const run = stream.planRunId ? await getRunRow(db, stream.planRunId) : null;
  if (!run) return startPlanner(core, stream);
  if (ACTIVE_RUN.has(run.status)) return;
  if (run.status !== 'succeeded') return planFailed(core, stream, [{ code: 'run_failed', task: null, detail: run.error?.slice(0, MAX_DETAIL) ?? null }]);
  const answer = (await latestSteps(db, run.id)).find((s) => s.nodeId === STREAM_AGENT_NODE)?.output?.['result'];
  const { locked } = await lockedTasks(core, stream);
  const { tasks, issues } = readProposal(typeof answer === 'string' ? answer : '', await planScope(core.ctx, stream), locked);
  if (issues.length) return planFailed(core, stream, issues);
  const saved = await db.begin(async (tx) => {
    const current = await getStream(tx, stream.id, { forUpdate: true });
    if (current?.status !== 'planning' || current.planAttempt !== stream.planAttempt) return false;
    const version = await insertPlan(tx, { streamId: stream.id, hash: planHash(tasks), tasks, author: { kind: 'agent', id: stream.plannerAgentId }, note: stream.planInstruction });
    await tx`UPDATE workflow_streams SET status = 'proposed', plan_version = ${version}, plan_issues = '[]'::jsonb WHERE id = ${stream.id}`;
    return true;
  });
  if (!saved) return;
  await core.notify(stream, 'Proposed');
  await core.changed(stream);
}

async function startPlanner(core: WorkStreams, stream: StreamRow): Promise<void> {
  const { db } = core.ctx;
  try {
    const scope = await planScope(core.ctx, stream);
    const { locked } = await lockedTasks(core, stream);
    const previous = stream.planVersion === null ? null : await getPlan(db, stream.id, stream.planVersion);
    const runId = await startStreamRun(core, stream, {
      builtin: 'stream_plan',
      key: planStep(stream),
      agentId: stream.plannerAgentId,
      instruction: plannerPrompt({ goal: stream.goal, scope, previous: previous?.tasks ?? [], locked, instruction: stream.planInstruction }),
    });
    await db`UPDATE workflow_streams SET plan_run_id = ${runId} WHERE id = ${stream.id} AND plan_attempt = ${stream.planAttempt}`;
  } catch (err) {
    if (!isRefusal(err)) throw err;
    return planFailed(core, stream, [{ code: 'run_failed', task: null, detail: err.message.slice(0, MAX_DETAIL) }]);
  }
  await core.changed(stream);
  core.queue(stream.id);
}

async function planFailed(core: WorkStreams, stream: StreamRow, issues: WorkStreamPlanIssue[]): Promise<void> {
  const { db } = core.ctx;
  const rows = await db`
    UPDATE workflow_streams SET status = 'plan_failed', plan_issues = ${db.json(issues)}
    WHERE id = ${stream.id} AND status = 'planning' AND plan_attempt = ${stream.planAttempt} RETURNING id`;
  if (!rows.length) return;
  await core.notify(stream, 'PlanFailed');
  await core.changed(stream);
}

async function stopRuns(core: WorkStreams, stream: StreamRow): Promise<void> {
  const { db } = core.ctx;
  const planRun = await getRunByIdempotencyKey(db, stream.orgId, planRunKey(stream));
  const runs = new Set<Id>(planRun ? [planRun.id] : []);
  let stopped = false;
  for (const task of await listTasks(db, [stream.id])) {
    if (task.state !== 'started') continue;
    const runId = task.runId ?? (await getRunByIdempotencyKey(db, stream.orgId, taskRunKey(stream, task)))?.id;
    if (runId) runs.add(runId);
    await patchTask(db, task, runId ? { state: 'failed', reason: 'run_cancelled', runId } : { state: 'waiting' });
    stopped = true;
  }
  for (const runId of runs) {
    if (!ACTIVE_RUN.has((await getRunRow(db, runId))?.status ?? '')) continue;
    await core.engine.cancelRun({ runId, actingUserId: null, reason: 'The work stream was cancelled' }).catch((err: unknown) => {
      if (!isRefusal(err)) throw err;
    });
  }
  if (stopped) await core.changed(stream);
}

async function settleTasks(core: WorkStreams, stream: StreamRow, plan: PlanVersion): Promise<boolean> {
  const repos = await core.ctx.identity.listProjectRepos(stream.projectId);
  let changed = false;
  for (const row of await listTasks(core.ctx.db, [stream.id])) {
    const spec = plan.tasks.find((t) => t.key === row.key);
    if (!spec) continue;
    const patch = await settledState(core, stream, row, spec, repos);
    if (!patch || !(await patchTask(core.ctx.db, row, patch))) continue;
    changed = true;
    if (patch.state === 'started' || patch.runId) core.queue(stream.id);
    if (patch.state === 'failed' && stream.status !== 'cancelled') await core.notify(stream, 'TaskFailed', spec.title);
    if (patch.state) await moveOnBoard(core, { ...row, ...patch });
  }
  return changed;
}

async function settledState(core: WorkStreams, stream: StreamRow, row: TaskRow, spec: WorkStreamPlanTask, repos: ProjectRepo[]): Promise<TaskPatch | null> {
  switch (row.state) {
    case 'started':
      if (!row.runId) return attachOrRelease(core, stream, row);
      if (row.runStatus === 'failed') return failed('run_failed', (await getRunRow(core.ctx.db, row.runId))?.error);
      if (row.runStatus === 'cancelled') return failed('run_cancelled');
      return row.runStatus === 'succeeded' ? resultOfRun(core, stream, row, spec, repos) : null;
    case 'in_review':
      if (row.reason === 'pull_request_unchecked')
        return checkPullRequest(
          core,
          stream,
          row,
          repos.find((r) => r.id === spec.repoId),
        );
      if (row.prState === 'merged') return { state: 'done' };
      return row.prState === 'closed' ? failed('pull_request_closed') : null;
    case 'failed':
      if (stream.status === 'cancelled') return null;
      if (row.reason === 'pull_request_closed' && row.prState === 'merged') return { state: 'done', reason: null };
      if (row.reason === 'pull_request_closed' && row.prState === 'open') return { state: 'in_review', reason: null };
      return (row.reason === 'run_failed' || row.reason === 'run_cancelled') && row.runStatus && (ACTIVE_RUN.has(row.runStatus) || row.runStatus === 'succeeded')
        ? { state: 'started', reason: null, detail: null }
        : null;
    case 'waiting':
    case 'done':
      return null;
  }
}

const failed = (reason: WorkStreamReason, detail?: string | null): TaskPatch => ({ state: 'failed', reason, detail: detail?.slice(0, MAX_DETAIL) ?? null });

const planStep = (stream: Pick<StreamRow, 'planAttempt'>): string => `plan:${stream.planAttempt}`;
const planRunKey = (stream: Pick<StreamRow, 'id' | 'planAttempt'>): string => streamRunKey(stream.id, planStep(stream));
const taskRunKey = (stream: Pick<StreamRow, 'id'>, task: Pick<TaskRow, 'key' | 'attempt'>): string => streamRunKey(stream.id, `task:${task.key}:${task.attempt}`);

async function attachOrRelease(core: WorkStreams, stream: StreamRow, row: TaskRow): Promise<TaskPatch | null> {
  const run = await getRunByIdempotencyKey(core.ctx.db, stream.orgId, taskRunKey(stream, row));
  if (run) return { runId: run.id };
  return stream.status === 'running' && !stream.paused ? null : { state: 'waiting' };
}

async function resultOfRun(core: WorkStreams, stream: StreamRow, row: TaskRow, spec: WorkStreamPlanTask, repos: ProjectRepo[]): Promise<TaskPatch> {
  if (!spec.repoId) return { state: 'done' };
  const repo = repos.find((r) => r.id === spec.repoId);
  if (!repo?.githubRepo) return { state: 'in_review', reason: 'review_by_hand' };
  const url = (await latestSteps(core.ctx.db, row.runId!)).find((s) => s.nodeId === STREAM_AGENT_NODE)?.output?.['prUrl'];
  const named = typeof url === 'string' ? pullRequestOfTask({ source: { kind: 'github', externalId: url, url } }) : null;
  if (!named) return failed('no_pull_request');
  const candidate = { ...row, prRepo: named.repo.toLowerCase(), prNumber: named.number };
  if (candidate.prRepo !== repo.githubRepo.toLowerCase()) return failed('pull_request_mismatch', `${named.repo}#${named.number}`);
  return { prRepo: candidate.prRepo, prNumber: candidate.prNumber, state: 'in_review', reason: 'pull_request_unchecked', ...(await checkPullRequest(core, stream, candidate, repo)) };
}

async function checkPullRequest(core: WorkStreams, stream: StreamRow, row: TaskRow, repo: ProjectRepo | undefined): Promise<TaskPatch | null> {
  const { db, services } = core.ctx;
  if (!repo?.githubRepo || !row.prRepo || !row.prNumber || !row.runId) return null;
  const pull = await services
    .optional('github')
    ?.pulls.pull(stream.orgId, { repo: row.prRepo, number: row.prNumber })
    .catch((err: unknown) => void core.ctx.log.info({ err, streamId: stream.id, task: row.key }, 'the pull request of a stream task could not be checked yet'));
  if (!pull) return null;
  if (pull.headRef !== row.branch || pull.headRepo?.toLowerCase() !== row.prRepo || pull.baseRef !== pull.defaultBranch) return failed('pull_request_mismatch', `${row.prRepo}#${row.prNumber}`);
  const { runId, prRepo: prRepoName, prNumber } = row;
  const pr = await db.begin(async (tx) => {
    const saved = await upsertPullRequest(tx, { orgId: stream.orgId, repo: prRepoName, number: prNumber, url: pull.url });
    await linkRuns(tx, saved.id, [runId], 'created');
    await linkRelatedRuns(tx, saved.id);
    return saved;
  });
  if (!pull.open) await core.pullRequests.check(pr);
  core.queue(stream.id);
  return { reason: null, pullRequestId: pr.id };
}

const BOARD_STATUS: Partial<Record<TaskRow['state'], string>> = { started: 'in_progress', in_review: 'in_review', done: 'done' };

export async function moveOnBoard(core: WorkStreams, row: Pick<TaskRow, 'taskId' | 'state'>): Promise<void> {
  const status = BOARD_STATUS[row.state];
  if (!row.taskId || !status) return;
  await core.ctx.services
    .optional('tasks')
    ?.updateTask(row.taskId, { status }, { kind: 'system' })
    .catch((err: unknown) => core.ctx.log.info({ err, taskId: row.taskId, status }, 'the board has no such column or the task is gone; it stays where it is'));
}

async function finishWhenDone(core: WorkStreams, stream: StreamRow): Promise<boolean> {
  const { db } = core.ctx;
  const rows = await db`
    UPDATE workflow_streams s SET status = 'done', paused = false
    WHERE id = ${stream.id} AND status = 'running' AND NOT EXISTS (SELECT 1 FROM workflow_stream_tasks t WHERE t.stream_id = s.id AND t.state <> 'done') RETURNING id`;
  if (!rows.length) return false;
  await core.notify(stream, 'Done');
  await core.changed(stream);
  return true;
}

export function readyTasks(plan: readonly WorkStreamPlanTask[], rows: readonly Pick<TaskRow, 'key' | 'state'>[]): WorkStreamPlanTask[] {
  const state = new Map(rows.map((r) => [r.key, r.state]));
  return plan.filter((t) => state.get(t.key) === 'waiting' && t.dependsOn.every((d) => state.get(d) === 'done'));
}

const branchOf = (stream: StreamRow, key: string, attempt: number): string => `hive/stream-${stream.id.slice(0, 8)}-${key}${attempt > 1 ? `-${attempt}` : ''}`;

async function startReady(core: WorkStreams, stream: StreamRow, plan: PlanVersion): Promise<void> {
  const { db } = core.ctx;
  if (!(await isModuleOn(core.ctx, stream.orgId, 'workflows'))) return;
  if (!(await core.ctx.identity.getOrgRole(streamPayerId(stream), stream.orgId))) {
    await db`UPDATE workflow_streams SET paused = true WHERE id = ${stream.id}`;
    return core.changed(stream);
  }
  const rows = await listTasks(db, [stream.id]);
  const ready = readyTasks(plan.tasks, rows);
  const slots = Math.min(stream.maxParallel! - rows.filter((r) => r.state === 'started').length, stream.maxStarts! - stream.starts);
  if (ready.length) {
    const usedUp = stream.starts >= stream.maxStarts! || (await core.spend(stream)).costUsd >= stream.budgetUsd!;
    if (usedUp) await budgetUsedUp(core, stream);
    else if (slots > 0) await claim(core, stream, rows, ready.slice(0, slots));
  }
  const claimed = (await listTasks(db, [stream.id])).filter((r) => r.state === 'started' && !r.runId);
  for (const row of claimed) await launch(core, stream, plan, row);
  if (claimed.length) {
    await core.changed(stream);
    core.queue(stream.id);
  }
}

async function budgetUsedUp(core: WorkStreams, stream: StreamRow): Promise<void> {
  const rows = await core.ctx.db`UPDATE workflow_streams SET budget_hit_at = now() WHERE id = ${stream.id} AND budget_hit_at IS NULL RETURNING id`;
  if (!rows.length) return;
  await core.notify(stream, 'Budget');
  await core.changed(stream);
}

async function claim(core: WorkStreams, stream: StreamRow, rows: TaskRow[], tasks: WorkStreamPlanTask[]): Promise<void> {
  const claims = tasks.map((t) => ({ key: t.key, branch: branchOf(stream, t.key, (rows.find((r) => r.key === t.key)?.attempt ?? 0) + 1) }));
  await core.ctx.db.begin(async (tx) => {
    const current = await getStream(tx, stream.id, { forUpdate: true });
    if (current?.status !== 'running' || current.paused || current.approvedHash !== stream.approvedHash || current.starts !== stream.starts) return;
    await claimTasks(tx, stream, claims);
  });
}

async function launch(core: WorkStreams, stream: StreamRow, plan: PlanVersion, row: TaskRow): Promise<void> {
  const task = plan.tasks.find((t) => t.key === row.key);
  if (!task || !row.branch) return;
  try {
    const repo = (await core.ctx.identity.listProjectRepos(stream.projectId)).find((r) => r.id === task.repoId) ?? null;
    if (task.repoId && !repo) {
      await patchTask(core.ctx.db, row, failed('could_not_start'));
      return;
    }
    const taskId = await taskOnBoard(core, stream, task, row);
    const runId = await startStreamRun(core, stream, {
      builtin: 'stream_task',
      key: `task:${row.key}:${row.attempt}`,
      agentId: task.agentId,
      taskId,
      instruction: taskPrompt({ task, repo, branch: row.branch, done: await finishedDependencies(core, stream, plan, task) }),
    });
    await patchTask(core.ctx.db, row, { runId });
    await moveOnBoard(core, { taskId, state: 'started' });
  } catch (err) {
    if (!isRefusal(err)) throw err;
    if (await patchTask(core.ctx.db, row, failed('could_not_start', err.message))) await core.notify(stream, 'TaskFailed', task.title);
  }
}

async function taskOnBoard(core: WorkStreams, stream: StreamRow, task: WorkStreamPlanTask, row: TaskRow): Promise<Id> {
  const tasks = core.ctx.services.get('tasks');
  const actor = { kind: 'user' as const, id: streamPayerId(stream) };
  const content = { title: task.title, description: boardDescription(task), repoId: task.repoId };
  const existing = row.taskId ? await tasks.getTask(row.taskId) : null;
  if (existing) {
    await tasks.updateTask(existing.id, content, actor);
    return existing.id;
  }
  const { task: created } = await tasks.createTaskDeduped({ orgId: stream.orgId, projectId: stream.projectId, ...content, dedupeKey: `work-stream:${stream.id}:${task.key}` }, actor);
  await patchTask(core.ctx.db, row, { taskId: created.id });
  return created.id;
}

async function finishedDependencies(core: WorkStreams, stream: StreamRow, plan: PlanVersion, task: WorkStreamPlanTask): Promise<{ title: string; url: string | null }[]> {
  const rows = await listTasks(core.ctx.db, [stream.id]);
  return task.dependsOn.map((key) => {
    const row = rows.find((r) => r.key === key);
    return { title: plan.tasks.find((t) => t.key === key)?.title ?? key, url: row?.prRepo && row.prNumber ? pullRequestUrl(row.prRepo, row.prNumber) : null };
  });
}

export const pullRequestUrl = (repo: string, number: number): string => `https://github.com/${repo}/pull/${number}`;
