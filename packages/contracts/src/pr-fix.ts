import { z } from 'zod';
import { idSchema, isoDateSchema, tolerantEnum } from './wire-schema.ts';

export const DEFAULT_PR_FIX_ATTEMPTS = 3;
export const MAX_PR_FIX_ATTEMPTS = 5;

export const PR_FIX_STATES = ['waiting', 'fixing', 'checking', 'green', 'needs_person', 'stopped', 'closed'] as const;
export type PrFixState = (typeof PR_FIX_STATES)[number];

export const PR_FIX_FEEDBACK_KINDS = ['checks', 'review', 'conflict'] as const;
export type PrFixFeedbackKind = (typeof PR_FIX_FEEDBACK_KINDS)[number];

export const PR_FIX_FEEDBACK_STATES = ['open', 'working', 'fixed', 'dismissed', 'needs_person'] as const;
export type PrFixFeedbackState = (typeof PR_FIX_FEEDBACK_STATES)[number];

export const PR_FIX_ATTEMPT_STATES = ['running', 'pushed', 'not_pushed', 'failed'] as const;
export type PrFixAttemptState = (typeof PR_FIX_ATTEMPT_STATES)[number];

export const prFixFeedbackSchema = z.object({
  id: idSchema,
  kind: tolerantEnum(PR_FIX_FEEDBACK_KINDS, 'checks'),
  state: tolerantEnum(PR_FIX_FEEDBACK_STATES, 'open'),
  label: z.string(),
  url: z.string().nullable(),
  reason: z.string().nullable(),
});
export type PrFixFeedback = z.infer<typeof prFixFeedbackSchema>;

export const prFixAttemptSchema = z.object({
  number: z.number().int(),
  runId: idSchema.nullable(),
  state: tolerantEnum(PR_FIX_ATTEMPT_STATES, 'running'),
  startedAt: isoDateSchema,
  finishedAt: isoDateSchema.nullable(),
  diffUrl: z.string().nullable(),
});
export type PrFixAttempt = z.infer<typeof prFixAttemptSchema>;

export const prFixSchema = z.object({
  id: idSchema,
  projectId: idSchema,
  taskId: idSchema.nullable(),
  repo: z.string(),
  number: z.number().int(),
  url: z.string(),
  state: tolerantEnum(PR_FIX_STATES, 'stopped'),
  reason: z.string().nullable(),
  attemptsUsed: z.number().int(),
  maxAttempts: z.number().int(),
  attempts: z.array(prFixAttemptSchema),
  feedback: z.array(prFixFeedbackSchema),
  payer: z.object({ name: z.string(), isViewer: z.boolean() }),
  canClose: z.boolean(),
  updatedAt: isoDateSchema,
});
export type PrFix = z.infer<typeof prFixSchema>;

export const prFixesResponseSchema = z.object({ fixes: z.array(prFixSchema) });

export const prFixQuerySchema = z.union([z.object({ taskId: z.uuid() }), z.object({ runId: z.uuid() }), z.object({ workflowRunId: z.uuid() })]);
export type PrFixQuery = z.infer<typeof prFixQuerySchema>;

export const prFixCloseBodySchema = z.object({ reason: z.string().trim().max(500).optional() });

export const prFixSwitchSchema = z.object({
  projectId: idSchema,
  people: z.array(z.object({ userId: idSchema, name: z.string(), maxAttempts: z.number().int(), enabledAt: isoDateSchema })),
});
export type PrFixSwitch = z.infer<typeof prFixSwitchSchema>;

export const prFixSwitchBodySchema = z.object({
  projectId: z.uuid(),
  on: z.boolean(),
  maxAttempts: z.number().int().min(1).max(MAX_PR_FIX_ATTEMPTS).optional(),
});
