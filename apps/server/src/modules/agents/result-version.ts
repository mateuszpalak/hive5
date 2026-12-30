import type { Id, ResultVersionRef } from '@hive/contracts';
import type { Queryable } from '../../sdk.ts';

export async function latestResultVersion(db: Queryable, input: { orgId: Id; workflowRunIds: Id[] }): Promise<ResultVersionRef | null> {
  if (!input.workflowRunIds.length) return null;
  const [row] = await db<ResultVersionRef[]>`
    SELECT v.id, v.version, v.run_id, v.commit_sha, v.tree_sha, v.created_at
    FROM agent_result_versions v JOIN agent_result_reviews r ON r.id = v.review_id
    WHERE r.org_id = ${input.orgId} AND r.workspace IN (
      SELECT r2.workspace FROM agent_runs a
      JOIN agent_result_versions v2 ON v2.run_id = a.id
      JOIN agent_result_reviews r2 ON r2.id = v2.review_id
      WHERE a.org_id = ${input.orgId} AND a.context ->> 'workflowRunId' = ANY(${input.workflowRunIds}::text[]))
    ORDER BY v.created_at DESC, v.version DESC LIMIT 1`;
  return row ?? null;
}
