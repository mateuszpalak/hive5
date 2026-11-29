import { DEFAULT_TEAM_SETTINGS, type Handoff, type HandoffSource, type HandoffStatus, type Id, type JsonObject, type TeamSettings, type TeamSettingsBody } from '@hive/contracts';
import type { Queryable } from '../../sdk.ts';

interface SettingsRow {
  orgId: Id;
  userId: Id;
  visibility: TeamSettings['visibility'];
  selectedUserIds: Id[];
  acceptsRequests: boolean;
  autoAcceptFrom: Id[];
  autoAcceptMinFree5h: number | null;
  autoAcceptMaxTurns: number | null;
  defaultRunner: string;
}

const toSettings = (r: SettingsRow): TeamSettings => ({
  visibility: r.visibility,
  selectedUserIds: r.selectedUserIds ?? [],
  acceptsRequests: r.acceptsRequests,
  autoAcceptFrom: r.autoAcceptFrom ?? [],
  autoAcceptMinFree5h: r.autoAcceptMinFree5h,
  autoAcceptMaxTurns: r.autoAcceptMaxTurns,
  defaultRunner: r.defaultRunner,
});

export async function getSettings(db: Queryable, orgId: Id, userId: Id): Promise<TeamSettings> {
  const [row] = await db<SettingsRow[]>`SELECT * FROM team_settings WHERE org_id = ${orgId} AND user_id = ${userId}`;
  return row ? toSettings(row) : { ...DEFAULT_TEAM_SETTINGS };
}

export async function settingsOf(db: Queryable, orgId: Id, userIds: Id[]): Promise<Map<Id, TeamSettings>> {
  const out = new Map<Id, TeamSettings>();
  if (!userIds.length) return out;
  const rows = await db<SettingsRow[]>`SELECT * FROM team_settings WHERE org_id = ${orgId} AND user_id = ANY(${userIds}::uuid[])`;
  for (const r of rows) out.set(r.userId, toSettings(r));
  return out;
}

export async function saveSettings(db: Queryable, orgId: Id, userId: Id, patch: TeamSettingsBody): Promise<TeamSettings> {
  const next: TeamSettings = { ...(await getSettings(db, orgId, userId)), ...Object.fromEntries(Object.entries(patch).filter(([, v]) => v !== undefined)) };
  const [row] = await db<SettingsRow[]>`
    INSERT INTO team_settings (org_id, user_id, visibility, selected_user_ids, accepts_requests, auto_accept_from, auto_accept_min_free_5h, auto_accept_max_turns, default_runner, updated_at)
    VALUES (${orgId}, ${userId}, ${next.visibility}, ${next.selectedUserIds}::uuid[], ${next.acceptsRequests}, ${next.autoAcceptFrom}::uuid[],
            ${next.autoAcceptMinFree5h}, ${next.autoAcceptMaxTurns}, ${next.defaultRunner}, now())
    ON CONFLICT (org_id, user_id) DO UPDATE SET
      visibility = EXCLUDED.visibility, selected_user_ids = EXCLUDED.selected_user_ids, accepts_requests = EXCLUDED.accepts_requests,
      auto_accept_from = EXCLUDED.auto_accept_from, auto_accept_min_free_5h = EXCLUDED.auto_accept_min_free_5h,
      auto_accept_max_turns = EXCLUDED.auto_accept_max_turns, default_runner = EXCLUDED.default_runner, updated_at = now()
    RETURNING *`;
  return toSettings(row!);
}

// ---- handoffs ------------------------------------------------------------------------------------

export interface HandoffRow {
  id: Id;
  orgId: Id;
  requesterId: Id;
  executorId: Id;
  agentId: Id | null;
  prompt: string;
  context: JsonObject;
  source: HandoffSource;
  estimate: string;
  maxTurns: number | null;
  maxMinutes: number | null;
  runnerTarget: string | null;
  status: HandoffStatus;
  autoAccepted: boolean;
  comment: string | null;
  runId: Id | null;
  usage: Handoff['usage'];
  deadlineAt: string | null;
  createdAt: string;
  decidedAt: string | null;
  finishedAt: string | null;
  expiresAt: string;
  requesterName?: string | null;
  executorName?: string | null;
}

const SELECT = `
  SELECT h.*, ru.name AS requester_name, eu.name AS executor_name
  FROM team_handoffs h JOIN users ru ON ru.id = h.requester_id JOIN users eu ON eu.id = h.executor_id`;

export function toHandoff(r: HandoffRow, agentName: string | null = null): Handoff {
  return {
    id: r.id,
    orgId: r.orgId,
    requesterId: r.requesterId,
    requesterName: r.requesterName ?? '',
    executorId: r.executorId,
    executorName: r.executorName ?? '',
    agentId: r.agentId,
    agentName,
    prompt: r.prompt,
    source: r.source,
    estimate: r.estimate,
    maxTurns: r.maxTurns,
    maxMinutes: r.maxMinutes,
    runnerTarget: r.runnerTarget,
    status: r.status,
    autoAccepted: r.autoAccepted,
    comment: r.comment,
    runId: r.runId,
    usage: r.usage,
    createdAt: r.createdAt,
    decidedAt: r.decidedAt,
    finishedAt: r.finishedAt,
    expiresAt: r.expiresAt,
  };
}

