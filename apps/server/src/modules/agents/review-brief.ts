import { REVIEW_QUEUE_DAYS, REVIEW_QUEUE_MAX, type DashboardDecision, type Id, type ReviewBrief, type ReviewQueueItem } from '@hive/contracts';
import type { ModuleContext } from '../../sdk.ts';
import { notFound, requirePersonInApp, sm } from '../../sdk.ts';
import { createRunAccess } from './access.ts';
import * as repo from './repo.ts';
import { readingOrder } from './reading-order.ts';
import { addOpinions } from './review-opinion.ts';
import { findKeyChanges, routineFiles } from './review-rules.ts';
import { proposedRule } from './review-rule-proposal.ts';
import { readOpinions } from './review-talk.ts';
import type { ResultReviews, ReviewActor } from './reviews.ts';
import { titleOf } from './work.ts';

const MAX_MARKS_PER_REVIEW = 1000;

interface QueueRow extends Omit<ReviewQueueItem, 'title'> {
  runIds: Id[];
  firstRunId: Id;
}

export interface ReviewBriefs {
  brief(reviewId: Id, viewer: ReviewActor, orgId: Id, version: number): Promise<ReviewBrief>;
  mark(reviewId: Id, actor: ReviewActor, orgId: Id, input: { keyChangeId: string; checked: boolean }): Promise<void>;
  queue(orgId: Id, userId: Id): Promise<ReviewQueueItem[]>;
  decisionsFor(orgId: Id, userId: Id): Promise<DashboardDecision[]>;
}

