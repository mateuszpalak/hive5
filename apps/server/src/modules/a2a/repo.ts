import type { A2AAgentCardSummary, A2ATaskState, Id, IsoDate, JsonObject, RemoteAgent, RemoteAgentAuth, RemoteAgentStatus, RemoteAgentTask } from '@hive/contracts';
import { z } from 'zod';
import type { Queryable } from '../../sdk.ts';
import type { AdvertisedSkill } from './card.ts';
import type { Encrypted } from './secrets.ts';

/** Stored form of `RemoteAgent.auth` (secret encrypted, never leaves the server). */
export type StoredAuth = { kind: 'none' } | { kind: 'bearer'; secret?: Encrypted } | { kind: 'api_key'; headerName: string; secret?: Encrypted };

interface RemoteAgentRow {
  id: Id;
  orgId: Id;
  slug: string;
  name: string;
  cardUrl: string;
  card: A2AAgentCardSummary | null;
  /** read as text: the camel transform of the db client would rewrite jsonb keys */
  cardRawJson: string | null;
  auth: StoredAuth;
  enabled: boolean;
  status: RemoteAgentStatus;
  statusMessage: string | null;
  createdBy: Id;
  createdAt: IsoDate;
  updatedAt: IsoDate;
  lastCheckedAt: IsoDate | null;
}

export interface StoredRemoteAgent extends RemoteAgent {
  /** v1.0 card JSON as normalised by the SDK (clients are built from it) */
  cardRaw: JsonObject | null;
  storedAuth: StoredAuth;
}

export function publicAuth(auth: StoredAuth): RemoteAgentAuth {
  switch (auth.kind) {
    case 'none':
      return { kind: 'none' };
    case 'bearer':
      return { kind: 'bearer', configured: Boolean(auth.secret) };
    case 'api_key':
      return { kind: 'api_key', headerName: auth.headerName, configured: Boolean(auth.secret) };
  }
}

const cardRawSchema: z.ZodType<JsonObject> = z.record(z.string(), z.json());

/**
 * The stored v1.0 card (jsonb read as text). Anything that is not a JSON object reads as "no
 * fetched card": sending is then refused with "refresh the card" instead of failing later.
 */
export function parseStoredCardRaw(text: string | null): JsonObject | null {
  if (!text) return null;
  try {
    const parsed = cardRawSchema.safeParse(JSON.parse(text));
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  }
}

function toRemoteAgent(row: RemoteAgentRow): StoredRemoteAgent {
  return {
    id: row.id,
    orgId: row.orgId,
    slug: row.slug,
    name: row.name,
    cardUrl: row.cardUrl,
    card: row.card,
    auth: publicAuth(row.auth),
    enabled: row.enabled,
    status: row.status,
    statusMessage: row.statusMessage,
    createdBy: row.createdBy,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    lastCheckedAt: row.lastCheckedAt,
    cardRaw: parseStoredCardRaw(row.cardRawJson),
    storedAuth: row.auth,
  };
}

/** Strip server-only fields before a remote agent leaves the module (API, events, service). */
export function toPublic(agent: StoredRemoteAgent): RemoteAgent {
  const { cardRaw: _raw, storedAuth: _auth, ...rest } = agent;
  return rest;
}

export async function listRemoteAgents(db: Queryable, orgId: Id): Promise<StoredRemoteAgent[]> {
  const rows = await db<RemoteAgentRow[]>`SELECT *, card_raw::text AS card_raw_json FROM a2a_remote_agents WHERE org_id = ${orgId} ORDER BY lower(name), slug`;
  return rows.map(toRemoteAgent);
}

export async function getRemoteAgent(db: Queryable, id: Id): Promise<StoredRemoteAgent | null> {
  const [row] = await db<RemoteAgentRow[]>`SELECT *, card_raw::text AS card_raw_json FROM a2a_remote_agents WHERE id = ${id}`;
  return row ? toRemoteAgent(row) : null;
}

export async function getRemoteAgentBySlug(db: Queryable, orgId: Id, slug: string): Promise<StoredRemoteAgent | null> {
  const [row] = await db<RemoteAgentRow[]>`SELECT *, card_raw::text AS card_raw_json FROM a2a_remote_agents WHERE org_id = ${orgId} AND slug = ${slug.toLowerCase()}`;
  return row ? toRemoteAgent(row) : null;
}

export async function slugTaken(db: Queryable, orgId: Id, slug: string): Promise<boolean> {
  const [row] = await db`SELECT 1 FROM a2a_remote_agents WHERE org_id = ${orgId} AND slug = ${slug}`;
  return Boolean(row);
}

export interface InsertRemoteAgent {
  orgId: Id;
  slug: string;
  name: string;
  cardUrl: string;
  card: A2AAgentCardSummary;
  cardRaw: JsonObject;
  auth: StoredAuth;
  createdBy: Id;
}

