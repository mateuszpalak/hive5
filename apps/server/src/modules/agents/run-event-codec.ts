import { AGENT_GUARD_KINDS, RUN_STATUSES, type AgentRunEvent, type Id, type IsoDate } from '@hive/contracts';
import { z } from 'zod';
import type { JsonColumnLog } from '../../sdk.ts';
import type { ActivityEvent } from './activity.ts';

const status = z.enum(RUN_STATUSES);
const optionalNumber = z
  .number()
  .nullish()
  .transform((v) => v ?? undefined);
const anyValue = z
  .unknown()
  .optional()
  .transform((v): unknown => v);

const storedUsage = z.object({
  inputTokens: z.number(),
  outputTokens: z.number(),
  cacheReadTokens: optionalNumber,
  cacheWriteTokens: optionalNumber,
  costUsd: optionalNumber,
});

const storedLimits = z.object({
  provider: z.string(),
  windows: z.array(z.object({ id: z.string(), label: z.string(), usedPercent: z.number().nullable(), resetsAt: z.string().nullable() })),
  fetchedAt: z.string(),
  stale: z.boolean(),
});

export const storedRunEventSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('status'), status }),
  z.object({ type: z.literal('text_delta'), text: z.string() }),
  z.object({ type: z.literal('message'), text: z.string() }),
  z.object({ type: z.literal('thinking'), text: z.string() }),
  z.object({ type: z.literal('tool_use'), id: z.string(), name: z.string(), input: anyValue }),
  z.object({ type: z.literal('tool_result'), id: z.string(), output: anyValue, isError: z.boolean().default(false) }),
  z.object({ type: z.literal('approval_request'), requestId: z.string(), title: z.string(), detail: z.string().optional() }),
  z.object({
    type: z.literal('approval_auto'),
    requestId: z.string(),
    title: z.string(),
    ruleId: z.string().optional(),
    rule: z.string(),
    via: z.enum(['rule', 'autonomy']).optional(),
    level: z.enum(['auto', 'full']).optional(),
    source: z.string().optional(),
  }),
  z.object({ type: z.literal('usage'), usage: storedUsage }),
  z.object({ type: z.literal('rate_limit'), limits: storedLimits }),
  z.object({ type: z.literal('user_message'), text: z.string(), mode: z.literal('steer'), authorId: z.string().optional(), authorName: z.string().optional() }),
  z.object({ type: z.literal('error'), message: z.string() }),
  z.object({ type: z.literal('guard'), guard: z.enum(AGENT_GUARD_KINDS), message: z.string(), count: z.number().optional() }),
  z.object({ type: z.literal('done'), result: z.string().nullable(), status }),
]) satisfies z.ZodType<AgentRunEvent>;

export interface StoredRunEvent {
  seq: number;
  data: unknown;
  createdAt?: IsoDate;
}

export interface DecodedRunEvent {
  seq: number;
  data: ActivityEvent;
  createdAt?: IsoDate;
}

export function decodeRunEvents(runId: Id, rows: readonly StoredRunEvent[], log: JsonColumnLog): DecodedRunEvent[] {
  const out: DecodedRunEvent[] = [];
  const skipped: { seq: number; code: string }[] = [];
  for (const row of rows) {
    const parsed = storedRunEventSchema.safeParse(row.data);
    if (parsed.success) out.push({ seq: row.seq, data: parsed.data, createdAt: row.createdAt });
    else skipped.push({ seq: row.seq, code: parsed.error.issues[0]?.code ?? 'invalid' });
  }
  if (skipped.length) log.warn({ column: 'agent_run_events.data', runId, skipped: skipped.length, first: skipped.slice(0, 5) }, 'stored run events do not match their schema, skipped');
  return out;
}
