import type { Actor } from '../identity.ts';
import type { CreateTaskInput, Task, TaskSourceKind, TaskUpdateOrigin, UpdateTaskInput } from '../tasks.ts';
import type { Id, JsonObject } from '../primitives.ts';
import type { TaskActivity, TaskActivityKind } from '../modules.ts';

export interface TaskSyncPort {
  findBySource(orgId: Id, kind: TaskSourceKind, externalId: string): Promise<Task | null>;
  isTombstoned(orgId: Id, kind: TaskSourceKind, externalId: string): Promise<boolean>;
  createTask(input: CreateTaskInput, actor: Actor, options: { origin: TaskUpdateOrigin }): Promise<Task>;
  updateTask(taskId: Id, patch: UpdateTaskInput, actor: Actor, options: { origin: TaskUpdateOrigin; silent?: boolean }): Promise<Task>;
  recordActivity(task: Pick<Task, 'id' | 'orgId' | 'projectId' | 'boardId'>, actor: Actor, kind: TaskActivityKind, data?: JsonObject): Promise<TaskActivity>;
}
