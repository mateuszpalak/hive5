import { z } from 'zod';
import type { AgentGuardKind } from './agents-v3.ts';
import { RUN_STATUSES } from './api-responses.ts';
import type { ProviderLimits } from './providers.ts';
import type { TokenUsage } from './runs.ts';

export const MAX_RUN_EVENT_TEXT_CHARS = 1_000_000;
export const MAX_RUN_EVENT_LABEL_CHARS = 2_000;

export const AGENT_GUARD_KINDS = ['todo_continuation', 'reply_guard', 'compact_reinject'] as const;

const text = z.string().max(MAX_RUN_EVENT_TEXT_CHARS);
const label = z.string().max(MAX_RUN_EVENT_LABEL_CHARS);
const count = z.number().nonnegative().max(Number.MAX_SAFE_INTEGER);
const runStatusSchema = z.enum(RUN_STATUSES);

export const tokenUsageSchema = z.object({
  inputTokens: count,
  outputTokens: count,
  cacheReadTokens: count.optional(),
  cacheWriteTokens: count.optional(),
  costUsd: count.optional(),
});

export const providerLimitsSchema = z.object({
  provider: label,
  windows: z
    .array(
      z.object({
        id: label,
        label: label,
        usedPercent: z.number().min(0).max(1000).nullable(),
        resetsAt: label.nullable(),
        fetchedAt: label.optional(),
      }),
    )
    .max(100),
  fetchedAt: label,
  stale: z.boolean(),
});

export const agentRunEventSchema = z.discriminatedUnion('type', [
  z.object({ type: z.literal('status'), status: runStatusSchema }),
  z.object({ type: z.literal('text_delta'), text }),
  z.object({ type: z.literal('message'), text }),
  z.object({ type: z.literal('thinking'), text }),
  z.object({ type: z.literal('tool_use'), id: label, name: label, input: z.unknown() }),
  z.object({ type: z.literal('tool_result'), id: label, output: z.unknown(), isError: z.boolean() }),
  z.object({ type: z.literal('approval_request'), requestId: label, title: label, detail: text.optional() }),
  z.object({
    type: z.literal('approval_auto'),
    requestId: label,
    title: label,
    ruleId: label.optional(),
    rule: label,
    via: z.enum(['rule', 'autonomy']).optional(),
    level: z.enum(['auto', 'full']).optional(),
    source: label.optional(),
  }),
  z.object({ type: z.literal('usage'), usage: tokenUsageSchema }),
  z.object({ type: z.literal('rate_limit'), limits: providerLimitsSchema }),
  z.object({ type: z.literal('user_message'), text, mode: z.literal('steer'), authorId: label.optional(), authorName: label.optional() }),
  z.object({ type: z.literal('error'), message: text }),
  z.object({ type: z.literal('guard'), guard: z.enum(AGENT_GUARD_KINDS), message: text, count: count.optional() }),
  z.object({ type: z.literal('done'), result: text.nullable(), status: runStatusSchema }),
]);

type Same<A, B> = [A] extends [B] ? ([B] extends [A] ? true : false) : false;
const checks: [Same<(typeof AGENT_GUARD_KINDS)[number], AgentGuardKind>, Same<z.infer<typeof tokenUsageSchema>, TokenUsage>, Same<z.infer<typeof providerLimitsSchema>, ProviderLimits>] = [
  true,
  true,
  true,
];
void checks;
