import type { Id, IsoDate, PullRequestRunLink, PullRequestState, ReworkCause } from '@hive/contracts';
import { z } from 'zod';
import type { Queryable } from '../../../sdk.ts';
import type { RunRow, StepRow } from '../types.ts';

export const CREATE_PULL_REQUEST_ACTION = 'github.create_pr';

const createdPullRequestSchema = z.object({ repo: z.string().regex(/^[^/\s]+\/[^/\s]+$/), number: z.int32().positive(), url: z.string().nullish() });

export interface PullRequestRow {
  id: Id;
  orgId: Id;
  repo: string;
  number: number;
  url: string | null;
  state: PullRequestState;
  endedAt: IsoDate | null;
}

export async function recordRework(db: Queryable, input: { runId: Id; stepId: Id | null; cause: ReworkCause }): Promise<void> {
  await db`INSERT INTO workflow_rework_rounds (run_id, step_id, cause) VALUES (${input.runId}, ${input.stepId}, ${input.cause})`;
}

export async function recordCreatedPullRequest(db: Queryable, run: Pick<RunRow, 'id' | 'orgId'>, step: Pick<StepRow, 'nodeKind' | 'input'>, output: unknown): Promise<void> {
  if (step.nodeKind !== 'action' || step.input['action'] !== CREATE_PULL_REQUEST_ACTION) return;
  const parsed = createdPullRequestSchema.safeParse(output);
  if (!parsed.success) return;
  const pr = await upsertPullRequest(db, { orgId: run.orgId, repo: parsed.data.repo, number: parsed.data.number, url: parsed.data.url ?? null });
  await linkRuns(db, pr.id, [run.id], 'created');
  await linkRelatedRuns(db, pr.id);
}

export async function findPullRequest(db: Queryable, input: { orgId: Id; repo: string; number: number }): Promise<PullRequestRow | null> {
  const [row] = await db<PullRequestRow[]>`
    SELECT id, org_id, repo, number, url, state, ended_at FROM workflow_pull_requests
    WHERE org_id = ${input.orgId} AND repo = ${input.repo.toLowerCase()} AND number = ${input.number}`;
  return row ?? null;
}

export async function upsertPullRequest(db: Queryable, input: { orgId: Id; repo: string; number: number; url: string | null }): Promise<PullRequestRow> {
  const [row] = await db<PullRequestRow[]>`
    INSERT INTO workflow_pull_requests (org_id, repo, number, url) VALUES (${input.orgId}, ${input.repo.toLowerCase()}, ${input.number}, ${input.url})
    ON CONFLICT (org_id, repo, number) DO UPDATE SET url = coalesce(excluded.url, workflow_pull_requests.url)
    RETURNING id, org_id, repo, number, url, state, ended_at`;
  return row!;
}

function originChannelSql(db: Queryable) {
  return db`(
    SELECT c::uuid FROM unnest(ARRAY[
      r.context -> 'trigger' -> 'message' ->> 'channelId',
      r.context -> 'trigger' ->> 'channelId',
      r.context -> 'task' -> 'context' -> 'conversation' ->> 'channelId',
      r.context ->> 'channelId'
    ]) c WHERE c ~* '^[0-9a-f]{8}-([0-9a-f]{4}-){3}[0-9a-f]{12}$' LIMIT 1)`;
}

const startedBeforeEndSql = (db: Queryable) => db`r.started_at <= coalesce(p.ended_at, 'infinity')`;

export async function linkRuns(db: Queryable, pullRequestId: Id, runIds: Id[], link: PullRequestRunLink): Promise<void> {
  if (!runIds.length) return;
  await db`
    INSERT INTO workflow_pull_request_runs (pull_request_id, run_id, link, origin_channel_id)
    SELECT p.id, r.id, ${link}, ${originChannelSql(db)}
    FROM workflow_pull_requests p JOIN workflow_runs r ON r.org_id = p.org_id
    WHERE p.id = ${pullRequestId} AND r.id = ANY(${runIds}::uuid[]) AND ${startedBeforeEndSql(db)}
    ON CONFLICT DO NOTHING`;
}

export async function linkTriggeredRuns(db: Queryable, pullRequestId: Id): Promise<void> {
  await db`
    INSERT INTO workflow_pull_request_runs (pull_request_id, run_id, link, origin_channel_id)
    SELECT p.id, r.id, 'trigger', ${originChannelSql(db)}
    FROM workflow_pull_requests p JOIN workflow_runs r ON r.org_id = p.org_id
    WHERE p.id = ${pullRequestId} AND r.context ? 'ciTarget'
      AND lower(r.context -> 'ciTarget' ->> 'repo') = p.repo AND r.context -> 'ciTarget' ->> 'pullNumber' = p.number::text
      AND ${startedBeforeEndSql(db)}
    ON CONFLICT DO NOTHING`;
}

async function linkRevisions(db: Queryable, pullRequestId: Id): Promise<void> {
  await db`
    INSERT INTO workflow_pull_request_runs (pull_request_id, run_id, link, origin_channel_id)
    SELECT DISTINCT p.id, r.id, 'flow', ${originChannelSql(db)}
    FROM workflow_pull_requests p
    JOIN workflow_pull_request_runs l ON l.pull_request_id = p.id AND l.link <> 'trigger'
    JOIN workflow_runs known ON known.id = l.run_id
    JOIN workflow_runs r ON r.id = coalesce(known.flow_id, known.id) OR r.flow_id = coalesce(known.flow_id, known.id)
    WHERE p.id = ${pullRequestId} AND ${startedBeforeEndSql(db)}
    ON CONFLICT DO NOTHING`;
}

export async function linkRelatedRuns(db: Queryable, pullRequestId: Id): Promise<void> {
  await linkRevisions(db, pullRequestId);
  await linkTriggeredRuns(db, pullRequestId);
}

export async function settlePullRequest(db: Queryable, id: Id, end: { state: 'merged' | 'closed'; at: IsoDate }): Promise<void> {
  await db`
    UPDATE workflow_pull_requests SET state = ${end.state}, ended_at = ${end.at}, next_check_at = NULL, check_failed = false
    WHERE id = ${id} AND state <> 'merged'`;
}

export async function reopenPullRequest(db: Queryable, id: Id): Promise<void> {
  await db`
    UPDATE workflow_pull_requests SET state = 'open', ended_at = NULL, next_check_at = now(), check_failed = false
    WHERE id = ${id} AND state = 'closed'`;
}

export async function markChecked(db: Queryable, id: Id, failed: boolean): Promise<void> {
  await db`UPDATE workflow_pull_requests SET check_failed = ${failed} WHERE id = ${id} AND state = 'open'`;
}

export async function claimDueChecks(db: Queryable, limit: number): Promise<PullRequestRow[]> {
  return db<PullRequestRow[]>`
    UPDATE workflow_pull_requests SET
      next_check_at = now() + least(greatest((now() - recorded_at) / 20, interval '10 minutes'), interval '1 day')
    WHERE id IN (
      SELECT id FROM workflow_pull_requests WHERE state = 'open' AND next_check_at <= now()
      ORDER BY next_check_at LIMIT ${limit} FOR UPDATE SKIP LOCKED)
    RETURNING id, org_id, repo, number, url, state, ended_at`;
}