export async function insertRemoteAgent(db: Queryable, input: InsertRemoteAgent): Promise<StoredRemoteAgent> {
  const [row] = await db<RemoteAgentRow[]>`
    INSERT INTO a2a_remote_agents (org_id, slug, name, card_url, card, card_raw, auth, created_by, status, last_checked_at)
    VALUES (${input.orgId}, ${input.slug}, ${input.name}, ${input.cardUrl}, ${db.json(input.card as never)}, ${JSON.stringify(input.cardRaw)}::text::jsonb,
            ${db.json(input.auth as never)}, ${input.createdBy}, 'ok', now())
    RETURNING *, card_raw::text AS card_raw_json`;
  return toRemoteAgent(row!);
}

export interface RemoteAgentPatch {
  name?: string;
  enabled?: boolean;
  auth?: StoredAuth;
  card?: A2AAgentCardSummary;
  cardRaw?: JsonObject;
  cardUrl?: string;
  status?: RemoteAgentStatus;
  statusMessage?: string | null;
  checked?: boolean;
}

export async function updateRemoteAgent(db: Queryable, id: Id, patch: RemoteAgentPatch): Promise<StoredRemoteAgent | null> {
  const [row] = await db<RemoteAgentRow[]>`
    UPDATE a2a_remote_agents SET
      name = coalesce(${patch.name ?? null}, name),
      enabled = coalesce(${patch.enabled ?? null}, enabled),
      auth = ${patch.auth ? db.json(patch.auth as never) : db`auth`},
      card = ${patch.card ? db.json(patch.card as never) : db`card`},
      card_raw = ${patch.cardRaw ? db`${JSON.stringify(patch.cardRaw)}::text::jsonb` : db`card_raw`},
      card_url = coalesce(${patch.cardUrl ?? null}, card_url),
      status = coalesce(${patch.status ?? null}, status),
      status_message = ${patch.statusMessage !== undefined ? patch.statusMessage : db`status_message`},
      last_checked_at = ${patch.checked ? db`now()` : db`last_checked_at`}
    WHERE id = ${id}
    RETURNING *, card_raw::text AS card_raw_json`;
  return row ? toRemoteAgent(row) : null;
}

export async function deleteRemoteAgent(db: Queryable, id: Id): Promise<boolean> {
  const rows = await db`DELETE FROM a2a_remote_agents WHERE id = ${id} RETURNING id`;
  return rows.length > 0;
}

// ---------------------------------------------------------------------------------------------
// remote tasks
// ---------------------------------------------------------------------------------------------

export async function insertRemoteTask(
  db: Queryable,
  input: { remoteAgentId: Id; orgId: Id; actingUserId: Id; input: string; contextId: string | null; taskId: string | null; context: JsonObject },
): Promise<RemoteAgentTask> {
  const [row] = await db<RemoteAgentTask[]>`
    INSERT INTO a2a_remote_tasks (remote_agent_id, org_id, acting_user_id, input, context_id, task_id, context)
    VALUES (${input.remoteAgentId}, ${input.orgId}, ${input.actingUserId}, ${input.input}, ${input.contextId}, ${input.taskId}, ${db.json(input.context as never)})
    RETURNING *`;
  return row!;
}

export interface RemoteTaskPatch {
  state?: A2ATaskState;
  taskId?: string | null;
  contextId?: string | null;
  output?: string | null;
  artifacts?: RemoteAgentTask['artifacts'];
  error?: string | null;
}

export async function updateRemoteTask(db: Queryable, id: Id, patch: RemoteTaskPatch): Promise<RemoteAgentTask> {
  const [row] = await db<RemoteAgentTask[]>`
    UPDATE a2a_remote_tasks SET
      state = coalesce(${patch.state ?? null}, state),
      task_id = coalesce(${patch.taskId ?? null}, task_id),
      context_id = coalesce(${patch.contextId ?? null}, context_id),
      output = ${patch.output !== undefined ? patch.output : db`output`},
      artifacts = ${patch.artifacts ? db.json(patch.artifacts as never) : db`artifacts`},
      error = ${patch.error !== undefined ? patch.error : db`error`}
    WHERE id = ${id}
    RETURNING *`;
  return row!;
}

export async function getRemoteTask(db: Queryable, id: Id): Promise<RemoteAgentTask | null> {
  const [row] = await db<RemoteAgentTask[]>`SELECT * FROM a2a_remote_tasks WHERE id = ${id}`;
  return row ?? null;
}

