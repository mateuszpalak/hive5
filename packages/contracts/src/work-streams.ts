import { z } from 'zod';
import type { Id } from './primitives.ts';
import { idSchema, isoDateSchema, tolerantEnum } from './wire-schema.ts';

export const WORK_STREAM_LIMITS = {
  tasks: 20,
  title: 200,
  goal: 8000,
  description: 4000,
  criteria: 10,
  criterion: 500,
  instruction: 4000,
  parallel: 5,
  starts: 100,
  budgetUsd: 10_000,
} as const;
export const WORK_STREAM_DEFAULTS = { budgetUsd: 20, maxParallel: 3 } as const;

export const WORK_STREAM_STATUSES = ['planning', 'plan_failed', 'proposed', 'running', 'done', 'cancelled'] as const;
export type WorkStreamStatus = (typeof WORK_STREAM_STATUSES)[number];

export const WORK_STREAM_TASK_STATES = ['waiting', 'started', 'in_review', 'done', 'failed'] as const;
export type WorkStreamTaskState = (typeof WORK_STREAM_TASK_STATES)[number];

export const WORK_STREAM_GROUPS = ['needs_you', 'working', 'in_review', 'done', 'not_started'] as const;
export type WorkStreamGroup = (typeof WORK_STREAM_GROUPS)[number];

export const WORK_STREAM_REASONS = [
  'run_failed',
  'run_cancelled',
  'no_pull_request',
  'pull_request_mismatch',
  'pull_request_closed',
  'could_not_start',
  'pull_request_unchecked',
  'review_by_hand',
  'run_waits',
  'approval_waits',
] as const;
export type WorkStreamReason = (typeof WORK_STREAM_REASONS)[number];

export const WORK_STREAM_HOLDS = ['plan', 'paused', 'dependencies', 'budget', 'slots', 'stopped'] as const;
export type WorkStreamHold = (typeof WORK_STREAM_HOLDS)[number];

export const WORK_STREAM_PLAN_ISSUES = [
  'run_failed',
  'invalid_plan',
  'duplicate_key',
  'unknown_dependency',
  'cycle',
  'unknown_agent',
  'unknown_repository',
  'repository_needed',
  'locked_task',
] as const;
export type WorkStreamPlanIssueCode = (typeof WORK_STREAM_PLAN_ISSUES)[number];

const NUL = String.fromCharCode(0);
const text = (max: number) =>
  z
    .string()
    .transform((v) => v.split(NUL).join('').trim())
    .pipe(z.string().min(1).max(max));

const taskKeySchema = z.string().regex(/^[a-z0-9][a-z0-9-]{0,31}$/);

const taskContentShape = {
  key: taskKeySchema,
  title: text(WORK_STREAM_LIMITS.title),
  description: text(WORK_STREAM_LIMITS.description),
  acceptanceCriteria: z.array(text(WORK_STREAM_LIMITS.criterion)).min(1).max(WORK_STREAM_LIMITS.criteria),
  dependsOn: z.array(taskKeySchema).max(WORK_STREAM_LIMITS.tasks).default([]),
};

export const workStreamPlanTaskSchema = z.object({ ...taskContentShape, agentId: z.uuid(), repoId: z.uuid().nullable() });
export type WorkStreamPlanTask = z.infer<typeof workStreamPlanTaskSchema>;

export const workStreamPlanTasksSchema = z.array(workStreamPlanTaskSchema).min(1).max(WORK_STREAM_LIMITS.tasks);

export const proposedWorkStreamPlanSchema = z.object({
  tasks: z
    .array(z.object({ ...taskContentShape, agent: z.string().min(1).max(200), repository: z.string().min(1).max(200).nullish() }))
    .min(1)
    .max(WORK_STREAM_LIMITS.tasks),
});
export type ProposedWorkStreamPlan = z.infer<typeof proposedWorkStreamPlanSchema>;

export const workStreamPlanIssueSchema = z.object({
  code: tolerantEnum(WORK_STREAM_PLAN_ISSUES, 'invalid_plan'),
  task: z.string().nullable(),
  detail: z.string().nullable(),
});
export type WorkStreamPlanIssue = z.infer<typeof workStreamPlanIssueSchema>;

type PlanLinks = Pick<WorkStreamPlanTask, 'key' | 'dependsOn'>;

export function keysInCycles(tasks: readonly PlanLinks[]): string[] {
  let left = [...tasks];
  for (;;) {
    const open = new Set(left.map((t) => t.key));
    const next = left.filter((t) => t.dependsOn.some((d) => open.has(d)));
    if (next.length === left.length) return left.map((t) => t.key);
    left = next;
  }
}

export function workStreamLinkIssues(tasks: readonly PlanLinks[]): WorkStreamPlanIssue[] {
  const issues: WorkStreamPlanIssue[] = [];
  const known = new Set<string>();
  for (const t of tasks) {
    if (known.has(t.key)) issues.push({ code: 'duplicate_key', task: t.key, detail: null });
    known.add(t.key);
  }
  for (const t of tasks) for (const d of t.dependsOn) if (!known.has(d)) issues.push({ code: 'unknown_dependency', task: t.key, detail: d });
  for (const key of keysInCycles(tasks)) issues.push({ code: 'cycle', task: key, detail: null });
  return issues;
}

export function dependentsOf(tasks: readonly PlanLinks[], key: string): string[] {
  const found = new Set<string>([key]);
  for (let before = 0; before !== found.size;) {
    before = found.size;
    for (const t of tasks) if (t.dependsOn.some((d) => found.has(d))) found.add(t.key);
  }
  found.delete(key);
  return [...found];
}

