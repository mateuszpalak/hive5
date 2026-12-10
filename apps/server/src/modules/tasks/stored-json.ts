import { jsonObjectSchema, RUN_STATUSES, type Id, type JsonObject, type TaskContext } from '@hive/contracts';
import { z } from 'zod';
import type { JsonColumnLog } from '../../sdk.ts';
import { decodeJsonColumn } from '../../sdk.ts';

const actorSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('user'), id: z.string() }),
  z.object({ kind: z.literal('agent'), id: z.string() }),
  z.object({ kind: z.literal('system') }),
]);

export const taskAgentRunSchema = z.looseObject({
  runId: z.string(),
  agentId: z.string(),
  agentName: z.string(),
  status: z.enum(RUN_STATUSES),
  startedAt: z.string(),
  finishedAt: z.string().nullish(),
  startedBy: actorSchema,
});

export type StoredTaskAgentRun = z.output<typeof taskAgentRunSchema>;

export function storedAgentRuns(context: TaskContext, log: JsonColumnLog, taskId: Id): unknown[] {
  const raw = context['agentRuns'];
  if (raw === undefined || raw === null) return [];
  return decodeJsonColumn(z.array(z.unknown()), raw, [], { log, column: 'tasks.context.agentRuns', rowId: taskId });
}

export function findAgentRun(runs: readonly unknown[], runId: Id, log: JsonColumnLog, taskId: Id): { index: number; run: StoredTaskAgentRun } | null {
  const index = runs.findIndex((r) => typeof r === 'object' && r !== null && 'runId' in r && r.runId === runId);
  if (index < 0) return null;
  const run = decodeJsonColumn(taskAgentRunSchema.nullable(), runs[index], null, { log, column: 'tasks.context.agentRuns', rowId: taskId });
  return run ? { index, run } : null;
}

const linearContextSchema = z.looseObject({
  identifier: z.string().optional(),
  stateId: z.string().nullish(),
  teamId: z.string().nullish(),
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