export async function listRemoteTasks(db: Queryable, filter: { remoteAgentId: Id; actingUserId?: Id; limit?: number }): Promise<RemoteAgentTask[]> {
  return db<RemoteAgentTask[]>`
    SELECT * FROM a2a_remote_tasks
    WHERE remote_agent_id = ${filter.remoteAgentId} ${filter.actingUserId ? db`AND acting_user_id = ${filter.actingUserId}` : db``}
    ORDER BY created_at DESC LIMIT ${Math.min(filter.limit ?? 20, 100)}`;
}

/** Latest remote task started from a chat thread (to continue the remote conversation). */
export async function lastThreadTask(db: Queryable, remoteAgentId: Id, threadId: Id): Promise<RemoteAgentTask | null> {
  const [row] = await db<RemoteAgentTask[]>`
    SELECT * FROM a2a_remote_tasks
    WHERE remote_agent_id = ${remoteAgentId} AND context ? 'threadId' AND context ->> 'threadId' = ${threadId}
    ORDER BY created_at DESC LIMIT 1`;
  return row ?? null;
}

/**
 * Tasks left running by a server restart (single Hive5 server: nothing runs at boot). Remote
 * tasks become `unknown` (the peer may still finish them); served tasks become `failed`, also in
 * their stored A2A JSON so `tasks/get` reports it.
 */
export async function markInterruptedTasks(db: Queryable): Promise<{ remote: number; served: number }> {
  const remote = await db`
    UPDATE a2a_remote_tasks SET state = 'unknown', error = 'Interrupted by a Hive5 server restart'
    WHERE state IN ('submitted', 'working')
    RETURNING id`;
  const served = await db`
    UPDATE a2a_server_tasks SET
      state = 'failed',
      task = jsonb_set(task, '{status}', jsonb_build_object(
        'state', 'TASK_STATE_FAILED',
        'timestamp', to_char(now() AT TIME ZONE 'utc', 'YYYY-MM-DD"T"HH24:MI:SS.MS"Z"'),
        'message', jsonb_build_object(
          'messageId', gen_random_uuid()::text, 'contextId', context_id, 'taskId', id, 'role', 'ROLE_AGENT',
          'parts', jsonb_build_array(jsonb_build_object('text', 'Interrupted by a Hive5 server restart', 'mediaType', 'text/plain')))))
    WHERE state IN ('submitted', 'working')
    RETURNING id`;
  return { remote: remote.length, served: served.length };
}

// ---------------------------------------------------------------------------------------------
// exposures
// ---------------------------------------------------------------------------------------------

export interface Exposure {
  agentId: Id;
  orgId: Id;
  enabled: boolean;
  cardPublic: boolean;
  skills: AdvertisedSkill[] | null;
  createdBy: Id | null;
  createdAt: IsoDate;
  updatedAt: IsoDate;
}

export async function getExposure(db: Queryable, agentId: Id): Promise<Exposure | null> {
  const [row] = await db<Exposure[]>`SELECT * FROM a2a_exposures WHERE agent_id = ${agentId}`;
  return row ?? null;
}

export async function listExposures(db: Queryable, orgId: Id): Promise<Exposure[]> {
  return db<Exposure[]>`SELECT * FROM a2a_exposures WHERE org_id = ${orgId}`;
}

export async function upsertExposure(
  db: Queryable,
  input: { agentId: Id; orgId: Id; enabled?: boolean; cardPublic?: boolean; skills?: AdvertisedSkill[] | null; actingUserId: Id },
): Promise<Exposure> {
  const skills = input.skills === undefined ? undefined : input.skills === null ? null : db.json(input.skills as never);
  const [row] = await db<Exposure[]>`
    INSERT INTO a2a_exposures (agent_id, org_id, enabled, card_public, skills, created_by)
    VALUES (${input.agentId}, ${input.orgId}, ${input.enabled ?? true}, ${input.cardPublic ?? true}, ${skills ?? null}, ${input.actingUserId})
    ON CONFLICT (agent_id) DO UPDATE SET
      enabled = ${input.enabled ?? db`a2a_exposures.enabled`},
      card_public = ${input.cardPublic ?? db`a2a_exposures.card_public`},
      skills = ${skills === undefined ? db`a2a_exposures.skills` : skills}
    RETURNING *`;
  return row!;
}

export async function orgBySlug(db: Queryable, slug: string): Promise<{ id: Id; name: string; slug: string } | null> {
  const [row] = await db<{ id: Id; name: string; slug: string }[]>`SELECT id, name, slug FROM orgs WHERE slug = ${slug}`;
  return row ?? null;
}

export async function orgById(db: Queryable, id: Id): Promise<{ id: Id; name: string; slug: string } | null> {
  const [row] = await db<{ id: Id; name: string; slug: string }[]>`SELECT id, name, slug FROM orgs WHERE id = ${id}`;
  return row ?? null;
}
