import { jsonObjectSchema, parseFindings, type Actor, type Id, type JsonObject, type ReviewerChoice, type ReviewerResult, type WorkflowRunRevision } from '@hive/contracts';
import { z } from 'zod';
import type { JsonColumnLog } from '../../sdk.ts';
import { decodeJsonArray, decodeJsonColumn } from '../../sdk.ts';

export interface ReviewCarry {
  results: ReviewerResult[];
  skipped: { index: number; provider: string; model: string | null }[];
}

const revisionInfoSchema = z.object({
  key: z.string().optional(),
  previousKey: z.string().nullish(),
  decisionId: z.string().nullish(),
  requestedBy: z.string().optional(),
  comment: z.string().nullish(),
});

export function revisionOfRow(row: { id?: Id; revisionOf: Id | null; fromNode: string | null; revision: unknown }, log: JsonColumnLog): WorkflowRunRevision | null {
  if (!row.revisionOf || !row.fromNode) return null;
  const info = row.revision === null || row.revision === undefined ? {} : decodeJsonColumn(revisionInfoSchema, row.revision, {}, { log, column: 'workflow_runs.revision', rowId: row.id ?? null });
  return {
    runId: row.revisionOf,
    nodeId: row.fromNode,
    key: info.key ?? '',
    previousKey: info.previousKey ?? null,
    decisionId: info.decisionId ?? null,
    requestedBy: info.requestedBy ?? '',
    comment: info.comment ?? null,
  };
}

const isRecord = (v: unknown): v is Record<string, unknown> => typeof v === 'object' && v !== null && !Array.isArray(v);

const reviewerChoiceSchema = z.custom<ReviewerChoice>(
  (v) =>
    isRecord(v) && typeof v['provider'] === 'string' && (typeof v['model'] === 'string' || v['model'] === null) && Array.isArray(v['authors']) && Array.isArray(v['skipped']) && isRecord(v['spec']),
);

const carriedResultSchema = z.object({
  index: z.number().int().nonnegative(),
  provider: z.string(),
  model: z.string().nullable(),
  status: z.literal('succeeded'),
  agentRunId: z.string().optional(),
  verdict: z.enum(['approve', 'request_changes']).nullable().optional(),
  securityRisk: z.boolean().optional(),
  blockers: z.number().optional(),
  majors: z.number().optional(),
  findings: z.unknown().transform(parseFindings),
  reviewer: reviewerChoiceSchema.optional(),
  error: z.string().optional(),
}) satisfies z.ZodType<ReviewerResult>;

const carriedSkipSchema = z.object({ index: z.number().int().nonnegative(), provider: z.string(), model: z.string().nullable() });

const reviewCarrySchema = z.object({ results: z.unknown().optional(), skipped: z.unknown().optional() });

export function readCarry(meta: { reviewCarry?: unknown } | Record<string, unknown> | undefined, log: JsonColumnLog, stepId: Id | null = null): ReviewCarry {
  const raw = meta?.['reviewCarry'];
  if (raw === undefined || raw === null) return { results: [], skipped: [] };
  const ref = { log, column: 'workflow_steps.meta.reviewCarry', rowId: stepId };
  const carry = decodeJsonColumn(reviewCarrySchema, raw, {}, ref);
  return {
    results: decodeJsonArray(z.unknown(), carry.results, ref).flatMap((r) => {
      if (isRecord(r) && r['status'] !== 'succeeded') return [];
      const parsed = carriedResultSchema.safeParse(r);
      if (parsed.success) return [parsed.data];
      log.warn({ column: ref.column, rowId: stepId, issues: [{ path: 'results', code: parsed.error.issues[0]?.code ?? 'invalid' }] }, 'stored JSON items do not match their schema, dropped');
      return [];
    }),
    skipped: decodeJsonArray(carriedSkipSchema, carry.skipped, ref),
  };
}

const assigneeSchema = z.discriminatedUnion('kind', [z.object({ kind: z.literal('user'), id: z.string() }), z.object({ kind: z.literal('agent'), id: z.string() })]);

export function contextAssignee(context: JsonObject, log: JsonColumnLog, runId: Id): Actor | null {
  const task = context['task'];
  const raw = isRecord(task) ? task['assignee'] : undefined;
  if (raw === undefined || raw === null) return null;
  return decodeJsonColumn(assigneeSchema.nullable(), raw, null, { log, column: 'workflow_runs.context.task.assignee', rowId: runId });
}

export function storedJsonObject(raw: unknown, log: JsonColumnLog, column: string, rowId: Id): JsonObject | null {
  return decodeJsonColumn(jsonObjectSchema.nullable(), raw, null, { log, column, rowId });
}
