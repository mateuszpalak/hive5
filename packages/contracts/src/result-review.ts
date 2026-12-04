import { z } from 'zod';
import type { Id, IsoDate } from './domain.ts';
import { conforms, idSchema, isoDateSchema, tolerantEnum } from './wire-schema.ts';

/**
 * PLQ-429: review of an agent's result in a task worktree.
 *
 * Every finished agent turn that changed the files of a task worktree adds an immutable
 * **version** (v1, v2, …) to the worktree's open **review**: a snapshot commit of the whole
 * worktree on a hidden ref (`refs/hive/results/<reviewId>/v<n>`), diffed against the review's
 * base (the worktree as it was before the first versioned turn: files that were already dirty
 * are not attributed to the agent).
 *
 * A person decides on the latest version: "Accept this version" (accept) or "Revise" (feedback that
 * goes back to the same agent session as the next turn and produces the next version). Commit / PR
 * of the task branch ("Create commit…") is available only when the latest version is accepted.
 * Every decision names the version it was taken on, so a decision on an older version is refused.
 * Acceptance is a human decision: agents (and personal API tokens) cannot accept.
 */

export const RESULT_VERSION_STATUSES = ['pending', 'accepted', 'superseded'] as const;
export type ResultVersionStatus = (typeof RESULT_VERSION_STATUSES)[number];

/**
 * - `pending`: the latest version waits for a person;
 * - `revising`: "Revise" started the agent's next turn;
 * - `accepted`: the latest version is accepted (commit / PR available);
 * - `merged`: the accepted version was committed to the task branch (the review is closed).
 */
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
  /** the previous path of a renamed file */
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
  /** the agent run whose turn produced this version */
  runId: Id;
  /** snapshot commit of the worktree after the turn */
  commitSha: string;
  /** the "Revise" feedback this version answers (null for v1) */
  feedback: string | null;
  feedbackBy: ResultPerson | null;
  files: ResultFileChange[];
  additions: number;
  deletions: number;
  status: ResultVersionStatus;
  decidedBy: ResultPerson | null;
  decidedAt: IsoDate | null;
  createdAt: IsoDate;
  /** PLQ-542 (D52): the provider and model of the run that wrote this version (absent: older servers) */
  author?: ResultModel | null;
  /** PLQ-542 (D52): code review runs of this version the viewer may read (absent: older servers) */
  reviewers?: ResultVersionReviewer[];
}

/** A provider and model (`model: null`: the provider's recommended model). */
export interface ResultModel {
  provider: string;
  model: string | null;
}

/**
 * PLQ-542: a code review run of a version: a run with a reviewer choice (D52) in the same task,
 * started after this version and before the next one.
 */
export interface ResultVersionReviewer extends ResultModel {
  runId: Id;
  /** the workflow run whose review step started it (the merged findings live there) */
  workflowRunId: Id | null;
  /** the run's status: queued | running | blocked | waiting_for_runner | succeeded | failed | cancelled */
  status: string;
}

export interface ResultMerge {
  at: IsoDate;
  by: ResultPerson;
  /** the commit created on the task branch */
  commitSha: string;
  branch: string;
  pushed: boolean;
  /** GitHub page to open the pull request (pushed branches of GitHub repositories) */
  pullRequestUrl: string | null;
  /** why the push failed (the commit stays on the local branch) */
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
  /** the run started by "Revise" that is producing the next version */
  revisionRunId: Id | null;
  merge: ResultMerge | null;
  versions: ResultVersion[];
  /** can the viewer comment on lines and revise (a person in the app who may read the runs) */
  canDecide: boolean;
  /**
   * PLQ-618 (D28, D66): can the viewer accept the latest version and create the commit: a person in
   * the app who started a run of the review or took it over in a handoff. Others who may read it
   * (DM members, people it is shared with) comment and revise only.
   */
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
  /** the patch of this file was left out (size limit) */
  tooLarge: boolean;
}

/** `from: null` = the review's base; else the version compared against (vN vs vN-1). */
export interface ResultDiff {
  reviewId: Id;
  from: number | null;
  to: number;
  files: ResultFileDiff[];
  /** files left out after the total size limit */
  truncated: boolean;
}

/** A range of diff lines on one side of one file (PLQ-431 line comments are anchored to one). */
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
    /** PLQ-431: the sender's draft line comments that go with the feedback (the composer's tokens) */
    commentIds: z.array(z.string().uuid()).max(50).default([]),
    /** generated by the client per "Revise" dialog: a retry after an unconfirmed response starts no second run */
    requestId: z.string().uuid().optional(),
  })
  .refine((v) => v.feedback.length > 0 || v.commentIds.length > 0, { message: 'Write what the agent should change', path: ['feedback'] });
export const mergeResultSchema = z.object({ version: versionField });
export const resultDiffQuerySchema = z.object({
  version: z.coerce.number().int().min(1).max(10_000),
  /** compare against this version instead of the base */
  against: z.coerce.number().int().min(1).max(10_000).optional(),
});

/** Is the commit / PR action available? Only on the accepted latest version (PLQ-429). */
export function canMergeResult(review: Pick<ResultReview, 'status' | 'acceptedVersion' | 'latestVersion'>): boolean {
  return review.status === 'accepted' && review.acceptedVersion === review.latestVersion;
}

// ---- response schemas (PLQ-422: the web client parses with these) ------------------------------

const shaSchema = z.string().max(64);
const pathSchema = z.string().max(4096);
const personSchema = conforms<ResultPerson>()(z.looseObject({ id: idSchema, name: z.string().max(500).nullable() }));
const fileChangeFields = {
  path: pathSchema,
  oldPath: pathSchema.nullable(),
  /** unknown change kind → modified */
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
    /** unknown version state → superseded (no decision offered) */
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
    /** unknown review state → revising (no decision buttons) */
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
    /** unknown line kind → context */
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

/** GET /api/agents/runs/:runId/review */
export const runReviewResponseSchema = z.looseObject({ review: resultReviewSchema.nullable() });
/** GET /api/agents/reviews/:id, POST …/accept, …/merge */
export const reviewResponseSchema = z.looseObject({ review: resultReviewSchema });
/** POST /api/agents/reviews/:id/revise */
export const reviseResponseSchema = z.looseObject({ review: resultReviewSchema, runId: idSchema });
/** GET /api/agents/reviews/:id/diff */
export const reviewDiffResponseSchema = z.looseObject({ diff: resultDiffSchema });
/** GET /api/agents/reviews/by-runs */
export const reviewsByRunsResponseSchema = z.looseObject({
  runs: z.array(z.looseObject({ runId: idSchema, reviewId: idSchema })).max(1000),
  reviews: z.array(resultReviewSchema).max(1000),
});
