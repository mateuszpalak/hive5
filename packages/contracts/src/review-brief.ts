import { z } from 'zod';
import type { Id, IsoDate } from './primitives.ts';
import { RESULT_REVIEW_STATUSES, resultFileDiffSchema, type ResultFileDiff, type ResultReviewStatus } from './result-review.ts';
import { conforms, idSchema, isoDateSchema, tolerantEnum } from './wire-schema.ts';

export const KEY_CHANGE_REASONS = ['outside_requirements', 'money', 'sign_in', 'permissions', 'database', 'data_removal', 'weaker_tests', 'second_opinion', 'unreadable'] as const;
export type KeyChangeReason = (typeof KEY_CHANGE_REASONS)[number];

export const ROUTINE_GROUPS = ['code', 'tests', 'texts', 'styles', 'configuration'] as const;
export type RoutineGroup = (typeof ROUTINE_GROUPS)[number];

export const READING_STEPS = ['data', 'base', 'code', 'screens', 'styles', 'texts', 'configuration', 'tests'] as const;
export type ReadingStep = (typeof READING_STEPS)[number];

export interface KeyChangeNote {
  runId: Id;
  agentName: string;
  title: string;
  body: string;
  line: number | null;
}

export interface ReviewRuleProposal {
  reason: KeyChangeReason;
  times: number;
}

export interface KeyChange {
  id: string;
  reasons: KeyChangeReason[];
  file: ResultFileDiff;
  hiddenLines: number;
  isNew: boolean;
  checked: boolean;
  notes: KeyChangeNote[];
}

export interface ReviewBrief {
  reviewId: Id;
  version: number;
  since: number | null;
  keyChanges: KeyChange[];
  routine: { group: RoutineGroup; paths: string[] }[];
  changedSince: string[];
  readingOrder: { step: ReadingStep; paths: string[] }[];
  ruleProposal: ReviewRuleProposal | null;
  truncated: boolean;
}

export interface ReviewQueueItem {
  id: Id;
  title: string | null;
  agentId: Id;
  agentName: string;
  projectId: Id | null;
  status: ResultReviewStatus;
  version: number;
  files: number;
  additions: number;
  deletions: number;
  updatedAt: IsoDate;
}

export const REVIEW_QUEUE_DAYS = 14;
export const REVIEW_QUEUE_MAX = 60;

const keyChangeIdSchema = z.string().regex(/^[0-9a-f]{24}$/);
export const markKeyChangeSchema = z.object({ keyChangeId: keyChangeIdSchema, checked: z.boolean() });
export const reviewBriefQuerySchema = z.object({ version: z.coerce.number().int().min(1).max(10_000) });

export const reviewBriefSchema = conforms<ReviewBrief>()(
  z.looseObject({
    reviewId: idSchema,
    version: z.number().int(),
    since: z.number().int().nullable(),
    keyChanges: z.array(
      z.looseObject({
        id: keyChangeIdSchema,
        reasons: z.array(tolerantEnum(KEY_CHANGE_REASONS, 'unreadable')),
        file: resultFileDiffSchema,
        hiddenLines: z.number().int().min(0),
        isNew: z.boolean(),
        checked: z.boolean(),
        notes: z.array(z.looseObject({ runId: idSchema, agentName: z.string(), title: z.string(), body: z.string(), line: z.number().int().nullable() })),
      }),
    ),
    routine: z.array(z.looseObject({ group: tolerantEnum(ROUTINE_GROUPS, 'code'), paths: z.array(z.string().max(4096)) })),
    changedSince: z.array(z.string().max(4096)),
    readingOrder: z.array(z.looseObject({ step: tolerantEnum(READING_STEPS, 'code'), paths: z.array(z.string().max(4096)) })),
    ruleProposal: z.looseObject({ reason: tolerantEnum(KEY_CHANGE_REASONS, 'second_opinion'), times: z.number().int() }).nullable(),
    truncated: z.boolean(),
  }),
);

export const reviewBriefResponseSchema = z.looseObject({ brief: reviewBriefSchema });
export const markKeyChangeResponseSchema = z.looseObject({ keyChangeId: z.string(), checked: z.boolean() });

const queueItemSchema = conforms<ReviewQueueItem>()(
  z.looseObject({
    id: idSchema,
    title: z.string().nullable(),
    agentId: idSchema,
    agentName: z.string(),
    projectId: idSchema.nullable(),
    status: tolerantEnum(RESULT_REVIEW_STATUSES, 'revising'),
    version: z.number().int(),
    files: z.number().int(),
    additions: z.number().int(),
    deletions: z.number().int(),
    updatedAt: isoDateSchema,
  }),
);
export const reviewQueueResponseSchema = z.looseObject({ items: z.array(queueItemSchema).max(1000) });
