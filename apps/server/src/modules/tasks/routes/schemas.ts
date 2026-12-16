import { z } from 'zod';
import {
  createTaskBoardBodySchema,
  createTaskBodySchema,
  taskAssigneeSchema,
  taskLabelsSchema,
  taskPrioritySchema,
  taskStatusKeySchema,
  updateTaskBoardBodySchema,
  updateTaskBodySchema,
} from '@hive/contracts';

export const uuid = z.string().uuid();
export const priority = taskPrioritySchema;
export const status = taskStatusKeySchema;
export const projectParams = z.object({ projectId: uuid });
export const boardParams = projectParams.extend({ boardId: uuid });
export const taskParams = z.object({ taskId: uuid });
export const commentParams = taskParams.extend({ commentId: uuid });

export const actorSchema = taskAssigneeSchema;
export const labels = taskLabelsSchema;
export const createBody = createTaskBodySchema;
export const updateBody = updateTaskBodySchema;
export const boardCreateBody = createTaskBoardBodySchema;
export const boardUpdateBody = updateTaskBoardBodySchema;
export const boardQuery = z.object({ board: z.union([uuid, z.literal('all')]).optional() });
export const columnsQuery = z.object({ boardId: uuid.optional() });

export const listQuery = z.object({
  boardId: uuid.optional(),
  status: z.string().optional(),
  assignee: z.string().optional(),
  label: z.string().optional(),
  source: z.string().optional(),
  priority: z.string().optional(),
  q: z.string().max(200).optional(),
  limit: z.coerce.number().int().min(1).max(5000).optional(),
});

export const csv = (v: string | undefined) =>
  v
    ? v
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean)
    : undefined;

export function defined<T extends Record<string, unknown>>(obj: T): { [K in keyof T]: Exclude<T[K], undefined> } {
  return Object.fromEntries(Object.entries(obj).filter(([, v]) => v !== undefined)) as never;
}
