import type { Id } from '@hive/contracts';
import type { Queryable } from '../../sdk.ts';
import { DISPATCHED_RUN_STATUSES, runStatusLiterals } from './status.ts';
import type { AgentApproval } from './types.ts';

export interface CoreRunRow {
  id: Id;
  agentId: Id;
  orgId: Id;
  actingUserId: Id;
  status: string;
  coreSessionId: string | null;
  coreLastSeq: number;
}

export async function activeCoreRuns(db: Queryable): Promise<CoreRunRow[]> {
  const rows = await db<(Omit<CoreRunRow, 'coreLastSeq'> & { coreLastSeq: string | number })[]>`
    SELECT id, agent_id, org_id, acting_user_id, status, core_session_id, core_last_seq FROM agent_runs
    WHERE runtime = 'core' AND status IN (${runStatusLiterals(db, DISPATCHED_RUN_STATUSES)})
      -- F7: a run paused near its payer's limit has no session to re-attach (its pause keeps it)
      AND NOT EXISTS (SELECT 1 FROM agent_run_pauses p WHERE p.run_id = agent_runs.id AND p.status IN ('pending', 'scheduled'))
      -- PLQ-433: neither has a run whose plan waits for a person
      AND NOT EXISTS (SELECT 1 FROM agent_run_plans pl WHERE pl.run_id = agent_runs.id AND pl.status = 'pending')
    ORDER BY started_at`;
  return rows.map((r) => ({ ...r, coreLastSeq: Number(r.coreLastSeq) }));
}

export async function setCoreLastSeq(db: Queryable, runId: Id, seq: number): Promise<void> {
  await db`UPDATE agent_runs SET core_last_seq = greatest(core_last_seq, ${seq}) WHERE id = ${runId}`;
}

export async function getCoreCursor(db: Queryable, daemonId: string): Promise<number | null> {
  const [row] = await db<{ seq: string | number }[]>`SELECT seq FROM agent_core_cursor WHERE daemon_id = ${daemonId}`;
  return row ? Number(row.seq) : null;
}

export async function setCoreCursor(db: Queryable, daemonId: string, seq: number): Promise<void> {
  await db`
    INSERT INTO agent_core_cursor (daemon_id, seq) VALUES (${daemonId}, ${seq})
    ON CONFLICT (daemon_id) DO UPDATE SET seq = greatest(agent_core_cursor.seq, excluded.seq), updated_at = now()`;
}

export async function pendingExternalApprovals(db: Queryable, runId: Id): Promise<(AgentApproval & { externalId: string })[]> {
  return db<(AgentApproval & { externalId: string })[]>`
    SELECT * FROM agent_approvals WHERE run_id = ${runId} AND status = 'pending' AND external_id IS NOT NULL ORDER BY created_at`;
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
