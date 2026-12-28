import type { Id } from '@hive/contracts';
import type { Queryable } from '../../sdk.ts';
import type { AgentApproval } from './types.ts';

export async function setCoreLastSeq(db: Queryable, runId: Id, seq: number): Promise<void> {
  await db`UPDATE agent_runs SET core_last_seq = greatest(core_last_seq, ${seq}) WHERE id = ${runId}`;
}

export async function pendingExternalApprovals(db: Queryable, runId: Id): Promise<(AgentApproval & { externalId: string })[]> {
  return db<(AgentApproval & { externalId: string })[]>`
    SELECT * FROM agent_approvals WHERE run_id = ${runId} AND status = 'pending' AND external_id IS NOT NULL ORDER BY created_at`;
}

export async function unusedApprovals(db: Queryable, filter: { runId: Id; tool: string; withinSeconds: number }): Promise<{ id: Id; input: unknown }[]> {
  const rows = await db<{ id: Id; inputJson: string | null }[]>`
    SELECT id, input::text AS input_json FROM agent_approvals
    WHERE run_id = ${filter.runId} AND kind = 'tool' AND tool = ${filter.tool} AND status = 'approved' AND used_at IS NULL
      AND decided_at > now() - make_interval(secs => ${filter.withinSeconds})
    ORDER BY decided_at`;
  return rows.map((r) => ({ id: r.id, input: r.inputJson === null ? null : (JSON.parse(r.inputJson) as unknown) }));
}

export async function useApproval(db: Queryable, id: Id): Promise<boolean> {
  const rows = await db`UPDATE agent_approvals SET used_at = now() WHERE id = ${id} AND kind = 'tool' AND status = 'approved' AND used_at IS NULL RETURNING id`;
  return rows.length > 0;
}

export async function insertRunToken(db: Queryable, input: { tokenHash: string; runId: Id; expiresAt: Date }): Promise<void> {
  await db`INSERT INTO agent_run_tokens (token_hash, run_id, expires_at) VALUES (${input.tokenHash}, ${input.runId}, ${input.expiresAt})`;
}

export async function runIdForToken(db: Queryable, tokenHash: string): Promise<Id | null> {
  const [row] = await db<{ runId: Id }[]>`
    SELECT run_id FROM agent_run_tokens WHERE token_hash = ${tokenHash} AND revoked_at IS NULL AND expires_at > now()`;
  return row?.runId ?? null;
}

export async function expireRunTokens(db: Queryable, runId: Id, graceSeconds: number): Promise<void> {
  await db`
    UPDATE agent_run_tokens SET expires_at = least(expires_at, now() + make_interval(secs => ${graceSeconds}))
    WHERE run_id = ${runId} AND revoked_at IS NULL`;
}

export async function deleteExpiredRunTokens(db: Queryable): Promise<number> {
  const rows = await db`DELETE FROM agent_run_tokens WHERE expires_at < now() - interval '1 day' OR revoked_at < now() - interval '1 day' RETURNING 1`;
  return rows.length;
}
