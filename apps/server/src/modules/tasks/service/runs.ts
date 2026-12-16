import type { Actor, AgentRunResult, Id, RunProvenance, RunStatus, Task, TaskLink, UpdateTaskInput, WorkflowRun } from '@hive/contracts';
import { badRequest, HttpError, notFound, sm } from '../../../sdk.ts';
import { buildAgentPrompt } from '../prompt.ts';
import { rowToTask } from '../repo.ts';
import type { AssignAgentInput, TaskAgentRun } from '../types.ts';
import { findAgentRun, storedAgentRuns } from '../stored-json.ts';
import type { TaskActivityLog } from './activity.ts';
import type { TaskBoardStore } from './boards.ts';
import type { TaskComments } from './comments.ts';
import type { TasksDeps } from './deps.ts';
import type { TaskMoves, TaskUpdates } from './tasks.ts';
import { errorMessage } from '@hive/contracts';

const TERMINAL_RUN: RunStatus[] = ['succeeded', 'failed', 'cancelled'];
const TERMINAL_WORKFLOW: WorkflowRun['status'][] = ['succeeded', 'failed', 'cancelled'];

export interface TaskAgentRunParts {
  boards: Pick<TaskBoardStore, 'columnsOf'>;
  activity: Pick<TaskActivityLog, 'recordActivity'>;
  comments: Pick<TaskComments, 'addComment' | 'listComments'>;
  updates: Pick<TaskUpdates, 'updateTask'>;
  moves: Pick<TaskMoves, 'moveTask'>;
}

export function createTaskAgentRuns(deps: TasksDeps, parts: TaskAgentRunParts) {
  const { ctx, db, bus, background, audience, notify, loadRow, getTask, taskKey } = deps;
  const { columnsOf } = parts.boards;
  const { recordActivity } = parts.activity;
  const { addComment, listComments } = parts.comments;
  const { updateTask } = parts.updates;
  const { moveTask } = parts.moves;

  async function assignToAgent(taskId: Id, input: AssignAgentInput, actor: Actor): Promise<{ task: Task; runId: Id | null }> {
    const agents = ctx.services.agents;
    const current = await getTask(taskId);
    if (!current) throw notFound(sm('taskNotFound'));
    const agent = await agents.getAgent(input.agentId);
    if (!agent || agent.orgId !== current.orgId) throw badRequest(sm('agentNotFoundOrganization'));

    let task = await updateTask(taskId, { assignee: { kind: 'agent', id: agent.id }, ...(input.repoId ? { repoId: input.repoId } : {}) }, actor);
    if (input.run === false) return { task, runId: null };

    const columns = await columnsOf(task.projectId, task.boardId);
    const prompt = buildAgentPrompt({
      task,
      key: await taskKey(task),
      columns,
      comments: await listComments(taskId),
      ...(input.instruction ? { instruction: input.instruction } : {}),
    });
    let handle;
    try {
      handle = await agents.runAgent(agent.id, {
        prompt,
        actingUserId: input.actingUserId,
        ...(input.runnerTarget ? { runnerTarget: input.runnerTarget } : {}),
        ...(input.waitForMe ? { waitForMe: true } : {}),
        context: {
          projectId: task.projectId,
          taskId: task.id,
          ...(input.repoId ? { repoId: input.repoId } : {}),
          ...(task.context.conversation ? { transcript: task.context.conversation.transcript, channelId: task.context.conversation.channelId } : {}),
        },
      });
    } catch (err) {
      if (err instanceof HttpError) throw err;
      throw badRequest(sm('couldNotStartAgent', { error: errorMessage(err) }));
    }

    const entry: TaskAgentRun = { runId: handle.runId, agentId: agent.id, agentName: agent.name, status: 'running', startedAt: new Date().toISOString(), finishedAt: null, startedBy: actor };
    const runs = [...storedAgentRuns(task.context, ctx.log, task.id), entry].slice(-20);
    const patch: UpdateTaskInput = { context: { ...task.context, agentRuns: runs } };
    const inProgress = columns.find((c) => c.key === 'in_progress');
    const startIdx = columns.findIndex((c) => c.key === task.status);
    const progressIdx = columns.findIndex((c) => c.key === 'in_progress');
    if (inProgress && startIdx >= 0 && startIdx < progressIdx) patch.status = 'in_progress';
    task = await updateTask(taskId, patch, actor);
    await recordActivity(task, actor, 'agent_run_started', { runId: handle.runId, agentId: agent.id, agentName: agent.name });

    background('agent run completion', async () => {
      const done: AgentRunResult = await handle.done;
      await finishAgentRun(done.runId, done);
    });
    return { task, runId: handle.runId };
  }

  async function finishAgentRun(runId: Id, result: { status: RunStatus; result: string | null; error: string | null }): Promise<void> {
    if (!TERMINAL_RUN.includes(result.status)) return;
    const outcome = await db.begin(async (tx) => {
      const [hit] = await tx<{ id: Id }[]>`
        SELECT id FROM tasks WHERE context @> ${tx.json({ agentRuns: [{ runId }] } as never)} LIMIT 1`;
      if (!hit) return null;
      const row = await loadRow(tx, hit.id, true);
      if (!row) return null;
      const task = rowToTask(row);
      const runs = storedAgentRuns(task.context, ctx.log, task.id);
      const found = findAgentRun(runs, runId, ctx.log, task.id);
      if (!found || TERMINAL_RUN.includes(found.run.status)) return null;
      const run = { ...found.run, status: result.status, finishedAt: new Date().toISOString() };
      runs[found.index] = run;
      await tx`UPDATE tasks SET context = ${tx.json({ ...task.context, agentRuns: runs } as never)} WHERE id = ${task.id}`;
      return { task, run };
    });
    if (!outcome) return;
    const { task, run } = outcome;
    const agentActor: Actor = { kind: 'agent', id: run.agentId };
    await recordActivity(task, agentActor, 'agent_run_finished', {
      runId,
      agentId: run.agentId,
      agentName: run.agentName,
      status: result.status,
      ...(result.error ? { error: result.error.slice(0, 2000) } : {}),
    });
    if (result.status === 'succeeded' && result.result?.trim()) {
      await addComment(task.id, result.result, agentActor, { runId });
    }
    const fresh = await getTask(task.id);
    if (fresh) await bus.emit('task.updated', { task: fresh, changes: ['context'] }, audience(fresh.projectId));
    if (fresh && result.status === 'succeeded' && fresh.status === 'in_progress') {
      const columns = await columnsOf(fresh.projectId, fresh.boardId);
      if (columns.some((c) => c.key === 'in_review')) await moveTask(fresh.id, { status: 'in_review', index: 0 }, agentActor);
    }
    if (run.startedBy.kind === 'user') {
      const key = await taskKey(task);
      await notify([run.startedBy.id], {
        title: result.status === 'succeeded' ? sm('notify.agentFinishedTask', { agent: run.agentName, task: key }) : sm('notify.agentTaskFailed', { agent: run.agentName, task: key }),
        body: result.status === 'succeeded' ? task.title : (result.error ?? sm('notify.agentRunEndedWithError')),
        link: `/tasks/${task.id}`,
      });
    }
  }

  return { assignToAgent, finishAgentRun };
}