export const workStreamCreateBodySchema = z.object({
  projectId: z.uuid(),
  title: text(WORK_STREAM_LIMITS.title),
  goal: text(WORK_STREAM_LIMITS.goal),
  plannerAgentId: z.uuid(),
});

export const workStreamLimitsSchema = z.object({
  budgetUsd: z.number().positive().max(WORK_STREAM_LIMITS.budgetUsd),
  maxStarts: z.number().int().min(1).max(WORK_STREAM_LIMITS.starts),
  maxParallel: z.number().int().min(1).max(WORK_STREAM_LIMITS.parallel),
});
export type WorkStreamLimits = z.infer<typeof workStreamLimitsSchema>;

export const workStreamApproveBodySchema = workStreamLimitsSchema.extend({ version: z.number().int().min(1), hash: z.string().length(64) });
export const workStreamPlanBodySchema = z.object({ baseHash: z.string().length(64), tasks: workStreamPlanTasksSchema });
export const workStreamReplanBodySchema = z.object({ instruction: text(WORK_STREAM_LIMITS.instruction) });

const countsSchema = z.object({
  needs_you: z.number(),
  working: z.number(),
  in_review: z.number(),
  done: z.number(),
  not_started: z.number(),
});
export type WorkStreamCounts = z.infer<typeof countsSchema>;

const summaryShape = {
  id: idSchema,
  projectId: idSchema,
  title: z.string(),
  status: tolerantEnum(WORK_STREAM_STATUSES, 'planning'),
  paused: z.boolean(),
  budgetUsedUp: z.boolean(),
  payer: z.object({ id: idSchema, name: z.string() }),
  counts: countsSchema,
  createdAt: isoDateSchema,
};

export const workStreamSummarySchema = z.object(summaryShape);
export type WorkStreamSummary = z.infer<typeof workStreamSummarySchema>;
export const workStreamListSchema = z.object({ streams: z.array(workStreamSummarySchema) });

const pullRequestSchema = z.object({ repo: z.string(), number: z.number(), url: z.string(), state: tolerantEnum(['open', 'merged', 'closed', 'unchecked'], 'unchecked') });

export const workStreamTaskViewSchema = z.object({
  ...workStreamPlanTaskSchema.shape,
  key: z.string(),
  title: z.string(),
  description: z.string(),
  acceptanceCriteria: z.array(z.string()),
  dependsOn: z.array(z.string()),
  agentName: z.string(),
  repoName: z.string().nullable(),
  state: tolerantEnum(WORK_STREAM_TASK_STATES, 'waiting'),
  group: tolerantEnum(WORK_STREAM_GROUPS, 'not_started'),
  reason: tolerantEnum(WORK_STREAM_REASONS, 'run_failed').nullable(),
  detail: z.string().nullable(),
  hold: tolerantEnum(WORK_STREAM_HOLDS, 'dependencies').nullable(),
  waitsFor: z.array(z.string()),
  taskId: idSchema.nullable(),
  runId: idSchema.nullable(),
  branch: z.string().nullable(),
  attempt: z.number(),
  pullRequest: pullRequestSchema.nullable(),
  doneByHand: z.boolean(),
});
export type WorkStreamTaskView = z.infer<typeof workStreamTaskViewSchema>;

const accountSchema = z.object({ provider: z.string(), connected: z.boolean().nullable(), windowId: z.string().nullable(), usedPercent: z.number().nullable(), resetsAt: isoDateSchema.nullable() });

export const workStreamDetailSchema = z.object({
  ...summaryShape,
  restricted: z.literal(false),
  goal: z.string(),
  planner: z.object({ id: idSchema, name: z.string(), runId: idSchema.nullable(), waits: z.boolean() }),
  plan: z.object({ version: z.number(), hash: z.string(), approved: z.boolean(), author: tolerantEnum(['agent', 'user'], 'agent'), note: z.string().nullable(), createdAt: isoDateSchema }).nullable(),
  approvedVersion: z.number().nullable(),
  issues: z.array(workStreamPlanIssueSchema),
  limits: workStreamLimitsSchema.nullable(),
  spend: z.object({ costUsd: z.number(), partial: z.boolean(), starts: z.number() }),
  accounts: z.array(accountSchema),
  tasks: z.array(workStreamTaskViewSchema),
  canStop: z.boolean(),
  canManage: z.boolean(),
});
export type WorkStreamDetail = z.infer<typeof workStreamDetailSchema>;

export const workStreamRestrictedSchema = z.object({ ...summaryShape, restricted: z.literal(true), canStop: z.boolean() });
export type WorkStreamRestricted = z.infer<typeof workStreamRestrictedSchema>;

export const workStreamResponseSchema = z.object({ stream: z.discriminatedUnion('restricted', [workStreamDetailSchema, workStreamRestrictedSchema]) });
export type WorkStreamResponse = z.infer<typeof workStreamResponseSchema>;

export const workStreamOptionsSchema = z.object({
  agents: z.array(z.object({ id: idSchema, name: z.string(), role: z.string() })),
  repos: z.array(z.object({ id: idSchema, name: z.string() })),
});
export type WorkStreamOptions = z.infer<typeof workStreamOptionsSchema>;

export interface WorkStreamChanged {
  orgId: Id;
  streamId: Id;
  projectId: Id;
}
