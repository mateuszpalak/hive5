import type { AgentRunCommits, AgentWorkAtCommit, Id } from '@hive/contracts';
import type { Queryable } from '../../sdk.ts';

export async function recordEndCommit(db: Queryable, runId: Id, head: string): Promise<void> {
  await db`UPDATE agent_runs SET end_head = ${head} WHERE id = ${runId}`;
}

export async function runCommits(db: Queryable, runId: Id): Promise<AgentRunCommits> {
  const [row] = await db<AgentRunCommits[]>`SELECT start_head AS start, end_head AS "end" FROM agent_runs WHERE id = ${runId}`;
  return row ?? { start: null, end: null };
}

export async function workAtCommit(db: Queryable, orgId: Id, sha: string): Promise<AgentWorkAtCommit | null> {
  const [run] = await db<{ id: Id }[]>`
    SELECT id FROM agent_runs
    WHERE org_id = ${orgId} AND end_head = ${sha} AND start_head <> end_head
    ORDER BY finished_at LIMIT 1`;
  if (run) return { runId: run.id, committedBy: 'agent' };
  const [accepted] = await db<{ runId: Id }[]>`
    SELECT v.run_id FROM agent_result_reviews r JOIN agent_result_versions v ON v.review_id = r.id AND v.version = r.accepted_version
    WHERE r.org_id = ${orgId} AND r.merge_sha = ${sha} AND r.merge_pushed
    LIMIT 1`;
  return accepted ? { runId: accepted.runId, committedBy: 'hive5' } : null;
}
