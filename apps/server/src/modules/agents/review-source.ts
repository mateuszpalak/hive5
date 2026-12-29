import type { AgentRunContext, Id, ResultReview } from '@hive/contracts';
import type { ModuleContext } from '../../sdk.ts';
import { conflict, notFound, requirePersonInApp, sm } from '../../sdk.ts';
import type { RunAccess } from './access.ts';
import * as repo from './repo.ts';
import { followUpContext, type ResultReviews, type ReviewActor, type ReviseRequest } from './reviews.ts';
import type { AgentRunDetails } from './types.ts';

export type ReadableRuns = Pick<RunAccess, 'filter'>;

export interface ReviewRunDeps {
  start(request: ReviseRequest): Promise<{ runId: Id }>;
}

export async function withReadableRuns<T extends { runId: Id }>(
  ctx: ModuleContext,
  access: ReadableRuns,
  rows: readonly T[],
  viewer: { id: Id; orgId: Id },
): Promise<(T & { run: AgentRunDetails })[]> {
  if (!rows.length) return [];
  const runs = await repo.getRuns(
    ctx.db,
    rows.map((r) => r.runId),
  );
  const readable = new Map((await access.filter(viewer.id, runs, await ctx.auth.getOrgRole(viewer.id, viewer.orgId))).map((r) => [r.id, r]));
  return rows.flatMap((row) => {
    const run = readable.get(row.runId);
    return run ? [{ ...row, run }] : [];
  });
}

export async function openReview(
  ctx: ModuleContext,
  reviews: ResultReviews,
  at: { reviewId: Id; actor: ReviewActor; orgId: Id; version: number },
): Promise<{ review: ResultReview; source: AgentRunDetails }> {
  const { reviewId, actor, orgId, version } = at;
  requirePersonInApp(actor, sm('versionAcceptedApprovedPersonHive5App'));
  const review = await reviews.get(reviewId, actor, orgId);
  const runId = review?.versions.find((v) => v.version === version)?.runId;
  const source = runId ? await repo.getRun(ctx.db, runId) : null;
  if (!review || !source) throw notFound(sm('resultReviewNotFound'));
  if (review.status === 'revising') throw conflict(sm('agentRevisingWait'));
  if (review.status === 'merged') throw conflict(sm('versionAlreadyOnBranch'));
  if (version !== review.latestVersion) throw conflict(sm('reviewVersionOutdated', { version, latest: review.latestVersion }));
  return { review, source };
}

export function readOnlyContext(source: AgentRunDetails, title: string): AgentRunContext {
  const { workflowRunId: _workflow, acceptanceCriteria: _criteria, ...context } = followUpContext(source);
  return { ...context, readOnly: true, runTitle: title };
}

export async function requestOf(ctx: ModuleContext, review: ResultReview, source: AgentRunDetails): Promise<{ request: string; feedback: string[] }> {
  const first = await repo.getRun(ctx.db, review.versions[0]!.runId);
  const task = review.taskId
    ? await ctx.services
        .optional('agentTasks')
        ?.getTask(review.taskId)
        .catch(() => null)
    : null;
  const parts = [task ? `Task: ${task.title}\n${task.description}` : '', (first ?? source).prompt, (first ?? source).context.acceptanceCriteria];
  return { request: parts.filter((p): p is string => typeof p === 'string' && p.trim() !== '').join('\n\n'), feedback: review.versions.flatMap((v) => v.feedback ?? []) };
}
