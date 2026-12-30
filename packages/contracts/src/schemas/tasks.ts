import { z } from 'zod';
import type { AgentStatus } from '../agents.ts';
import type { Id, IsoDate, JsonObject } from '../primitives.ts';
import { TASK_ACTIVITY_KINDS, type TaskActivity, type TaskBoard, type TaskColumn, type TaskComment } from '../modules.ts';
import type { Task, TaskContext, TaskConversation, TaskLink } from '../tasks.ts';
import type { WorkflowRunStatus } from '../workflows.ts';
import { actorSchema } from '../api-responses.ts';
import { conforms, idSchema, isoDateSchema, knownKindArray, tolerantEnum, unvalidatedObject } from '../wire-schema.ts';

export interface TaskAssigneeOption {
  kind: 'user' | 'agent';
  id: Id;
  name: string;
  avatar: string | null;
  status?: AgentStatus;
}

export interface TaskAssigneesResponse {
  users: TaskAssigneeOption[];
  agents: TaskAssigneeOption[];
  agentsAvailable: boolean;
}

export interface TaskBoardResponse {
  project: { id: Id; name: string; slug: string };
  board?: TaskBoard | null;
  boards?: TaskBoard[];
  columns: TaskColumn[];
  boardColumns?: Record<Id, TaskColumn[]>;
  boardCounts?: Record<Id, number>;
  tasks: Task[];
}

export interface TaskLinkInfo {
  title: string;
  author?: string | null;
  runStatus?: WorkflowRunStatus;
  onHold?: boolean;
}

export interface TaskDetailResponse {
  task: Task;
  comments: TaskComment[];
  activity: TaskActivity[];
  columns: TaskColumn[];
  boards?: TaskBoard[];
  key: string;
  conversation?: TaskConversation | null;
  linkInfo?: Record<Id, TaskLinkInfo>;
}

export interface TaskWorkflowOption {
  id: Id;
  name: string;
  description: string;
  projectId: Id | null;
}

export interface TaskWorkflowOptionsResponse {
  available: boolean;
  listable?: boolean;
  workflows: TaskWorkflowOption[];
}

export interface TaskWorkflowFallbackItem {
  id: Id;
  name: string;
  description?: string;
  projectId?: Id | null;
}

export interface TaskLinearStatus {
  installed: boolean;
  configured: boolean;
  setupNeeded?: boolean;
  error: string | null;
  lastSyncAt: IsoDate | null;
  lastError: string | null;
  created: number;
  updated: number;
  skipped: number;
  pushStatus: boolean;
  syncIntervalMinutes: number;
  webhookConfigured: boolean;
  webhookUrl: string;
}

export interface TaskLinearSyncResult {
  created: number;
  updated: number;
  skipped: number;
  error: string | null;
}

const text = z.string();
const nullableId = idSchema.nullable();
const nullableDate = isoDateSchema.nullable();
const count = z.number().int().nonnegative();

const taskLinkSchema = conforms<TaskLink>()(
  z.discriminatedUnion('kind', [
    z.looseObject({ kind: z.literal('message'), channelId: idSchema, messageId: idSchema }),
    z.looseObject({ kind: z.literal('workflow_run'), runId: idSchema }),
    z.looseObject({ kind: z.literal('knowledge'), docId: idSchema }),
    z.looseObject({ kind: z.literal('url'), url: text, title: text.optional() }),
  ]),
);

export const taskSchema = conforms<Task>()(
  z.looseObject({
    id: idSchema,
    orgId: idSchema,
    projectId: idSchema,
    boardId: idSchema,
    repoId: nullableId,
    number: z.number().int(),
    title: text,
    description: text,
    status: text,
    priority: tolerantEnum(['none', 'low', 'medium', 'high', 'urgent'], 'none'),
    assignee: actorSchema.nullable(),
    labels: z.array(text),
    source: z.looseObject({ kind: tolerantEnum(['hive', 'linear', 'sentry', 'github'], 'hive'), externalId: text.optional(), url: text.optional() }),
    context: unvalidatedObject<TaskContext>(),
    links: knownKindArray(taskLinkSchema, 'kind', ['message', 'workflow_run', 'knowledge', 'url']),
    position: z.number(),
    createdBy: actorSchema,
    createdAt: isoDateSchema,
    updatedAt: isoDateSchema,
    dueAt: nullableDate,
    hidden: z.boolean().optional(),
  }),
);

export const taskBoardSchema = conforms<TaskBoard>()(
  z.looseObject({
    id: idSchema,
    orgId: idSchema,
    projectId: idSchema,
    name: text,
    slug: text,
    description: text,
    team: z.string().nullable(),
    position: z.number(),
    isDefault: z.boolean(),
    defaultRepoIds: z.array(idSchema),
    linearTeam: z.string().nullable().optional(),
    createdAt: isoDateSchema,
    updatedAt: isoDateSchema,
  }),
);

export const taskColumnSchema = conforms<TaskColumn>()(
  z.looseObject({ id: idSchema, projectId: idSchema, boardId: idSchema, key: text, name: text, color: z.string().nullable(), position: z.number(), isDone: z.boolean() }),
);

export const taskCommentSchema = conforms<TaskComment>()(
  z.looseObject({ id: idSchema, taskId: idSchema, author: actorSchema, body: text, metadata: unvalidatedObject<JsonObject>(), editedAt: nullableDate, createdAt: isoDateSchema }),
);

