import { KEY_CHANGE_REASONS, type DecideReviewRule, type Id, type KeyChangeReason, type ReviewRuleProposal } from '@hive/contracts';
import type { ModuleContext, Queryable } from '../../sdk.ts';
import { HttpError, notFound, sm } from '../../sdk.ts';
import { lessonNotifier } from './learning.ts';
import { saveLesson, type LessonState } from './lessons.ts';
import * as repo from './repo.ts';
import type { ReviewBriefs } from './review-brief.ts';
import type { ReviewActor } from './reviews.ts';

const REPEATS_BEFORE_A_RULE = 2;
const REPEAT_WINDOW_DAYS = 90;
export const REVIEW_LESSON_TAG = 'review';

interface SendBack {
  reviewId: Id;
  version: number;
  agentId: Id;
  orgId: Id;
  userId: Id;
  reasons: readonly KeyChangeReason[];
}

export async function sendBackReasons(
  ctx: ModuleContext,
  briefs: Pick<ReviewBriefs, 'brief'>,
  input: { reviewId: Id; version: number; actor: ReviewActor; orgId: Id; paths: readonly string[] },
): Promise<KeyChangeReason[]> {
  if (!input.paths.length) return [];
  const commented = new Set(input.paths);
  try {
    const { keyChanges } = await briefs.brief(input.reviewId, input.actor, input.orgId, input.version);
    return [...new Set(keyChanges.filter((k) => commented.has(k.file.path)).flatMap((k) => k.reasons))];
  } catch (err) {
    ctx.log.warn({ err, reviewId: input.reviewId }, 'result review: reading the reasons of a send back failed');
    return [];
  }
}

export async function recordSendBack(ctx: ModuleContext, input: SendBack): Promise<void> {
  if (!input.reasons.length) return;
  await ctx.db`
    INSERT INTO agent_review_send_backs (review_id, version, reason, user_id, org_id, agent_id)
    SELECT ${input.reviewId}, ${input.version}, reason, ${input.userId}, ${input.orgId}, ${input.agentId} FROM unnest(${[...input.reasons]}::text[]) AS reason
    ON CONFLICT DO NOTHING`.catch((err: unknown) => ctx.log.warn({ err, reviewId: input.reviewId }, 'result review: recording a send back failed'));
}

export async function proposedRule(db: Queryable, input: { reviewId: Id; userId: Id }): Promise<ReviewRuleProposal | null> {
  const rows = await db<{ reason: string; times: number }[]>`
    SELECT s.reason, count(*)::int AS times
    FROM agent_review_send_backs s JOIN agent_result_reviews r ON r.id = ${input.reviewId} AND r.agent_id = s.agent_id AND r.org_id = s.org_id
    WHERE s.user_id = ${input.userId} AND s.rule_state = 'open' AND s.created_at > now() - make_interval(days => ${REPEAT_WINDOW_DAYS})
    GROUP BY s.reason HAVING count(*) >= ${REPEATS_BEFORE_A_RULE} AND bool_or(s.review_id = r.id)`;
  const times = new Map(rows.map((r) => [r.reason, r.times]));
  const reason = KEY_CHANGE_REASONS.find((r) => times.has(r));
  return reason ? { reason, times: times.get(reason)! } : null;
}

export async function decideRule(ctx: ModuleContext, input: { reviewId: Id; agentId: Id; userId: Id; decision: DecideReviewRule }): Promise<LessonState | null> {
  const { reviewId, agentId, userId, decision } = input;
  const proposal = await proposedRule(ctx.db, { reviewId, userId });
  if (proposal?.reason !== decision.reason) throw notFound(sm('reviewRuleGone'));
  let saved: LessonState | null = null;
  if (decision.decision === 'save') {
    const agent = await repo.getAgent(ctx.db, agentId);
    if (!agent) throw notFound(sm('agentNotFound'));
    const lesson = await saveLesson(ctx.services.optional('knowledge'), {
      agent,
      giverId: userId,
      content: decision.text,
      tags: [REVIEW_LESSON_TAG],
      notifyOwner: lessonNotifier(ctx, agent, userId),
    });
    if (!lesson) throw new HttpError(503, 'unavailable', sm('reviewRuleNotSaved'));
    saved = lesson.state;
  }
  await ctx.db`
    UPDATE agent_review_send_backs SET rule_state = ${decision.decision === 'save' ? 'saved' : 'dismissed'}
    WHERE agent_id = ${agentId} AND user_id = ${userId} AND reason = ${decision.reason} AND rule_state = 'open'`;
  return saved;
}
