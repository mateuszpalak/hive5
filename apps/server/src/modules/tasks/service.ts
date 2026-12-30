import type { Actor, CreateTaskInput, Id, JsonObject, RunStatus, Task, TasksService, UpdateTaskInput, WorkflowRun } from '@hive/contracts';
import type { ModuleContext, Queryable } from '../../sdk.ts';
import { createTaskActivity } from './service/activity.ts';
import { createTaskBoardEditor, createTaskBoardLayout, createTaskBoardStore, type BoardInput } from './service/boards.ts';
import { createTaskComments } from './service/comments.ts';
import { createTaskConversations, createTaskFromConversation } from './service/conversation.ts';
import { createTasksDeps } from './service/deps.ts';
import { createTaskAgentRuns, createTaskWorkflowRuns } from './service/runs.ts';
import { createTaskCreation, createTaskMoves, createTaskPlacement, createTaskQueries, createTaskUpdates, createTaskValidation, type CreateOptions, type UpdateOptions } from './service/tasks.ts';
import type { TaskActivity, TaskActivityKind, TaskBoard, TaskColumn, TaskComment } from './types.ts';

export { LINEAR_TEAM_RE, MAX_BOARD_REPOS, type BoardInput } from './service/boards.ts';
export type { CreateOptions, UpdateOptions } from './service/tasks.ts';

export interface TasksServiceImpl extends TasksService {
  updateTask(taskId: Id, patch: UpdateTaskInput, actor: Actor, options?: UpdateOptions): Promise<Task>;
  createTask(input: CreateTaskInput, actor: Actor, options?: CreateOptions): Promise<Task>;
  setColumns(
    projectId: Id,
    columns: { key?: string | null; name: string; color?: string | null; isDone?: boolean }[],
    actor: Actor,
    options?: { moveTo?: string; boardId?: Id },
  ): Promise<TaskColumn[]>;
  getBoard(boardId: Id): Promise<TaskBoard | null>;
  seedProject(projectId: Id, createdBy: Id | null): Promise<void>;
  createBoard(projectId: Id, input: BoardInput & { name: string; copyColumnsFrom?: Id | null }, actor: Actor): Promise<TaskBoard>;
  updateBoard(boardId: Id, patch: BoardInput & { isDefault?: true }, actor: Actor): Promise<TaskBoard>;
  reorderBoards(projectId: Id, boardIds: Id[], actor: Actor): Promise<TaskBoard[]>;
  deleteBoard(boardId: Id, options: { moveTo?: Id }, actor: Actor): Promise<{ moved: number; to: TaskBoard }>;
  updateComment(commentId: Id, body: string, actor: Actor): Promise<TaskComment>;
  deleteComment(commentId: Id, actor: Actor): Promise<void>;
  getComment(commentId: Id): Promise<TaskComment | null>;
  recordActivity(task: Pick<Task, 'id' | 'orgId' | 'projectId' | 'boardId'>, actor: Actor, kind: TaskActivityKind, data?: JsonObject, db?: Queryable): Promise<TaskActivity>;
  taskKey(task: Pick<Task, 'projectId' | 'number'>): Promise<string>;
  finishAgentRun(runId: Id, result: { status: RunStatus; result: string | null; error: string | null }): Promise<void>;
  onWorkflowRunUpdated(run: WorkflowRun): Promise<void>;
  findBySource(orgId: Id, kind: Task['source']['kind'], externalId: string): Promise<Task | null>;
  listBySource(projectId: Id, kind: Task['source']['kind']): Promise<Task[]>;
  setHidden(taskIds: readonly Id[], hidden: boolean): Promise<void>;
  createTaskDeduped(input: CreateTaskInput & { dedupeKey: string }, actor: Actor, options?: CreateOptions): Promise<{ task: Task; reused: boolean }>;
  findTaskByDedupeKey(orgId: Id, key: string, opts?: { openOnly?: boolean }): Promise<Task | null>;
  isTombstoned(orgId: Id, kind: Task['source']['kind'], externalId: string): Promise<boolean>;
  idle(): Promise<void>;
}

export function createTasksService(ctx: ModuleContext): TasksServiceImpl {
  const deps = createTasksDeps(ctx);
  const boards = createTaskBoardStore(deps);
  const editor = createTaskBoardEditor(deps, boards);
  const layout = createTaskBoardLayout(deps, boards);
  const activity = createTaskActivity(deps);
  const comments = createTaskComments(deps);
  const validation = createTaskValidation(deps);
  const queries = createTaskQueries(deps);
  const updates = createTaskUpdates(deps, { placement: createTaskPlacement(deps, boards), validation, activity });
  const moves = createTaskMoves(deps, boards, updates);
  const workflowRuns = createTaskWorkflowRuns(deps, activity, updates);
  const creation = createTaskCreation(deps, { boards, validation, activity, startWorkflow: workflowRuns.runWorkflow });
  const conversations = createTaskConversations(deps);
  const agentRuns = createTaskAgentRuns(deps, { boards, activity, comments, updates, moves, conversations });
  const fromConversation = createTaskFromConversation(deps, creation);

  return {
    createTask: creation.createTask,
    updateTask: updates.updateTask,
    getTask: deps.getTask,
    readConversation: conversations.readConversation,
    listTasks: queries.listTasks,
    deleteTask: moves.deleteTask,
    moveTask: moves.moveTask,
    listColumns: boards.columnsOf,
    listBoards: boards.listBoards,
    getBoard: boards.getBoard,
    seedProject: boards.seedProject,
    createBoard: editor.createBoard,
    updateBoard: editor.updateBoard,
    reorderBoards: layout.reorderBoards,
    deleteBoard: layout.deleteBoard,
    setColumns: layout.setColumns,
    addComment: comments.addComment,
    getComment: comments.getComment,
    updateComment: comments.updateComment,
    deleteComment: comments.deleteComment,
    listComments: comments.listComments,
    listActivity: activity.listActivity,
    createFromConversation: fromConversation.createFromConversation,
    assignToAgent: agentRuns.assignToAgent,
    runWorkflow: workflowRuns.runWorkflow,
    finishAgentRun: agentRuns.finishAgentRun,
    onWorkflowRunUpdated: workflowRuns.onWorkflowRunUpdated,
    recordActivity: activity.recordActivity,
    taskKey: deps.taskKey,
    findBySource: queries.findBySource,
    listBySource: queries.listBySource,
    setHidden: queries.setHidden,
    createTaskDeduped: creation.createTaskDeduped,
    findTaskByDedupeKey: queries.findTaskByDedupeKey,
    isTombstoned: queries.isTombstoned,
    idle: deps.idle,
  };
}