const taskActivitySchema = conforms<TaskActivity>()(
  z.looseObject({ id: idSchema, taskId: idSchema, actor: actorSchema, kind: tolerantEnum(TASK_ACTIVITY_KINDS, 'updated'), data: unvalidatedObject<JsonObject>(), createdAt: isoDateSchema }),
);

export const taskResponseSchema = conforms<{ task: Task }>()(z.looseObject({ task: taskSchema }));

export const tasksListResponseSchema = conforms<{ tasks: Task[] }>()(z.looseObject({ tasks: z.array(taskSchema) }));

export const taskCommentResponseSchema = conforms<{ comment: TaskComment }>()(z.looseObject({ comment: taskCommentSchema }));

export const taskBoardResponseSchema = conforms<TaskBoardResponse>()(
  z.looseObject({
    project: z.looseObject({ id: idSchema, name: text, slug: text }),
    board: taskBoardSchema.nullable().optional(),
    boards: z.array(taskBoardSchema).optional(),
    columns: z.array(taskColumnSchema),
    boardColumns: z.record(z.string(), z.array(taskColumnSchema)).optional(),
    boardCounts: z.record(z.string(), count).optional(),
    tasks: z.array(taskSchema),
  }),
);

export const taskDetailResponseSchema = conforms<TaskDetailResponse>()(
  z.looseObject({
    task: taskSchema,
    comments: z.array(taskCommentSchema),
    activity: z.array(taskActivitySchema),
    columns: z.array(taskColumnSchema),
    boards: z.array(taskBoardSchema).optional(),
    key: text,
    conversation: z
      .discriminatedUnion('readable', [z.looseObject({ readable: z.literal(true), transcript: text }), z.looseObject({ readable: z.literal(false) })])
      .nullable()
      .optional(),
    linkInfo: z
      .record(
        z.string(),
        z.looseObject({
          title: text,
          author: z.string().nullable().optional(),
          runStatus: tolerantEnum(['pending', 'running', 'blocked', 'succeeded', 'failed', 'cancelled'], 'pending').optional(),
          onHold: z.boolean().optional(),
        }),
      )
      .optional(),
  }),
);

const assigneeSchema = conforms<TaskAssigneeOption>()(
  z.looseObject({
    kind: tolerantEnum(['user', 'agent'], 'user'),
    id: idSchema,
    name: text,
    avatar: z.string().nullable(),
    status: tolerantEnum(['working', 'blocked', 'done', 'idle'], 'idle').optional(),
  }),
);

export const taskAssigneesResponseSchema = conforms<TaskAssigneesResponse>()(z.looseObject({ users: z.array(assigneeSchema), agents: z.array(assigneeSchema), agentsAvailable: z.boolean() }));

export const taskWorkflowOptionsResponseSchema = conforms<TaskWorkflowOptionsResponse>()(
  z.looseObject({
    available: z.boolean(),
    listable: z.boolean().optional(),
    workflows: z.array(z.looseObject({ id: idSchema, name: text, description: text, projectId: nullableId })),
  }),
);

export const taskWorkflowFallbackResponseSchema = conforms<{ workflows: TaskWorkflowFallbackItem[] }>()(
  z.looseObject({
    workflows: z.array(
      z.looseObject({
        id: idSchema,
        name: text,
        description: z
          .string()
          .nullable()
          .optional()
          .transform((v) => v ?? undefined),
        projectId: nullableId.optional(),
      }),
    ),
  }),
);

const linearStatusSchema = conforms<TaskLinearStatus>()(
  z.looseObject({
    installed: z.boolean(),
    configured: z.boolean(),
    setupNeeded: z.boolean().optional(),
    error: z.string().nullable(),
    lastSyncAt: nullableDate,
    lastError: z.string().nullable(),
    created: count,
    updated: count,
    skipped: count,
    pushStatus: z.boolean(),
    syncIntervalMinutes: z.number(),
    webhookConfigured: z.boolean(),
    webhookUrl: text,
  }),
);

export const taskLinearStatusResponseSchema = conforms<{ status: TaskLinearStatus }>()(z.looseObject({ status: linearStatusSchema }));

export const taskLinearSyncResponseSchema = conforms<{ result: TaskLinearSyncResult; status: TaskLinearStatus }>()(
  z.looseObject({ result: z.looseObject({ created: count, updated: count, skipped: count, error: z.string().nullable() }), status: linearStatusSchema }),
);

export type TaskLinearProjectsProblem = 'not_connected' | 'outdated' | 'failed';

export interface TaskLinearProject {
  id: string;
  name: string;
  closed: boolean;
}

export interface TaskLinearProjects {
  projects: TaskLinearProject[];
  problem: TaskLinearProjectsProblem | null;
  message: string | null;
}

export const taskLinearProjectsResponseSchema = conforms<TaskLinearProjects>()(
  z.looseObject({
    projects: z.array(z.looseObject({ id: z.string(), name: text, closed: z.boolean() })),
    problem: tolerantEnum(['not_connected', 'outdated', 'failed'], 'failed').nullable(),
    message: z.string().nullable(),
  }),
);

export const taskAssignAgentResponseSchema = conforms<{ task: Task; runId: Id | null }>()(z.looseObject({ task: taskSchema, runId: nullableId }));

export const taskRunWorkflowResponseSchema = conforms<{ task: Task; runId: Id }>()(z.looseObject({ task: taskSchema, runId: idSchema }));
