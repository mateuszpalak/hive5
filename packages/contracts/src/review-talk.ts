import { z } from 'zod';
import type { Id, IsoDate } from './primitives.ts';
import { KEY_CHANGE_REASONS } from './review-brief.ts';
import { reviewFlowAskedSchema, reviewFlowSchema, type ReviewFlowState } from './review-flow.ts';
import type { DiffLineRange, ResultPerson } from './result-review.ts';
import type { RunStatus } from './runs.ts';
import { RUN_STATUSES } from './runs.ts';
import { conforms, idSchema, isoDateSchema, tolerantEnum } from './wire-schema.ts';

export const REVIEW_QUESTION_MAX = 4000;
export const REVIEW_RULE_MAX = 1000;

export interface ReviewQuestion extends DiffLineRange {
  id: Id;
  version: number;
  quote: string;
  body: string;
  author: ResultPerson;
  runId: Id;
  status: RunStatus;
  answer: string | null;
  createdAt: IsoDate;
}

export interface ReviewOpinion {
  id: Id;
  version: number;
  agentId: Id;
  agentName: string;
  runId: Id;
  status: RunStatus;
  summary: string | null;
  added: number;
  elsewhere: { title: string; body: string; path: string | null }[];
  createdAt: IsoDate;
}

export interface ReviewTalk extends ReviewFlowState {
  questions: ReviewQuestion[];
  opinions: ReviewOpinion[];
}

const versionField = z.number().int().min(1).max(10_000);
const pathField = z.string().min(1).max(4096);

export const askReviewQuestionSchema = z
  .object({
    version: versionField,
    path: pathField,
    side: z.enum(['old', 'new']),
    start: z.number().int().min(1),
    end: z.number().int().min(1),
    body: z.string().trim().min(1).max(REVIEW_QUESTION_MAX),
    requestId: z.string().uuid(),
  })
  .refine((v) => v.end >= v.start, { message: 'The last line comes before the first', path: ['end'] });
export type AskReviewQuestion = z.infer<typeof askReviewQuestionSchema>;

export const askReviewOpinionSchema = z.object({ version: versionField, agentId: z.string().uuid(), requestId: z.string().uuid() });
export type AskReviewOpinion = z.infer<typeof askReviewOpinionSchema>;

export const decideReviewRuleSchema = z.discriminatedUnion('decision', [
  z.object({ decision: z.literal('save'), reason: z.enum(KEY_CHANGE_REASONS), text: z.string().trim().min(1).max(REVIEW_RULE_MAX) }),
  z.object({ decision: z.literal('dismiss'), reason: z.enum(KEY_CHANGE_REASONS) }),
]);
export type DecideReviewRule = z.infer<typeof decideReviewRuleSchema>;

const statusSchema = tolerantEnum(RUN_STATUSES, 'failed');

const questionSchema = conforms<ReviewQuestion>()(
  z.looseObject({
    id: idSchema,
    version: z.number().int(),
    path: z.string(),
    side: tolerantEnum(['old', 'new'], 'new'),
    start: z.number().int(),
    end: z.number().int(),
    quote: z.string(),
    body: z.string(),
    author: z.looseObject({ id: idSchema, name: z.string().nullable() }),
    runId: idSchema,
    status: statusSchema,
    answer: z.string().nullable(),
    createdAt: isoDateSchema,
  }),
);

const opinionSchema = conforms<ReviewOpinion>()(
  z.looseObject({
    id: idSchema,
    version: z.number().int(),
    agentId: idSchema,
    agentName: z.string(),
    runId: idSchema,
    status: statusSchema,
    summary: z.string().nullable(),
    added: z.number().int(),
    elsewhere: z.array(z.looseObject({ title: z.string(), body: z.string(), path: z.string().nullable() })),
    createdAt: isoDateSchema,
  }),
);

export const reviewTalkResponseSchema = z.looseObject({
  questions: z.array(questionSchema),
  opinions: z.array(opinionSchema),
  flow: reviewFlowSchema.nullable().default(null),
  flowAsked: reviewFlowAskedSchema.nullable().default(null),
});
export const reviewAskedResponseSchema = z.looseObject({ runId: idSchema });
export const reviewRuleResponseSchema = z.looseObject({ saved: tolerantEnum(['shared', 'suggested'], 'suggested').nullable() });
