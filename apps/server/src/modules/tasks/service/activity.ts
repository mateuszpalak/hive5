import type { Actor, Id, JsonObject, Task } from '@hive/contracts';
import type { Queryable } from '../../../sdk.ts';
import { actorCols, rowToActivity, type ActivityRow } from '../repo.ts';
import type { TaskActivity, TaskActivityKind } from '../types.ts';
import type { TasksDeps } from './deps.ts';

export type TaskActivityLog = ReturnType<typeof createTaskActivity>;

export function createTaskActivity(deps: Pick<TasksDeps, 'db' | 'bus' | 'audience'>) {
  const { db, bus, audience } = deps;

  async function recordActivity(task: Pick<Task, 'id' | 'orgId' | 'projectId' | 'boardId'>, actor: Actor, kind: TaskActivityKind, data: JsonObject = {}, q: Queryable = db): Promise<TaskActivity> {
    const a = actorCols(actor);
    const [row] = await q<ActivityRow[]>`
      INSERT INTO task_activity (org_id, task_id, actor_kind, actor_id, kind, data)
      VALUES (${task.orgId}, ${task.id}, ${a.kind}, ${a.id}, ${kind}, ${q.json(data as never)})
      RETURNING id, task_id, actor_kind, actor_id, kind, data, created_at`;
    const activity = rowToActivity(row!);
    await bus.emit('task.activity.created', { taskId: task.id, projectId: task.projectId, boardId: task.boardId, activity }, audience(task.projectId));
    return activity;
  }

  async function listActivity(taskId: Id): Promise<TaskActivity[]> {
    const rows = await db<ActivityRow[]>`
      SELECT id, task_id, actor_kind, actor_id, kind, data, created_at FROM task_activity WHERE task_id = ${taskId} ORDER BY seq LIMIT 500`;
    return rows.map(rowToActivity);
  }

  return { recordActivity, listActivity };
}