export type TaskWorkflowRuns = ReturnType<typeof createTaskWorkflowRuns>;

export function createTaskWorkflowRuns(deps: Pick<TasksDeps, 'ctx' | 'db' | 'getTask' | 'taskKey'>, activity: Pick<TaskActivityLog, 'recordActivity'>, updates: Pick<TaskUpdates, 'updateTask'>) {
  const { ctx, db, getTask, taskKey } = deps;
  const { recordActivity } = activity;
  const { updateTask } = updates;

  async function runWorkflow(taskId: Id, workflowId: Id, actor: Actor, opts: { provenance?: RunProvenance } = {}): Promise<{ task: Task; runId: Id }> {
    const workflows = ctx.services.taskWorkflows;
    const task = await getTask(taskId);
    if (!task) throw notFound(sm('taskNotFound'));
    const key = await taskKey(task);
    const run = await workflows.startRun({
      workflowId,
      orgId: task.orgId,
      projectId: task.projectId,
      taskId: task.id,
      startedBy: actor,
      ...(opts.provenance ? { provenance: opts.provenance } : {}),
      context: {
        taskKey: key,
        task: {
          id: task.id,
          key,
          number: task.number,
          title: task.title,
          description: task.description,
          status: task.status,
          priority: task.priority,
          labels: task.labels,
          sourceKind: task.source.kind,
          sourceUrl: task.source.url ?? null,
          externalId: task.source.externalId ?? null,
        },
        ...(task.context.conversation ? { transcript: task.context.conversation.transcript } : {}),
      },
    });
    const links: TaskLink[] = [...task.links.filter((l) => !(l.kind === 'workflow_run' && l.runId === run.id)), { kind: 'workflow_run', runId: run.id }];
    const updated = await updateTask(taskId, { links }, actor, { silent: true });
    await recordActivity(updated, actor, 'workflow_started', { runId: run.id, workflowId });
    return { task: updated, runId: run.id };
  }

  async function onWorkflowRunUpdated(run: WorkflowRun): Promise<void> {
    if (!run.taskId || !TERMINAL_WORKFLOW.includes(run.status)) return;
    const task = await getTask(run.taskId);
    if (!task) return;
    const recorded = await db.begin(async (tx) => {
      await tx`SELECT pg_advisory_xact_lock(hashtext(${`task_workflow:${run.id}`}))`;
      const [seen] = await tx`
        SELECT 1 AS x FROM task_activity WHERE task_id = ${task.id} AND kind = 'workflow_finished' AND data @> ${tx.json({ runId: run.id } as never)} LIMIT 1`;
      if (seen) return false;
      await recordActivity(task, { kind: 'system' }, 'workflow_finished', { runId: run.id, workflowId: run.workflowId, status: run.status }, tx);
      return true;
    });
    if (!recorded) return;
    if (!task.links.some((l) => l.kind === 'workflow_run' && l.runId === run.id)) {
      await updateTask(task.id, { links: [...task.links, { kind: 'workflow_run', runId: run.id }] }, { kind: 'system' }, { silent: true, origin: 'internal' });
    }
  }

  return { runWorkflow, onWorkflowRunUpdated };
}
