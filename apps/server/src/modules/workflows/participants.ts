import type { Id, JsonObject } from '@hive/contracts';
import type { ModuleContext } from '../../sdk.ts';
import { extraDeciders, levelsOf, memberMaps } from './gates.ts';
import * as store from './store.ts';
import type { RunRow, WorkflowRunView } from './types.ts';

/**
 * PLQ-608 (D66, PLQ-604 c1): whether `userId` takes part in the run (who that is:
 * `store.participantSql`), including people the gate rules allow now and the current assignee of a
 * human task.
 */
export async function isRunParticipant(ctx: ModuleContext, run: RunRow, userId: Id): Promise<boolean> {
  if ((run.startedByKind === 'user' && run.startedById === userId) || run.actingUserId === userId) return true;
  const [row] = await ctx.db<{ ok: boolean }[]>`SELECT EXISTS (SELECT 1 FROM workflow_runs r WHERE r.id = ${run.id} AND ${store.participantSql(ctx.db, userId)}) AS ok`;
  if (row?.ok) return true;
  // a gate's rules may name a person now (e.g. a role they got after the gate opened). The admin
  // override (an admin may decide any gate) is not a gate role: admins see status only (D66 d1).
  const pending = (await store.listApprovals(ctx.db, run.id)).filter((a) => a.status === 'pending');
  if (pending.length) {
    const { roles } = await memberMaps(ctx, run.orgId);
    if (pending.some((a) => extraDeciders(a.approverIds, levelsOf(a), roles).includes(userId))) return true;
  }
  // human task steps: the task's current assignee (the task may have been reassigned)
  const tasks = ctx.services.optional('tasks');
  if (!tasks) return false;
  const steps = (await store.latestSteps(ctx.db, run.id)).filter((s) => s.nodeKind === 'human_task' && typeof s.meta['taskId'] === 'string');
  for (const s of steps) {
    const task = await tasks.getTask(s.meta['taskId'] as string).catch(() => null);
    if (task?.assignee?.kind === 'user' && task.assignee.id === userId) return true;
  }
  return false;
}

/**
 * The run as a non-participant sees it: existence, status and timing of the run and its steps; no
 * context, step input / output / log, review or rules card. `error` only for admins (d1).
 */
export function restrictRunView(view: WorkflowRunView, opts: { showError: boolean }): WorkflowRunView {
  const task = view.context['task'];
  const t = task && typeof task === 'object' && !Array.isArray(task) ? (task as JsonObject) : null;
  return {
    ...view,
    context: t ? { task: { id: t['id'] ?? null, number: t['number'] ?? null, title: t['title'] ?? null } } : {},
    steps: view.steps.map((s) => ({
      id: s.id,
      runId: s.runId,
      nodeId: s.nodeId,
      status: s.status,
      attempt: s.attempt,
      input: {},
      output: null,
      log: '',
      error: null,
      startedAt: s.startedAt,
      finishedAt: s.finishedAt,
      ...('nodeKind' in s ? { nodeKind: (s as { nodeKind: string }).nodeKind } : {}),
    })),
    error: opts.showError ? view.error : null,
    idempotencyKey: null,
    provenance: null,
    restricted: true,
  };
}
