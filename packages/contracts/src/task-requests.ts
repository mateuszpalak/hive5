import { z } from 'zod';
import { httpUrlSchema } from './external-url.ts';

const uuid = z.string().uuid();

export const taskPrioritySchema = z.enum(['none', 'low', 'medium', 'high', 'urgent']);
export const taskStatusKeySchema = z.string().trim().min(1).max(40);
export const taskLabelsSchema = z.array(z.string().trim().min(1).max(40)).max(20);
export const taskAssigneeSchema = z.discriminatedUnion('kind', [z.object({ kind: z.literal('user'), id: uuid }), z.object({ kind: z.literal('agent'), id: uuid })]);
export type TaskAssignee = z.infer<typeof taskAssigneeSchema>;

const taskLinkSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('message'), channelId: uuid, messageId: uuid }),
  z.object({ kind: z.literal('workflow_run'), runId: uuid }),
  z.object({ kind: z.literal('knowledge'), docId: uuid }),
  z.object({ kind: z.literal('url'), url: httpUrlSchema, title: z.string().max(200).optional() }),
]);

const dueAt = z.string().datetime({ offset: true }).nullable();

export const createTaskBodySchema = z.object({
  projectId: uuid,
  boardId: uuid.optional(),
  repoId: uuid.nullable().optional(),
  title: z.string().trim().min(1).max(500),
  description: z.string().max(100_000).default(''),
  status: taskStatusKeySchema.optional(),
  priority: taskPrioritySchema.default('none'),
  assignee: taskAssigneeSchema.nullable().default(null),
  labels: taskLabelsSchema.default([]),
  links: z.array(taskLinkSchema).max(50).default([]),
  dueAt: dueAt.default(null),
  startWorkflowId: uuid.optional(),
});
export type CreateTaskBody = z.input<typeof createTaskBodySchema>;

export const updateTaskBodySchema = z
  .object({
    title: z.string().trim().min(1).max(500),
    description: z.string().max(100_000),
    status: taskStatusKeySchema,
    priority: taskPrioritySchema,
    assignee: taskAssigneeSchema.nullable(),
    labels: taskLabelsSchema,
    links: z.array(taskLinkSchema).max(50),
    dueAt,
    boardId: uuid,
    repoId: uuid.nullable(),
  })
  .partial();
export type UpdateTaskBody = z.input<typeof updateTaskBodySchema>;

const boardFields = {
  name: z.string().trim().min(1).max(80),
  slug: z
    .string()
    .trim()
    .regex(/^[a-z0-9][a-z0-9-]{0,62}$/),
  description: z.string().max(2000),
  team: z.string().trim().max(80).nullable(),
  defaultRepoIds: z.array(uuid).max(20),
  linearTeam: z.string().trim().max(64).nullable(),
};

export const createTaskBoardBodySchema = z
  .object({ ...boardFields, copyColumnsFrom: uuid.nullable() })
  .partial({ slug: true, description: true, team: true, defaultRepoIds: true, linearTeam: true, copyColumnsFrom: true });
export type CreateTaskBoardBody = z.input<typeof createTaskBoardBodySchema>;

export const updateTaskBoardBodySchema = z.object({ ...boardFields, isDefault: z.literal(true) }).partial();
export type UpdateTaskBoardBody = z.input<typeof updateTaskBoardBodySchema>;