export function createReviewBriefs(ctx: ModuleContext, reviews: ResultReviews): ReviewBriefs {
  const { db } = ctx;
  const access = createRunAccess(ctx);

  async function lastSentBack(reviewId: Id, version: number): Promise<number | null> {
    const [row] = await db<{ version: number }[]>`
      SELECT max(version) AS version FROM agent_result_versions WHERE review_id = ${reviewId} AND version <= ${version} AND version > 1 AND feedback IS NOT NULL HAVING max(version) IS NOT NULL`;
    return row ? row.version - 1 : null;
  }

  async function markedBy(reviewId: Id, userId: Id): Promise<Set<string>> {
    const rows = await db<{ keyChangeId: string }[]>`SELECT key_change_id FROM agent_review_marks WHERE review_id = ${reviewId} AND user_id = ${userId}`;
    return new Set(rows.map((r) => r.keyChangeId));
  }

  async function brief(reviewId: Id, viewer: ReviewActor, orgId: Id, version: number): Promise<ReviewBrief> {
    const target = await reviews.access(reviewId, viewer.id, orgId);
    const commitOf = (v: number) => target?.versions.find((x) => x.version === v)?.commitSha ?? '';
    if (!target) throw notFound(sm('resultReviewNotFound'));
    const since = await lastSentBack(reviewId, version);
    const [whole, before, fresh, marks, opinions, ruleProposal] = await Promise.all([
      reviews.diff(reviewId, viewer, orgId, { version }),
      since === null ? null : reviews.diff(reviewId, viewer, orgId, { version: since }),
      since === null ? null : reviews.diff(reviewId, viewer, orgId, { version, against: since }),
      markedBy(reviewId, viewer.id),
      readOpinions(ctx, access, { reviewId, viewerId: viewer.id, orgId }),
      proposedRule(db, { reviewId, userId: viewer.id }),
    ]);
    const found = addOpinions(
      whole.files,
      findKeyChanges(whole.files, commitOf(version)),
      opinions.filter((o) => o.version === version),
    );
    const seen = new Set(before ? findKeyChanges(before.files, commitOf(since!)).map((k) => k.id) : []);
    return {
      reviewId,
      version,
      since,
      keyChanges: found.map((k) => ({ ...k, isNew: !seen.has(k.id), checked: marks.has(k.id) })),
      routine: routineFiles(whole.files, found),
      changedSince: fresh ? fresh.files.map((f) => f.path) : [],
      readingOrder: readingOrder(whole.files),
      ruleProposal,
      truncated: whole.truncated,
    };
  }

  async function mark(reviewId: Id, actor: ReviewActor, orgId: Id, input: { keyChangeId: string; checked: boolean }): Promise<void> {
    requirePersonInApp(actor, sm('versionAcceptedApprovedPersonHive5App'));
    if (!(await reviews.access(reviewId, actor.id, orgId))) throw notFound(sm('resultReviewNotFound'));
    if (!input.checked) {
      await db`DELETE FROM agent_review_marks WHERE review_id = ${reviewId} AND user_id = ${actor.id} AND key_change_id = ${input.keyChangeId}`;
      return;
    }
    await db`
      INSERT INTO agent_review_marks (review_id, user_id, org_id, key_change_id)
      SELECT ${reviewId}, ${actor.id}, ${orgId}, ${input.keyChangeId}
      WHERE (SELECT count(*) FROM agent_review_marks WHERE review_id = ${reviewId} AND user_id = ${actor.id}) < ${MAX_MARKS_PER_REVIEW}
      ON CONFLICT DO NOTHING`;
  }

  async function queue(orgId: Id, userId: Id): Promise<ReviewQueueItem[]> {
    const rows = await db<QueueRow[]>`
      SELECT r.id, r.agent_id, a.name AS agent_name, r.project_id, CASE WHEN r.status = 'merging' THEN 'accepted' ELSE r.status END AS status,
        latest.version, jsonb_array_length(latest.files) AS files, latest.additions, latest.deletions, r.updated_at, runs.ids AS run_ids, runs.first_id AS first_run_id
      FROM agent_result_reviews r
      JOIN agents a ON a.id = r.agent_id
      JOIN LATERAL (SELECT version, files, additions, deletions FROM agent_result_versions WHERE review_id = r.id ORDER BY version DESC LIMIT 1) latest ON true
      JOIN LATERAL (
        SELECT array_agg(v.run_id ORDER BY v.version) || array_remove(ARRAY[r.revision_run_id], NULL) AS ids, (array_agg(v.run_id ORDER BY v.version))[1] AS first_id
        FROM agent_result_versions v WHERE v.review_id = r.id
      ) runs ON true
      WHERE r.org_id = ${orgId}
        AND r.updated_at > now() - make_interval(days => ${REVIEW_QUEUE_DAYS})
        AND (r.status <> 'merged' OR r.merged_at > now() - interval '1 day')
        AND EXISTS (
          SELECT 1 FROM agent_result_versions v JOIN agent_runs run ON run.id = v.run_id
          WHERE v.review_id = r.id AND NOT (run.context ? 'review') AND (run.acting_user_id = ${userId} OR run.executor_user_id = ${userId}))
        AND NOT EXISTS (SELECT 1 FROM agent_result_versions v JOIN agent_runs run ON run.id = v.run_id WHERE v.review_id = r.id AND run.context ? 'workflowRunId')
      ORDER BY r.updated_at DESC LIMIT ${REVIEW_QUEUE_MAX}`;
    if (!rows.length) return [];
    const runs = await repo.getRuns(
      db,
      rows.flatMap((r) => r.runIds),
    );
    const readable = new Set((await access.filter(userId, runs, await ctx.auth.getOrgRole(userId, orgId))).map((r) => r.id));
    const byId = new Map(runs.map((r) => [r.id, r]));
    return rows
      .filter((row) => row.runIds.every((id) => readable.has(id)))
      .map(({ runIds: _runIds, firstRunId, ...item }) => ({ ...item, title: byId.has(firstRunId) ? titleOf(byId.get(firstRunId)!) : null }));
  }

  async function decisionsFor(orgId: Id, userId: Id): Promise<DashboardDecision[]> {
    const waiting = (await queue(orgId, userId)).filter((item) => item.status === 'pending');
    return waiting.map((item) => ({
      key: `result_review:${item.id}`,
      kind: 'result_review',
      title: item.title ?? item.agentName,
      link: `/review/${item.id}`,
      createdAt: item.updatedAt,
      projectId: item.projectId,
      ref: { reviewId: item.id },
      from: item.agentName,
    }));
  }

  return { brief, mark, queue, decisionsFor };
}
