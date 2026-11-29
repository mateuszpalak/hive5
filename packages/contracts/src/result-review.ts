import { z } from 'zod';
import type { Id, IsoDate } from './domain.ts';

/**
 * PLQ-429 — review of an agent's result in a task worktree.
 *
 * Every finished agent turn that changed the files of a task worktree adds an immutable
 * **version** (v1, v2, …) to the worktree's open **review**: a snapshot commit of the whole
 * worktree on a hidden ref (`refs/hive/results/<reviewId>/v<n>`), diffed against the review's
 * base (the worktree as it was before the first versioned turn — files that were already dirty
 * are not attributed to the agent).
 *
 * A person decides on the latest version: „Przyjmij tę wersję” (accept) or „Popraw” (feedback that
 * goes back to the same agent session as the next turn and produces the next version). Commit / PR
 * of the task branch („Utwórz commit…”) is available only when the latest version is accepted.
 * Every decision names the version it was taken on, so a decision on an older version is refused.
 * Acceptance is a human decision: agents (and personal API tokens) cannot accept.
 */

export const RESULT_VERSION_STATUSES = ['pending', 'accepted', 'superseded'] as const;
export type ResultVersionStatus = (typeof RESULT_VERSION_STATUSES)[number];

/**
 * - `pending` — the latest version waits for a person;
 * - `revising` — „Popraw” started the agent's next turn;
 * - `accepted` — the latest version is accepted (commit / PR available);
 * - `merged` — the accepted version was committed to the task branch (the review is closed).
 */
export const RESULT_REVIEW_STATUSES = ['pending', 'revising', 'accepted', 'merged'] as const;
export type ResultReviewStatus = (typeof RESULT_REVIEW_STATUSES)[number];

export const RESULT_REVIEW_STATUS_LABELS = {
  pending: 'Czeka na przegląd',
  revising: 'Agent poprawia',
  accepted: 'Przyjęta',
  merged: 'Zapisana na gałęzi',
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
  /** the „Popraw” feedback this version answers (null for v1) */
  feedback: string | null;
  feedbackBy: ResultPerson | null;
  files: ResultFileChange[];
  additions: number;
  deletions: number;
  status: ResultVersionStatus;
  decidedBy: ResultPerson | null;
  decidedAt: IsoDate | null;
  createdAt: IsoDate;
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
  /** the run started by „Popraw” that is producing the next version */
  revisionRunId: Id | null;
  merge: ResultMerge | null;
  versions: ResultVersion[];
  /** can the viewer accept / revise / commit (a person in the app who may read the runs) */
  canDecide: boolean;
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

/**
 * A range of diff lines on one side of one file. The diff view reports it to its parent (PLQ-431:
 * line comments → „Wyślij agentowi”); nothing in this PR consumes it yet.
 */
export interface DiffLineRange {
  path: string;
  side: 'old' | 'new';
  start: number;
  end: number;
}

const versionField = z.number().int().min(1).max(10_000);

export const acceptResultSchema = z.object({ version: versionField });
export const reviseResultSchema = z.object({
  version: versionField,
  feedback: z.string().trim().min(1, 'Napisz, co agent ma poprawić').max(20_000),
  /** generated by the client per „Popraw” dialog: a retry after an unconfirmed response starts no second run */
  requestId: z.string().uuid().optional(),
});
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
