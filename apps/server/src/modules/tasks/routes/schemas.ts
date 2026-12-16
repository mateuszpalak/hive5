import { z } from 'zod';
import { httpUrlSchema } from '@hive/contracts';

export const uuid = z.string().uuid();
export const priority = z.enum(['none', 'low', 'medium', 'high', 'urgent']);
export const status = z.string().trim().min(1).max(40);
export const projectParams = z.object({ projectId: uuid });
export const boardParams = projectParams.extend({ boardId: uuid });
export const taskParams = z.object({ taskId: uuid });
export const commentParams = taskParams.extend({ commentId: uuid });

export const actorSchema = z.discriminatedUnion('kind', [z.object({ kind: z.literal('user'), id: uuid }), z.object({ kind: z.literal('agent'), id: uuid })]);

const linkSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('message'), channelId: uuid, messageId: uuid }),
  z.object({ kind: z.literal('workflow_run'), runId: uuid }),
  z.object({ kind: z.literal('knowledge'), docId: uuid }),
  z.object({ kind: z.literal('url'), url: httpUrlSchema, title: z.string().max(200).optional() }),
]);

export const labels = z.array(z.string().trim().min(1).max(40)).max(20);
const dueAt = z.string().datetime({ offset: true }).nullable();

export const createBody = z.object({
  projectId: uuid,
  boardId: uuid.optional(),
  repoId: uuid.nullable().optional(),
  title: z.string().trim().min(1).max(500),
  description: z.string().max(100_000).default(''),
  status: status.optional(),
  priority: priority.default('none'),
  assignee: actorSchema.nullable().default(null),
  labels: labels.default([]),
  links: z.array(linkSchema).max(50).default([]),
  dueAt: dueAt.default(null),
  startWorkflowId: uuid.optional(),
});

export const updateBody = z
  .object({
    title: z.string().trim().min(1).max(500),
    description: z.string().max(100_000),
    status,
    priority,
    assignee: actorSchema.nullable(),
    labels,
    links: z.array(linkSchema).max(50),
    dueAt,
    boardId: uuid,
    repoId: uuid.nullable(),
  })
  .partial();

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
export const boardCreateBody = z
  .object({ ...boardFields, copyColumnsFrom: uuid.nullable() })
  .partial({ slug: true, description: true, team: true, defaultRepoIds: true, linearTeam: true, copyColumnsFrom: true });
export const boardUpdateBody = z.object({ ...boardFields, isDefault: z.literal(true) }).partial();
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
