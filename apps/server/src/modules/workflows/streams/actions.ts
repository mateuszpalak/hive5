import { roleAtLeast, type Id, type JsonObject, type OrgRole, type WorkStreamLimits, type WorkStreamPlanIssue, type WorkStreamPlanTask } from '@hive/contracts';
import { badRequest, conflict, forbidden, notFound, projectArchived, sm, type Tx } from '../../../sdk.ts';
import { lockedTasks, moveOnBoard } from './advance.ts';
import { streamPayerId, type WorkStreams } from './core.ts';
import { agentsForPerson, isLocked, lockedTaskIssues, planHash, planIssues, planScope, sameTask } from './plan.ts';
import { addWaitingTasks, getPlan, getStream, insertPlan, insertStream, listTasks, patchTask, removeTasksExcept, resetTasks, setLimits, type StreamRow } from './store.ts';

export interface StreamActor {
  userId: Id;
  orgId: Id;
  role: OrgRole;
}

const OPEN: readonly StreamRow['status'][] = ['planning', 'plan_failed', 'proposed', 'running'];

export async function loadStream(core: WorkStreams, actor: Pick<StreamActor, 'orgId'>, id: Id): Promise<StreamRow> {
  const stream = await getStream(core.ctx.db, id);
  if (!stream || stream.orgId !== actor.orgId) throw notFound(sm('streamNotFound'));
  return stream;
}

export const mayManage = (stream: StreamRow, userId: Id): boolean => streamPayerId(stream) === userId;
export const mayStop = (stream: StreamRow, actor: Pick<StreamActor, 'userId' | 'role'>): boolean => mayManage(stream, actor.userId) || roleAtLeast(actor.role, 'admin');

const describe = (issues: readonly WorkStreamPlanIssue[]): string => [...new Set(issues.map((i) => [i.code, i.task, i.detail].filter(Boolean).join(' ')))].slice(0, 5).join('; ');

function assertUsable(issues: readonly WorkStreamPlanIssue[]): void {
  if (issues.length) throw badRequest(sm('streamPlanInvalid', { issues: describe(issues) }));
}

type Change = (tx: Tx, stream: StreamRow) => Promise<JsonObject | void>;

async function change(core: WorkStreams, actor: StreamActor, id: Id, opts: { action: string; who: 'payer' | 'payer_or_admin'; from: readonly StreamRow['status'][] }, apply: Change): Promise<void> {
  const loaded = await loadStream(core, actor, id);
  if (opts.who === 'payer' && !mayManage(loaded, actor.userId)) throw forbidden(sm('streamOnlyPayer'));
  if (!mayStop(loaded, actor)) throw forbidden(sm('streamOnlyPayerOrAdmin'));
  const data = await core.locks.run(id, () =>
    core.ctx.db.begin(async (tx) => {
      const stream = await getStream(tx, id, { forUpdate: true });
      if (!stream || !opts.from.includes(stream.status)) throw conflict(sm('streamNotPossibleNow'));
      return (await apply(tx, stream)) ?? {};
    }),
  );
  await core.ctx.audit({ orgId: actor.orgId, actor: { kind: 'user', id: actor.userId }, action: `workflow.stream.${opts.action}`, target: id, data });
  await core.changed(loaded);
  core.queue(id);
}

export async function createStream(core: WorkStreams, actor: StreamActor, input: { projectId: Id; title: string; goal: string; plannerAgentId: Id }): Promise<StreamRow> {
  const project = await core.ctx.identity.getProject(input.projectId);
  if (!project || project.orgId !== actor.orgId) throw notFound(sm('projectNotFound'));
  if (project.archivedAt) throw projectArchived();
  if (!(await agentsForPerson(core.ctx, actor.orgId, actor.userId)).some((a) => a.id === input.plannerAgentId)) throw badRequest(sm('streamAgentNotAllowed'));
  const stream = await insertStream(core.ctx.db, { ...input, orgId: actor.orgId, createdBy: actor.userId });
  await core.ctx.audit({ orgId: actor.orgId, actor: { kind: 'user', id: actor.userId }, action: 'workflow.stream.created', target: stream.id, data: { projectId: input.projectId } });
  await core.changed(stream);
  core.queue(stream.id);
  return stream;
}

async function assertPlan(core: WorkStreams, stream: StreamRow, tasks: readonly WorkStreamPlanTask[]): Promise<{ approved: WorkStreamPlanTask[] }> {
  const { approved, rows } = await lockedTasks(core, stream);
  assertUsable([...planIssues(tasks, await planScope(core.ctx, stream)), ...lockedTaskIssues(approved, rows, tasks)]);
  return { approved };
}

export function approvePlan(core: WorkStreams, actor: StreamActor, id: Id, input: WorkStreamLimits & { version: number; hash: string }): Promise<void> {
  return change(core, actor, id, { action: 'approved', who: 'payer', from: ['proposed'] }, async (tx, stream) => {
    const plan = stream.planVersion === null ? null : await getPlan(tx, id, stream.planVersion);
    if (!plan || plan.version !== input.version || plan.hash !== input.hash || planHash(plan.tasks) !== input.hash) throw conflict(sm('streamPlanChanged'));
    const project = await core.ctx.identity.getProject(stream.projectId);
    if (!project || project.archivedAt) throw projectArchived();
    const { approved } = await assertPlan(core, stream, plan.tasks);
    const keys = plan.tasks.map((t) => t.key);
    await removeTasksExcept(tx, id, keys);
    await addWaitingTasks(tx, id, keys);
    const reworded = plan.tasks.filter((t) => {
      const before = approved.find((a) => a.key === t.key);
      return before !== undefined && !sameTask(before, t);
    });
    await resetTasks(
      tx,
      id,
      reworded.map((t) => t.key),
    );
    await setLimits(tx, id, input);
    await tx`
      UPDATE workflow_streams SET status = 'running', paused = false, approved_version = ${plan.version}, approved_hash = ${plan.hash}, approved_at = now()
      WHERE id = ${id}`;
    return { version: plan.version, hash: plan.hash, tasks: plan.tasks.length, budgetUsd: input.budgetUsd, maxStarts: input.maxStarts, maxParallel: input.maxParallel };
  });
}

