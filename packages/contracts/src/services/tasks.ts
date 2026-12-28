import type { Actor } from '../identity.ts';
import type { CreateTaskInput, Task, TaskConversation, TaskConversationReader, UpdateTaskInput } from '../tasks.ts';
import type { Id, JsonObject } from '../primitives.ts';
import type { RunProvenance } from '../runs.ts';
import type { AssignAgentInput, CreateFromConversationInput, MoveTaskInput, TaskActivity, TaskBoard, TaskColumn, TaskComment, TaskFilter } from '../modules.ts';

export interface TasksService {
  createTask(input: CreateTaskInput, actor: Actor): Promise<Task>;
  updateTask(taskId: Id, patch: UpdateTaskInput, actor: Actor): Promise<Task>;
  getTask(taskId: Id): Promise<Task | null>;
  readConversation(taskId: Id, reader: TaskConversationReader): Promise<TaskConversation | null>;
  listTasks(filter: TaskFilter): Promise<Task[]>;
  deleteTask(taskId: Id, actor: Actor): Promise<void>;
  moveTask(taskId: Id, input: MoveTaskInput, actor: Actor): Promise<Task>;
  listColumns(projectId: Id, boardId?: Id): Promise<TaskColumn[]>;
  listBoards(projectId: Id): Promise<TaskBoard[]>;
  addComment(taskId: Id, body: string, author: Actor, metadata?: JsonObject): Promise<TaskComment>;
  listComments(taskId: Id): Promise<TaskComment[]>;
  listActivity(taskId: Id): Promise<TaskActivity[]>;
  createFromConversation(input: CreateFromConversationInput, actor: Actor): Promise<Task>;
  assignToAgent(taskId: Id, input: AssignAgentInput, actor: Actor): Promise<{ task: Task; runId: Id | null }>;
  runWorkflow(taskId: Id, workflowId: Id, actor: Actor, opts?: { provenance?: RunProvenance }): Promise<{ task: Task; runId: Id }>;
  createTaskDeduped(input: CreateTaskInput & { dedupeKey: string }, actor: Actor): Promise<{ task: Task; reused: boolean }>;
  findTaskByDedupeKey(orgId: Id, key: string, opts?: { openOnly?: boolean }): Promise<Task | null>;
}
