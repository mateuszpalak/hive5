import { z } from 'zod';
import type { Id, IsoDate } from './primitives.ts';
import { conforms, idSchema, isoDateSchema, tolerantEnum } from './wire-schema.ts';

export const RESULT_VERSION_STATUSES = ['pending', 'accepted', 'superseded'] as const;
export type ResultVersionStatus = (typeof RESULT_VERSION_STATUSES)[number];

export const RESULT_REVIEW_STATUSES = ['pending', 'revising', 'accepted', 'merged'] as const;
export type ResultReviewStatus = (typeof RESULT_REVIEW_STATUSES)[number];

export const RESULT_REVIEW_STATUS_LABELS = {
  pending: 'Waiting for review',
  revising: 'The agent is revising',
  accepted: 'Accepted',
  merged: 'Saved on the branch',
} as const satisfies Record<ResultReviewStatus, string>;

export type ResultFileChangeKind = 'added' | 'modified' | 'deleted' | 'renamed';

export interface ResultFileChange {
  path: string;
  oldPath: string | null;
  change: ResultFileChangeKind;
  additions: number;
  deletions: number;
  binary: boolean;
}

export interface ResultPerson {
  id: Id;
  name: string | null;
}

export interface ResultVersion {
  id: Id;
  version: number;
  runId: Id;
  commitSha: string;
  feedback: string | null;
  feedbackBy: ResultPerson | null;
  files: ResultFileChange[];
  additions: number;
  deletions: number;
  status: ResultVersionStatus;
  decidedBy: ResultPerson | null;
  decidedAt: IsoDate | null;
  createdAt: IsoDate;
  author?: ResultModel | null;
  reviewers?: ResultVersionReviewer[];
}

export interface ResultModel {
  provider: string;
  model: string | null;
}

export interface ResultVersionReviewer extends ResultModel {
  runId: Id;
  workflowRunId: Id | null;
  status: string;
}

export interface ResultMerge {
  at: IsoDate;
  by: ResultPerson;
  commitSha: string;
  branch: string;
  pushed: boolean;
  pullRequestUrl: string | null;
  pushError: string | null;
}

export interface ResultReview {
  id: Id;
  orgId: Id;
  agentId: Id;
  agentName: string;
  taskId: Id | null;
  projectId: Id | null;
  branch: string | null;
  baseSha: string;
  status: ResultReviewStatus;
  latestVersion: number;
  acceptedVersion: number | null;
  acceptedBy: ResultPerson | null;
  acceptedAt: IsoDate | null;
  revisionRunId: Id | null;
  merge: ResultMerge | null;
  versions: ResultVersion[];
  canDecide: boolean;
  canAccept: boolean;
  createdAt: IsoDate;
  updatedAt: IsoDate;
}

export type DiffLineKind = 'context' | 'add' | 'del';

export interface DiffLine {
  kind: DiffLineKind;
  oldNo: number | null;
  newNo: number | null;
  text: string;
}

export interface DiffHunk {
  header: string;
  oldStart: number;
  newStart: number;
  lines: DiffLine[];
}

export interface ResultFileDiff extends ResultFileChange {
  hunks: DiffHunk[];
  tooLarge: boolean;
}

export interface ResultDiff {
  reviewId: Id;
  from: number | null;
  to: number;
  files: ResultFileDiff[];
  truncated: boolean;
}

export interface DiffLineRange {
  path: string;
  side: 'old' | 'new';
  start: number;
  end: number;
}

const versionField = z.number().int().min(1).max(10_000);

export const acceptResultSchema = z.object({ version: versionField });
export const reviseResultSchema = z
  .object({
    version: versionField,
    feedback: z.string().trim().max(20_000).default(''),
    commentIds: z.array(z.string().uuid()).max(50).default([]),
    requestId: z.string().uuid().optional(),
  })
  .refine((v) => v.feedback.length > 0 || v.commentIds.length > 0, { message: 'Write what the agent should change', path: ['feedback'] });
export const mergeResultSchema = z.object({ version: versionField });
export const resultDiffQuerySchema = z.object({
  version: z.coerce.number().int().min(1).max(10_000),
  against: z.coerce.number().int().min(1).max(10_000).optional(),
});

export function canMergeResult(review: Pick<ResultReview, 'status' | 'acceptedVersion' | 'latestVersion'>): boolean {
  return review.status === 'accepted' && review.acceptedVersion === review.latestVersion;
}

