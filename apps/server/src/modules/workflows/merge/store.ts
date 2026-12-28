import type { Id, IsoDate, MergeMethod, PullRequestState } from '@hive/contracts';
import type { Queryable } from '../../../sdk.ts';
import { CREATE_PULL_REQUEST_ACTION, type PullRequestRow } from '../results/recording.ts';
import type { RunRow } from '../types.ts';

export interface MergeRow {
  id: Id;
  orgId: Id;
  runId: Id;
  pullRequestId: Id;
  requestedBy: Id | null;
  requestedName: string;
  headSha: string;
  method: MergeMethod;
  state: 'asked' | 'merged' | 'refused';
  mergeCommit: string | null;
  githubAccount: string | null;
  finishedAt: IsoDate | null;
}

const madeByFlowOfThisRun = (db: Queryable) => db`
    FROM workflow_pull_requests p
    JOIN workflow_pull_request_runs own ON own.pull_request_id = p.id AND own.link <> 'trigger'
    JOIN workflow_runs this_run ON this_run.id = own.run_id
    WHERE EXISTS (
      SELECT 1 FROM workflow_pull_request_runs l
      JOIN workflow_runs r ON r.id = l.run_id AND coalesce(r.flow_id, r.id) = coalesce(this_run.flow_id, this_run.id)
      WHERE l.pull_request_id = p.id AND (l.link = 'branch' OR (l.link = 'created' AND EXISTS (
        SELECT 1 FROM workflow_steps s
        WHERE s.run_id = r.id AND s.node_kind = 'action' AND s.status = 'succeeded' AND s.input ->> 'action' = ${CREATE_PULL_REQUEST_ACTION}
          AND lower(s.output ->> 'repo') = p.repo AND s.output ->> 'number' = p.number::text
          AND NOT s.meta ? 'completedBy' AND NOT s.output ? 'manual'))))`;

export async function pullRequestsMadeByRun(db: Queryable, runId: Id): Promise<PullRequestRow[]> {
  return db<PullRequestRow[]>`
    SELECT p.id, p.org_id, p.repo, p.number, p.url, p.state, p.ended_at ${madeByFlowOfThisRun(db)} AND own.run_id = ${runId}
    ORDER BY p.recorded_at DESC LIMIT 5`;
}

export async function pullRequestStatesOfRuns(db: Queryable, runIds: Id[]): Promise<{ runId: Id; state: PullRequestState }[]> {
  if (!runIds.length) return [];
  return db<{ runId: Id; state: PullRequestState }[]>`SELECT DISTINCT own.run_id, p.state ${madeByFlowOfThisRun(db)} AND own.run_id IN ${db(runIds)}`;
}

export async function otherRunsOnPullRequest(db: Queryable, pullRequestId: Id, runId: Id): Promise<RunRow[]> {
  return db<RunRow[]>`
    SELECT r.* FROM workflow_runs r JOIN workflow_pull_request_runs l ON l.run_id = r.id
    WHERE l.pull_request_id = ${pullRequestId} AND r.id <> ${runId}
    ORDER BY r.started_at DESC`;
}

export async function hasNewerRunInFlow(db: Queryable, run: Pick<RunRow, 'id' | 'flowId'>): Promise<boolean> {
  const [row] = await db<{ newer: boolean }[]>`
    SELECT EXISTS (
      SELECT 1 FROM workflow_runs r JOIN workflow_runs this_run ON this_run.id = ${run.id}
      WHERE coalesce(r.flow_id, r.id) = ${run.flowId ?? run.id} AND r.id <> this_run.id AND r.started_at > this_run.started_at) AS newer`;
  return row?.newer ?? false;
}

export async function insertMerge(db: Queryable, input: { orgId: Id; runId: Id; pullRequestId: Id; requestedBy: Id; requestedName: string; headSha: string; method: MergeMethod }): Promise<MergeRow> {
  const [row] = await db<MergeRow[]>`
    INSERT INTO workflow_merges (org_id, run_id, pull_request_id, requested_by, requested_name, head_sha, method)
    VALUES (${input.orgId}, ${input.runId}, ${input.pullRequestId}, ${input.requestedBy}, ${input.requestedName}, ${input.headSha}, ${input.method})
    RETURNING *`;
  return row!;
}

export async function refuseMerge(db: Queryable, id: Id, refusal: string): Promise<void> {
  await db`UPDATE workflow_merges SET state = 'refused', refusal = ${refusal}, finished_at = now() WHERE id = ${id} AND state = 'asked'`;
}

export async function dropUnansweredMerges(db: Queryable, pullRequestId: Id): Promise<void> {
  await db`UPDATE workflow_merges SET state = 'refused', refusal = 'GitHub did not confirm this merge', finished_at = now() WHERE pull_request_id = ${pullRequestId} AND state = 'asked'`;
}

export async function confirmMerge(db: Queryable, id: Id, result: { mergeCommit: string | null; githubAccount: string | null; at: IsoDate }): Promise<MergeRow | null> {
  const [row] = await db<MergeRow[]>`
    UPDATE workflow_merges m SET state = 'merged', merge_commit = ${result.mergeCommit}, github_account = ${result.githubAccount}, finished_at = ${result.at}
    WHERE m.id = ${id} AND m.state <> 'merged'
      AND NOT EXISTS (SELECT 1 FROM workflow_merges done WHERE done.pull_request_id = m.pull_request_id AND done.state = 'merged')
    RETURNING *`;
  return row ?? null;
}

export async function confirmedMerge(db: Queryable, pullRequestId: Id): Promise<MergeRow | null> {
  const [row] = await db<MergeRow[]>`SELECT * FROM workflow_merges WHERE pull_request_id = ${pullRequestId} AND state = 'merged'`;
  return row ?? null;
}

export async function unansweredMerge(db: Queryable, pullRequestId: Id, headSha?: string): Promise<MergeRow | null> {
  const [row] = await db<MergeRow[]>`
    SELECT * FROM workflow_merges WHERE pull_request_id = ${pullRequestId} AND state = 'asked' ${headSha ? db`AND head_sha = ${headSha}` : db``}
    ORDER BY requested_at DESC LIMIT 1`;
  return row ?? null;
}