export async function insertHandoff(
  db: Queryable,
  input: {
    orgId: Id;
    requesterId: Id;
    executorId: Id;
    agentId: Id | null;
    prompt: string;
    context: JsonObject;
    source: HandoffSource;
    estimate: string;
    maxTurns: number | null;
    maxMinutes: number | null;
  },
): Promise<HandoffRow> {
  const [row] = await db<{ id: Id }[]>`
    INSERT INTO team_handoffs (org_id, requester_id, executor_id, agent_id, prompt, context, source, estimate, max_turns, max_minutes)
    VALUES (${input.orgId}, ${input.requesterId}, ${input.executorId}, ${input.agentId}, ${input.prompt}, ${db.json(input.context as never)},
            ${db.json(input.source as never)}, ${input.estimate}, ${input.maxTurns}, ${input.maxMinutes})
    RETURNING id`;
  return (await getHandoff(db, row!.id))!;
}

export async function getHandoff(db: Queryable, id: Id): Promise<HandoffRow | null> {
  if (!/^[0-9a-f-]{36}$/i.test(id)) return null;
  const rows = await db.unsafe<HandoffRow[]>(`${SELECT} WHERE h.id = $1`, [id]);
  return rows[0] ?? null;
}

export async function handoffByRun(db: Queryable, runId: Id): Promise<HandoffRow | null> {
  const rows = await db.unsafe<HandoffRow[]>(`${SELECT} WHERE h.run_id = $1`, [runId]);
  return rows[0] ?? null;
}

export async function listHandoffs(db: Queryable, input: { orgId: Id; userId: Id; box: 'incoming' | 'outgoing' | 'all'; statuses?: HandoffStatus[]; limit?: number }): Promise<HandoffRow[]> {
  const where = input.box === 'incoming' ? 'h.executor_id = $2' : input.box === 'outgoing' ? 'h.requester_id = $2' : '(h.executor_id = $2 OR h.requester_id = $2)';
  const statuses = input.statuses?.length ? input.statuses : null;
  return db.unsafe<HandoffRow[]>(`${SELECT} WHERE h.org_id = $1 AND ${where} AND ($3::text[] IS NULL OR h.status = ANY($3::text[])) ORDER BY h.created_at DESC LIMIT $4`, [
    input.orgId,
    input.userId,
    statuses,
    Math.min(input.limit ?? 50, 200),
  ] as never[]);
}

/** Move a handoff from one of `from` to `to` (atomic; null when it was not in `from`). */
export async function transition(
  db: Queryable,
  id: Id,
  from: HandoffStatus[],
  to: HandoffStatus,
  patch: {
    runnerTarget?: string | null;
    maxTurns?: number | null;
    comment?: string | null;
    runId?: Id | null;
    usage?: Handoff['usage'];
    autoAccepted?: boolean;
    deadlineAt?: Date | null;
    decided?: boolean;
    finished?: boolean;
  } = {},
): Promise<HandoffRow | null> {
  const [row] = await db<{ id: Id }[]>`
    UPDATE team_handoffs SET
      status = ${to},
      runner_target = ${patch.runnerTarget !== undefined ? patch.runnerTarget : db`runner_target`},
      max_turns = ${patch.maxTurns !== undefined ? patch.maxTurns : db`max_turns`},
      comment = ${patch.comment !== undefined ? patch.comment : db`comment`},
      run_id = ${patch.runId !== undefined ? patch.runId : db`run_id`},
      usage = ${patch.usage !== undefined ? (patch.usage === null ? null : db.json(patch.usage as never)) : db`usage`},
      auto_accepted = ${patch.autoAccepted ?? db`auto_accepted`},
      deadline_at = ${patch.deadlineAt !== undefined ? patch.deadlineAt : db`deadline_at`},
      decided_at = ${patch.decided ? db`now()` : db`decided_at`},
      finished_at = ${patch.finished ? db`now()` : db`finished_at`}
    WHERE id = ${id} AND status = ANY(${from}::text[])
    RETURNING id`;
  return row ? getHandoff(db, row.id) : null;
}

export async function expirePending(db: Queryable): Promise<HandoffRow[]> {
  const rows = await db<{ id: Id }[]>`UPDATE team_handoffs SET status = 'expired', finished_at = now() WHERE status = 'pending' AND expires_at < now() RETURNING id`;
  const out: HandoffRow[] = [];
  for (const r of rows) {
    const h = await getHandoff(db, r.id);
    if (h) out.push(h);
  }
  return out;
}

export async function pastDeadline(db: Queryable): Promise<HandoffRow[]> {
  return db.unsafe<HandoffRow[]>(`${SELECT} WHERE h.status = 'running' AND h.deadline_at IS NOT NULL AND h.deadline_at < now()`);
}