const shaSchema = z.string().max(64);
const pathSchema = z.string().max(4096);
const personSchema = conforms<ResultPerson>()(z.looseObject({ id: idSchema, name: z.string().max(500).nullable() }));
const fileChangeFields = {
  path: pathSchema,
  oldPath: pathSchema.nullable(),
  change: tolerantEnum(['added', 'modified', 'deleted', 'renamed'], 'modified'),
  additions: z.number().int().min(0),
  deletions: z.number().int().min(0),
  binary: z.boolean(),
};
const fileChangeSchema = conforms<ResultFileChange>()(z.looseObject(fileChangeFields));

const versionSchema = conforms<ResultVersion>()(
  z.looseObject({
    id: idSchema,
    version: z.number().int().min(1),
    runId: idSchema,
    commitSha: shaSchema,
    feedback: z.string().max(20_000).nullable(),
    feedbackBy: personSchema.nullable(),
    files: z.array(fileChangeSchema).max(1000),
    additions: z.number().int().min(0),
    deletions: z.number().int().min(0),
    status: tolerantEnum(RESULT_VERSION_STATUSES, 'superseded'),
    decidedBy: personSchema.nullable(),
    decidedAt: isoDateSchema.nullable(),
    createdAt: isoDateSchema,
    author: z
      .looseObject({ provider: z.string().max(40), model: z.string().max(80).nullable() })
      .nullable()
      .optional(),
    reviewers: z
      .array(z.looseObject({ runId: idSchema, provider: z.string().max(40), model: z.string().max(80).nullable(), workflowRunId: idSchema.nullable(), status: z.string().max(40) }))
      .max(50)
      .optional(),
  }),
);

export const resultReviewSchema = conforms<ResultReview>()(
  z.looseObject({
    id: idSchema,
    orgId: idSchema,
    agentId: idSchema,
    agentName: z.string().max(500),
    taskId: idSchema.nullable(),
    projectId: idSchema.nullable(),
    branch: z.string().max(500).nullable(),
    baseSha: shaSchema,
    status: tolerantEnum(RESULT_REVIEW_STATUSES, 'revising'),
    latestVersion: z.number().int().min(0),
    acceptedVersion: z.number().int().nullable(),
    acceptedBy: personSchema.nullable(),
    acceptedAt: isoDateSchema.nullable(),
    revisionRunId: idSchema.nullable(),
    merge: z
      .looseObject({
        at: isoDateSchema,
        by: personSchema,
        commitSha: shaSchema,
        branch: z.string().max(500),
        pushed: z.boolean(),
        pullRequestUrl: z.string().max(4000).nullable(),
        pushError: z.string().max(2000).nullable(),
      })
      .nullable(),
    versions: z.array(versionSchema).max(10_000),
    canDecide: z.boolean(),
    canAccept: z.boolean(),
    createdAt: isoDateSchema,
    updatedAt: isoDateSchema,
  }),
);

const diffLineSchema = conforms<DiffLine>()(
  z.looseObject({
    kind: tolerantEnum(['context', 'add', 'del'], 'context'),
    oldNo: z.number().int().nullable(),
    newNo: z.number().int().nullable(),
    text: z.string(),
  }),
);

export const resultDiffSchema = conforms<ResultDiff>()(
  z.looseObject({
    reviewId: idSchema,
    from: z.number().int().nullable(),
    to: z.number().int(),
    files: z
      .array(
        z.looseObject({
          ...fileChangeFields,
          hunks: z.array(z.looseObject({ header: z.string().max(4096), oldStart: z.number().int(), newStart: z.number().int(), lines: z.array(diffLineSchema) })),
          tooLarge: z.boolean(),
        }),
      )
      .max(1000),
    truncated: z.boolean(),
  }),
);

export const runReviewResponseSchema = z.looseObject({ review: resultReviewSchema.nullable() });
export const reviewResponseSchema = z.looseObject({ review: resultReviewSchema });
export const reviseResponseSchema = z.looseObject({ review: resultReviewSchema, runId: idSchema });
export const reviewDiffResponseSchema = z.looseObject({ diff: resultDiffSchema });
export const reviewsByRunsResponseSchema = z.looseObject({
  runs: z.array(z.looseObject({ runId: idSchema, reviewId: idSchema })).max(1000),
  reviews: z.array(resultReviewSchema).max(1000),
});