export function savePlan(core: WorkStreams, actor: StreamActor, id: Id, input: { baseHash: string; tasks: WorkStreamPlanTask[] }): Promise<void> {
  return change(core, actor, id, { action: 'plan_changed', who: 'payer', from: ['proposed', 'running'] }, async (tx, stream) => {
    const base = stream.planVersion === null ? null : await getPlan(tx, id, stream.planVersion);
    if (base?.hash !== input.baseHash) throw conflict(sm('streamPlanChanged'));
    await assertPlan(core, stream, input.tasks);
    const version = await insertPlan(tx, { streamId: id, hash: planHash(input.tasks), tasks: input.tasks, author: { kind: 'user', id: actor.userId }, note: null });
    await tx`UPDATE workflow_streams SET status = 'proposed', plan_version = ${version}, plan_issues = '[]'::jsonb WHERE id = ${id}`;
    return { version };
  });
}

export function askForNewPlan(core: WorkStreams, actor: StreamActor, id: Id, instruction: string): Promise<void> {
  return change(core, actor, id, { action: 'replan', who: 'payer', from: ['plan_failed', 'proposed', 'running'] }, async (tx) => {
    await tx`
      UPDATE workflow_streams SET status = 'planning', plan_attempt = plan_attempt + 1, plan_run_id = NULL, plan_instruction = ${instruction}, plan_issues = '[]'::jsonb
      WHERE id = ${id}`;
  });
}

export async function keepApprovedPlan(core: WorkStreams, actor: StreamActor, id: Id): Promise<void> {
  const before = await loadStream(core, actor, id);
  await change(core, actor, id, { action: 'change_discarded', who: 'payer', from: ['planning', 'plan_failed', 'proposed'] }, async (tx, stream) => {
    if (stream.approvedVersion === null) throw conflict(sm('streamNotPossibleNow'));
    await tx`UPDATE workflow_streams SET status = 'running', plan_version = approved_version, plan_issues = '[]'::jsonb WHERE id = ${id}`;
  });
  if (before.status !== 'planning' || !before.planRunId) return;
  await core.engine.cancelRun({ runId: before.planRunId, actingUserId: actor.userId }).catch((err: unknown) => core.ctx.log.info({ err, streamId: id }, 'the planning run had already ended'));
}

export function pauseStream(core: WorkStreams, actor: StreamActor, id: Id): Promise<void> {
  return change(core, actor, id, { action: 'paused', who: 'payer_or_admin', from: ['running'] }, async (tx) => {
    await tx`UPDATE workflow_streams SET paused = true WHERE id = ${id}`;
  });
}

export function resumeStream(core: WorkStreams, actor: StreamActor, id: Id): Promise<void> {
  return change(core, actor, id, { action: 'resumed', who: 'payer', from: ['running'] }, async (tx) => {
    await tx`UPDATE workflow_streams SET paused = false WHERE id = ${id}`;
  });
}

export function cancelStream(core: WorkStreams, actor: StreamActor, id: Id): Promise<void> {
  return change(core, actor, id, { action: 'cancelled', who: 'payer_or_admin', from: OPEN }, async (tx) => {
    await tx`UPDATE workflow_streams SET status = 'cancelled', paused = false WHERE id = ${id}`;
  });
}

export function changeLimits(core: WorkStreams, actor: StreamActor, id: Id, limits: WorkStreamLimits): Promise<void> {
  return change(core, actor, id, { action: 'limits_changed', who: 'payer', from: ['running'] }, async (tx) => {
    await setLimits(tx, id, limits);
    return { ...limits };
  });
}

async function taskOf(tx: Tx, streamId: Id, key: string) {
  const task = (await listTasks(tx, [streamId])).find((t) => t.key === key);
  if (!task) throw notFound(sm('taskNotFound'));
  return task;
}

export function retryTask(core: WorkStreams, actor: StreamActor, id: Id, key: string): Promise<void> {
  return change(core, actor, id, { action: 'task_retried', who: 'payer', from: ['running'] }, async (tx) => {
    const task = await taskOf(tx, id, key);
    if (task.state !== 'failed') throw conflict(sm('streamNotPossibleNow'));
    await resetTasks(tx, id, [key]);
    return { task: key, attempt: task.attempt + 1 };
  });
}

export function markTaskDone(core: WorkStreams, actor: StreamActor, id: Id, key: string): Promise<void> {
  return change(core, actor, id, { action: 'task_marked_done', who: 'payer', from: ['running', 'proposed'] }, async (tx) => {
    const task = await taskOf(tx, id, key);
    if (isLocked(task) ? task.state !== 'in_review' : task.state !== 'failed') throw conflict(sm('streamNotPossibleNow'));
    await patchTask(tx, task, { state: 'done', reason: null, detail: null, doneBy: actor.userId });
    void moveOnBoard(core, { taskId: task.taskId, state: 'done' });
    return { task: key };
  });
}
