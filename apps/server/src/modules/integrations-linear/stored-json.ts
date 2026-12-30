import { jsonObjectSchema, type Id, type JsonObject, type TaskContext } from '@hive/contracts';
import { z } from 'zod';
import type { JsonColumnLog } from '../../sdk.ts';
import { decodeJsonColumn } from '../../sdk.ts';

const linearContextSchema = z.looseObject({
  identifier: z.string().optional(),
  stateId: z.string().nullish(),
  teamId: z.string().nullish(),
  projectId: z.string().nullish(),
  updatedAt: z.string().nullish(),
  removed: z.boolean().optional(),
});

export type StoredLinearContext = z.output<typeof linearContextSchema>;

export function storedLinearContext(context: TaskContext, log: JsonColumnLog, taskId: Id): StoredLinearContext | null {
  const raw = context['linear'];
  if (raw === undefined || raw === null) return null;
  return decodeJsonColumn(linearContextSchema.nullable(), raw, null, { log, column: 'tasks.context.linear', rowId: taskId });
}

export function storedLinearObject(context: TaskContext, log: JsonColumnLog, taskId: Id): JsonObject {
  const raw = context['linear'];
  if (raw === undefined || raw === null) return {};
  return decodeJsonColumn(jsonObjectSchema, raw, {}, { log, column: 'tasks.context.linear', rowId: taskId });
}
