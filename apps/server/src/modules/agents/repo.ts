import {
  ACTIVE_RUN_STATUSES,
  DEFAULT_AGENT_INVOCATION_POLICY,
  activeAgentStatus,
  pendingAccessOf,
  type AgentPendingAccess,
  type AgentStatusLine,
  resolveRunPayer,
  type AgentGuardSettings,
  type AgentInvocationPolicy,
  type AgentRunContext,
  type AgentRunEvent,
  type AgentRunSandbox,
  type AgentNetworkMode,
  type AgentRunNetwork,
  type AgentStatus,
  type Id,
  type IsoDate,
  type KnowledgeScopeRef,
  type RunnerJob,
  type RunPayer,
  type RunPlanPhase,
  type ReviewerSpec,
  type RunProvenance,
  type AuthorModel,
  type RunRunnerWaitReason,
  type RunStatus,
  type StopRuleRef,
  type TokenUsage,
} from '@hive/contracts';
import { guardSettingsOf } from './guards.ts';
import type { Db, Queryable } from '../../sdk.ts';
import { slugify } from '../../sdk.ts';
import { DISPATCHED_RUN_STATUSES, runStatusLiterals, viewerStatus } from './status.ts';
import type { AgentApproval, AgentDetails, AgentInputParsed, AgentRunDetails, ApprovalStatus, PersistedRunEvent } from './types.ts';

interface AgentRow {
  id: Id;
  orgId: Id;
  slug: string;
  name: string;
  avatar: string | null;
  role: string;
  description: string;
  persona: string;
  traits: string[];
  instructions: string;
  model: string;
  provider: string;
  skills: string[];
  apps: string[];
  permissions: AgentDetails['permissions'];
  knowledgeScope: KnowledgeScopeRef;
  runnerTarget: string;
  authorId: Id | null;
  version: string;
  source: AgentDetails['source'];
  sourceSlug: string | null;
  status: AgentStatus;
  statusReason: string | null;
  statusRunId: Id | null;
  turn: number;
  lastRunAt: IsoDate | null;
  archivedAt: IsoDate | null;
  createdAt: IsoDate;
  updatedAt: IsoDate;
  seenTurn?: number | null;
  ownerId: Id | null;
  invocationPolicy: AgentInvocationPolicy | null;
  disabledAt: IsoDate | null;
  disabledBy: Id | null;
  guards: AgentGuardSettings | null;
  sessionResetAt?: IsoDate | null;
  planFirst: boolean;
  reviewModels: ReviewerSpec[] | null;
  networkAccess: AgentNetworkMode;
  networkExtraDomains: string[];
  pendingAccess: AgentPendingAccess | null;
  lineEmoji?: string | null;
  lineText?: string | null;
  lineExpiresAt?: IsoDate | null;
  lineSetAt?: IsoDate | null;
  lineRunId?: Id | null;
}

export function statusLineOf(row: Pick<AgentRow, 'lineEmoji' | 'lineText' | 'lineExpiresAt' | 'lineSetAt' | 'lineRunId'>, now: Date = new Date()): AgentStatusLine | null {
  if (!row.lineSetAt || (!row.lineEmoji && !row.lineText)) return null;
  return activeAgentStatus({ emoji: row.lineEmoji ?? null, text: row.lineText ?? '', expiresAt: row.lineExpiresAt ?? null, setAt: row.lineSetAt, runId: row.lineRunId ?? null }, now);
}

function toAgent(row: AgentRow, forViewer: boolean): AgentDetails {
  const { seenTurn, sessionResetAt: _r, lineEmoji: _le, lineText: _lt, lineExpiresAt: _lx, lineSetAt: _ls, lineRunId: _lr, networkAccess, networkExtraDomains, ...rest } = row;
  return {
    ...rest,
    statusLine: statusLineOf(row),
    ownerId: row.ownerId ?? row.authorId ?? null,
    invocationPolicy: row.invocationPolicy ?? DEFAULT_AGENT_INVOCATION_POLICY,
    guards: guardSettingsOf(row.guards),
    reviewModels: row.reviewModels?.length ? row.reviewModels : null,
    network: { mode: networkAccess ?? 'allowlist', extraDomains: networkAccess === 'allowlist_plus' ? (networkExtraDomains ?? []) : [] },
    pendingAccess: row.pendingAccess ? pendingAccessOf(row, row.pendingAccess) : null,
    status: forViewer ? viewerStatus(row.status, row.turn, seenTurn) : row.status,
  };
}

export async function listAgents(db: Queryable, orgId: Id, viewerId?: Id, opts: { includeArchived?: boolean } = {}): Promise<AgentDetails[]> {
  const rows = viewerId
    ? await db<AgentRow[]>`
        SELECT a.*, s.seen_turn FROM agents a
        LEFT JOIN agent_seen s ON s.agent_id = a.id AND s.user_id = ${viewerId}
        WHERE a.org_id = ${orgId} ${opts.includeArchived ? db`` : db`AND a.archived_at IS NULL`}
        ORDER BY lower(a.name)`
    : await db<AgentRow[]>`
        SELECT a.* FROM agents a WHERE a.org_id = ${orgId} ${opts.includeArchived ? db`` : db`AND a.archived_at IS NULL`}
        ORDER BY lower(a.name)`;
  return rows.map((r) => toAgent(r, viewerId !== undefined));
}

export async function getAgent(db: Queryable, agentId: Id, viewerId?: Id): Promise<AgentDetails | null> {
  const [row] = viewerId
    ? await db<AgentRow[]>`
        SELECT a.*, s.seen_turn FROM agents a
        LEFT JOIN agent_seen s ON s.agent_id = a.id AND s.user_id = ${viewerId}
        WHERE a.id = ${agentId}`
    : await db<AgentRow[]>`SELECT * FROM agents WHERE id = ${agentId}`;
  return row ? toAgent(row, viewerId !== undefined) : null;
}

export async function getAgentBySlug(db: Queryable, orgId: Id, slug: string): Promise<AgentDetails | null> {
  const [row] = await db<AgentRow[]>`SELECT * FROM agents WHERE org_id = ${orgId} AND slug = ${slug}`;
  return row ? toAgent(row, false) : null;
}

export async function findAgentFromTemplate(db: Queryable, orgId: Id, template: string): Promise<AgentDetails | null> {
  const [row] = await db<AgentRow[]>`
    SELECT * FROM agents
    WHERE org_id = ${orgId} AND archived_at IS NULL AND (source_slug = ${template} OR slug = ${template})
    ORDER BY (source = 'marketplace') DESC, created_at ASC
    LIMIT 1`;
  return row ? toAgent(row, false) : null;
}

export async function uniqueSlug(db: Queryable, orgId: Id, wanted: string, excludeId?: Id): Promise<string> {
  const base = (slugify(wanted) || 'agent').slice(0, 56);
  const rows = await db<{ slug: string }[]>`
    SELECT slug FROM agents WHERE org_id = ${orgId} AND (slug = ${base} OR slug LIKE ${`${base}-%`})
    ${excludeId ? db`AND id <> ${excludeId}` : db``}`;
  const taken = new Set(rows.map((r) => r.slug));
  if (!taken.has(base)) return base;
  for (let i = 2; ; i++) if (!taken.has(`${base}-${i}`)) return `${base}-${i}`;
}

export interface InsertAgentExtra {
  authorId: Id | null;
  source: AgentDetails['source'];
  sourceSlug?: string | null;
  version?: string;
}

export async function insertAgent(db: Db, orgId: Id, input: AgentInputParsed, extra: InsertAgentExtra): Promise<AgentDetails> {
  const slug = input.slug ?? (await uniqueSlug(db, orgId, input.name));
  const [row] = await db<AgentRow[]>`
    INSERT INTO agents (org_id, slug, name, avatar, role, description, persona, traits, instructions, model, provider, skills, apps,
                        permissions, knowledge_scope, runner_target, author_id, version, source, source_slug, owner_id,
                        invocation_policy, guards, plan_first, review_models, network_access, network_extra_domains)
    VALUES (${orgId}, ${slug}, ${input.name}, ${input.avatar ?? null}, ${input.role}, ${input.description}, ${input.persona},
            ${input.traits}, ${input.instructions}, ${input.model}, ${input.provider}, ${input.skills}, ${input.apps},
            ${input.permissions}, ${db.json(input.knowledgeScope)}, ${input.runnerTarget}, ${extra.authorId},
            ${extra.version ?? '1.0.0'}, ${extra.source}, ${extra.sourceSlug ?? null}, ${extra.authorId},
            ${input.invocationPolicy ? db.json(input.invocationPolicy as never) : null}, ${input.guards ? db.json(input.guards as never) : null}, ${input.planFirst},
            ${input.reviewModels?.length ? db.json(input.reviewModels as never) : null},
            ${input.network?.mode ?? 'allowlist'}, ${input.network?.extraDomains ?? []})
    RETURNING *`;
  return toAgent(row!, false);
}

const PATCHABLE = [
  'name',
  'avatar',
  'role',
  'description',
  'persona',
  'traits',
  'instructions',
  'model',
  'provider',
  'skills',
  'apps',
  'permissions',
  'knowledgeScope',
  'runnerTarget',
  'version',
  'sourceSlug',
  'source',
  'archivedAt',
  'ownerId',
  'invocationPolicy',
  'guards',
  'disabledAt',
  'disabledBy',
  'sessionResetAt',
  'planFirst',
  'reviewModels',
  'networkAccess',
  'networkExtraDomains',
  'pendingAccess',
] as const;
const JSON_COLUMNS = new Set<string>(['knowledgeScope', 'invocationPolicy', 'guards', 'reviewModels', 'pendingAccess']);
export type AgentRowPatch = Partial<Pick<AgentRow, (typeof PATCHABLE)[number]>>;

export async function updateAgentRow(db: Queryable, agentId: Id, patch: AgentRowPatch): Promise<AgentDetails | null> {
  const values: Record<string, unknown> = {};
  for (const key of PATCHABLE) {
    const v = patch[key];
    if (v === undefined) continue;
    values[key] = JSON_COLUMNS.has(key) && v !== null ? db.json(v as never) : v;
  }
  if (Object.keys(values).length === 0) return getAgent(db, agentId);
  const [row] = await db<AgentRow[]>`UPDATE agents SET ${db(values)} WHERE id = ${agentId} RETURNING *`;
  return row ? toAgent(row, false) : null;
}

export async function markSeen(db: Queryable, agentId: Id, userId: Id): Promise<void> {
  await db`
    INSERT INTO agent_seen (agent_id, user_id, seen_turn)
    SELECT id, ${userId}, turn FROM agents WHERE id = ${agentId}
    ON CONFLICT (agent_id, user_id) DO UPDATE SET seen_turn = EXCLUDED.seen_turn, seen_at = now()`;
}

export async function setAgentStatus(
  db: Queryable,
  agentId: Id,
  input: { status: AgentStatus; reason?: string | null; runId?: Id | null; finishedTurn?: boolean },
): Promise<{ status: AgentStatus; turn: number; orgId: Id } | null> {
  const [row] = await db<{ status: AgentStatus; turn: number; orgId: Id }[]>`
    UPDATE agents SET status = ${input.status}, status_reason = ${input.reason ?? null}, status_run_id = ${input.runId ?? null},
      turn = turn + ${input.finishedTurn ? 1 : 0},
      last_run_at = CASE WHEN ${input.finishedTurn ?? false} THEN now() ELSE last_run_at END
    WHERE id = ${agentId}
    RETURNING status, turn, org_id`;
  return row ?? null;
}

export async function setStatusLine(db: Queryable, agentId: Id, input: { emoji: string | null; text: string; expiresAt: IsoDate | null; runId: Id | null }): Promise<AgentStatusLine | null> {
  const clear = !input.emoji && !input.text;
  const [row] = await db<AgentRow[]>`
    UPDATE agents SET
      line_emoji = ${clear ? null : input.emoji}, line_text = ${clear ? null : input.text},
      line_expires_at = ${clear ? null : input.expiresAt}::timestamptz, line_set_at = ${clear ? null : db`now()`},
      line_run_id = ${clear ? null : input.runId}
    WHERE id = ${agentId}
    RETURNING line_emoji, line_text, line_expires_at, line_set_at, line_run_id`;
  return row ? statusLineOf(row) : null;
}

export async function clearRunStatusLine(db: Queryable, agentId: Id, runId: Id): Promise<boolean> {
  const rows = await db`
    UPDATE agents SET line_emoji = NULL, line_text = NULL, line_expires_at = NULL, line_set_at = NULL, line_run_id = NULL
    WHERE id = ${agentId} AND line_run_id = ${runId} AND line_expires_at IS NULL AND line_set_at IS NOT NULL
    RETURNING id`;
  return rows.length > 0;
}

interface RunRow {
  id: Id;
  agentId: Id;
  orgId: Id;
  actingUserId: Id;
  executorUserId: Id | null;
  status: RunStatus;
  prompt: string;
  context: AgentRunContext;
  provider: string;
  model: string | null;
  runner: string;
  runtime: 'sdk' | 'core' | 'device';
  sandbox: AgentRunSandbox | null;
  network: AgentRunNetwork | null;
  cwd: string | null;
  branch: string | null;
  providerSessionId: string | null;
  result: string | null;
  error: string | null;
  usage: TokenUsage | null;
  eventCount: number;
  startedAt: IsoDate;
  finishedAt: IsoDate | null;
  provenance: RunProvenance | null;
  planPhase: RunPlanPhase | null;
  runnerWaitUntil: IsoDate | null;
  runnerWaitReason: RunRunnerWaitReason | null;
  projectId: Id | null;
}

function toRun(row: RunRow): AgentRunDetails {
  const { providerSessionId: _s, ...rest } = row;
  return rest;
}

export async function insertRun(
  db: Queryable,
  input: {
    agentId: Id;
    orgId: Id;
    actingUserId: Id;
    executorUserId?: Id | null;
    prompt: string;
    context: AgentRunContext;
    provider: string;
    model: string | null;
    runner: string;
    runtime?: 'sdk' | 'core' | 'device';
    idempotencyKey?: string | null;
    provenance?: RunProvenance | null;
    planPhase?: RunPlanPhase | null;
    projectId?: Id | null;
  },
): Promise<AgentRunDetails & { created: boolean }> {
  const key = input.idempotencyKey ?? null;
  const [row] = await db<RunRow[]>`
    INSERT INTO agent_runs (agent_id, org_id, acting_user_id, executor_user_id, prompt, context, provider, model, runner, runtime, idempotency_key, provenance, plan_phase, project_id)
    VALUES (${input.agentId}, ${input.orgId}, ${input.actingUserId}, ${input.executorUserId ?? null}, ${input.prompt}, ${db.json(input.context as never)}, ${input.provider}, ${input.model}, ${input.runner}, ${input.runtime ?? 'sdk'}, ${key},
            ${input.provenance ? db.json(input.provenance as never) : null}, ${input.planPhase ?? null}, ${input.projectId ?? null})
    ON CONFLICT (agent_id, idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING
    RETURNING ${db.unsafe(RUN_COLS)}`;
  if (row) return { ...toRun(row), created: true };
  const existing = key ? await findRunByIdempotencyKey(db, input.agentId, key) : null;
  if (!existing) throw new Error('agent run insert failed');
  return { ...existing, created: false };
}

export async function findRunByIdempotencyKey(db: Queryable, agentId: Id, key: string): Promise<AgentRunDetails | null> {
  const [row] = await db<RunRow[]>`SELECT ${db.unsafe(RUN_COLS)} FROM agent_runs WHERE agent_id = ${agentId} AND idempotency_key = ${key}`;
  return row ? toRun(row) : null;
}

export async function updateRun(
  db: Queryable,
  runId: Id,
  patch: Partial<{
    status: RunStatus;
    cwd: string;
    branch: string | null;
    repoId: Id | null;
    providerSessionId: string | null;
    result: string | null;
    error: string | null;
    usage: TokenUsage | null;
    finished: boolean;
    eventCount: number;
    runner: string;
    runnerJob: RunnerJob | null;
    runtime: 'sdk' | 'core' | 'device';
    sandbox: AgentRunSandbox | null;
    network: AgentRunNetwork | null;
    coreSessionId: string | null;
    planPhase: RunPlanPhase | null;
  }>,
): Promise<void> {
  const values: Record<string, unknown> = {};
  if (patch.runtime !== undefined) values['runtime'] = patch.runtime;
  if (patch.sandbox !== undefined) values['sandbox'] = patch.sandbox;
  if (patch.network !== undefined) values['network'] = patch.network === null ? null : db.json(patch.network as never);
  if (patch.planPhase !== undefined) values['planPhase'] = patch.planPhase;
  if (patch.coreSessionId !== undefined) values['coreSessionId'] = patch.coreSessionId;
  if (patch.runner !== undefined) values['runner'] = patch.runner;
  if (patch.runnerJob !== undefined) values['runnerJob'] = patch.runnerJob === null ? null : db.json(patch.runnerJob as never);
  if (patch.status) values['status'] = patch.status;
  if (patch.cwd !== undefined) values['cwd'] = patch.cwd;
  if (patch.branch !== undefined) values['branch'] = patch.branch;
  if (patch.repoId !== undefined) values['repoId'] = patch.repoId;
  if (patch.providerSessionId !== undefined) values['providerSessionId'] = patch.providerSessionId;
  if (patch.result !== undefined) values['result'] = patch.result;
  if (patch.error !== undefined) values['error'] = patch.error;
  if (patch.usage !== undefined) values['usage'] = patch.usage === null ? null : db.json(patch.usage as never);
  if (patch.eventCount !== undefined) values['eventCount'] = patch.eventCount;
  const hasValues = Object.keys(values).length > 0;
  if (!hasValues && !patch.finished) return;
  if (!hasValues) await db`UPDATE agent_runs SET finished_at = now() WHERE id = ${runId}`;
  else await db`UPDATE agent_runs SET ${db(values)} ${patch.finished ? db`, finished_at = now()` : db``} WHERE id = ${runId}`;
}

export async function clearSessionDirectory(db: Queryable, runId: Id): Promise<void> {
  await db`UPDATE agent_runs SET session_cwd = NULL WHERE id = ${runId} AND session_cwd IS NOT NULL`;
}

export async function recordSessionDirectory(db: Queryable, input: { runId: Id; deviceId: Id; cwd: string }): Promise<void> {
  await db`UPDATE agent_runs SET session_cwd = ${input.cwd} WHERE id = ${input.runId} AND runner = ${`device:${input.deviceId}`} AND session_cwd IS NULL`;
}

const RUN_COLS = `id, agent_id, org_id, acting_user_id, executor_user_id, status, prompt, context, provider, model, runner, runtime, sandbox, network, cwd, branch, provider_session_id,
  result, error, usage, event_count, started_at, finished_at, provenance, plan_phase, runner_wait_until, runner_wait_reason, project_id`;

export async function getRun(db: Queryable, runId: Id): Promise<AgentRunDetails | null> {
  const [row] = await db<RunRow[]>`SELECT ${db.unsafe(RUN_COLS)} FROM agent_runs WHERE id = ${runId}`;
  if (!row) return null;
  return row.status === 'waiting_for_runner' && row.runnerWaitReason === 'busy' ? { ...toRun(row), queuePosition: 1 + (await queuedAhead(db, row.id)) } : toRun(row);
}

export async function queuedAhead(db: Queryable, runId: Id): Promise<number> {
  const [row] = await db<{ ahead: number }[]>`
    SELECT count(q.id)::int AS ahead FROM agent_runs me JOIN agent_runs q ON q.runner = me.runner
    WHERE me.id = ${runId} AND q.status = 'waiting_for_runner' AND q.runner_wait_reason = 'busy' AND (q.started_at, q.id) < (me.started_at, me.id)`;
  return row?.ahead ?? 0;
}

export async function getRunnerJob(db: Queryable, runId: Id): Promise<RunnerJob | null> {
  const [row] = await db<{ runnerJob: RunnerJob | null }[]>`SELECT runner_job FROM agent_runs WHERE id = ${runId}`;
  return row?.runnerJob ?? null;
}

export async function maxEventSeq(db: Queryable, runId: Id): Promise<number> {
  const [row] = await db<{ next: number }[]>`SELECT coalesce(max(seq) + 1, 0)::int AS next FROM agent_run_events WHERE run_id = ${runId}`;
  return row?.next ?? 0;
}

export async function setRunnerWaitUntil(db: Queryable, runId: Id, until: Date): Promise<void> {
  await db`UPDATE agent_runs SET runner_wait_until = coalesce(runner_wait_until, ${until}) WHERE id = ${runId}`;
}

export async function restartRunnerWait(db: Queryable, runId: Id, until: Date): Promise<void> {
  await db`UPDATE agent_runs SET runner_wait_until = ${until}, runner_wait_reason = NULL WHERE id = ${runId}`;
}

export async function setResumeWindow(db: Queryable, runId: Id, windowMs: number): Promise<void> {
  await db`UPDATE agent_runs SET resume_window_ms = ${Math.max(0, Math.round(windowMs))} WHERE id = ${runId}`;
}

export async function getResumeWindow(db: Queryable, runId: Id): Promise<{ finishedAt: IsoDate | null; windowMs: number | null; releasedAt: IsoDate | null } | null> {
  const [row] = await db<{ finishedAt: IsoDate | null; windowMs: number | null; releasedAt: IsoDate | null }[]>`
    SELECT finished_at, resume_window_ms AS window_ms, resume_released_at AS released_at FROM agent_runs WHERE id = ${runId}`;
  return row ?? null;
}

export async function releaseResumeWindow(db: Queryable, runId: Id): Promise<boolean> {
  const rows = await db`UPDATE agent_runs SET resume_released_at = now() WHERE id = ${runId} AND resume_released_at IS NULL RETURNING id`;
  return rows.length > 0;
}

export async function expiredRunnerWaits(db: Queryable, now: Date = new Date()): Promise<Id[]> {
  const rows = await db<{ id: Id }[]>`
    SELECT id FROM agent_runs WHERE status = 'waiting_for_runner' AND runner_wait_until IS NOT NULL AND runner_wait_until <= ${now}
    ORDER BY runner_wait_until LIMIT 200`;
  return rows.map((r) => r.id);
}

export async function waitingRunsFor(db: Queryable, input: { deviceId: Id; ownerId: Id; orgId: Id }): Promise<Id[]> {
  const rows = await db<{ id: Id }[]>`
    SELECT id FROM agent_runs
    WHERE status = 'waiting_for_runner' AND org_id = ${input.orgId}
      AND (runner = ${`device:${input.deviceId}`} OR (context ->> 'requestedRunner' = 'my-device' AND coalesce(executor_user_id, acting_user_id) = ${input.ownerId}))
    ORDER BY started_at`;
  return rows.map((r) => r.id);
}

export async function userNames(db: Queryable, ids: Id[]): Promise<Map<Id, string>> {
  const unique = [...new Set(ids)];
  if (!unique.length) return new Map();
  const rows = await db<{ id: Id; name: string }[]>`SELECT id, coalesce(nullif(name, ''), email) AS name FROM users WHERE id = ANY(${unique}::uuid[])`;
  return new Map(rows.map((r) => [r.id, r.name]));
}

export async function withPayers<T extends Pick<AgentRunDetails, 'actingUserId' | 'executorUserId' | 'context'>>(db: Queryable, runs: T[]): Promise<(T & { payer: RunPayer })[]> {
  const payers = runs.map((r) => resolveRunPayer(r));
  const names = await userNames(
    db,
    payers.map((p) => p.userId),
  );
  return runs.map((r, i) => ({ ...r, payer: { ...payers[i]!, name: names.get(payers[i]!.userId) ?? null } }));
}

export type RunProjectFilter = Id | 'none';

export async function listRuns(
  db: Queryable,
  filter: { agentId?: Id; orgId?: Id; actingUserId?: Id; projectId?: RunProjectFilter; limit?: number; before?: IsoDate; includeOwnerCommands?: boolean },
): Promise<AgentRunDetails[]> {
  const rows = await db<RunRow[]>`
    SELECT ${db.unsafe(RUN_COLS)} FROM agent_runs WHERE true
    ${filter.includeOwnerCommands ? db`` : db`AND NOT (context ? 'ownerCommand')`}
    ${filter.projectId === 'none' ? db`AND project_id IS NULL` : filter.projectId ? db`AND project_id = ${filter.projectId}` : db``}
    ${filter.agentId ? db`AND agent_id = ${filter.agentId}` : db``}
    ${filter.orgId ? db`AND org_id = ${filter.orgId}` : db``}
    ${filter.actingUserId ? db`AND acting_user_id = ${filter.actingUserId}` : db``}
    ${filter.before ? db`AND started_at < ${filter.before}` : db``}
    ORDER BY started_at DESC LIMIT ${Math.min(filter.limit ?? 30, 200)}`;
  return rows.map(toRun);
}

export async function findConversationSession(db: Queryable, agentId: Id, userId: Id, key: string, provider: string, runner?: string): Promise<string | null> {
  const [row] = await db<{ providerSessionId: string | null }[]>`
    SELECT r.provider_session_id FROM agent_runs r JOIN agents a ON a.id = r.agent_id
    WHERE r.agent_id = ${agentId} AND r.acting_user_id = ${userId} AND r.context ? 'conversationKey' AND r.context ->> 'conversationKey' = ${key}
      AND r.provider = ${provider}
      ${runner ? db`AND r.runner = ${runner}` : db``}
      AND r.provider_session_id IS NOT NULL AND (a.session_reset_at IS NULL OR r.started_at > a.session_reset_at)
    ORDER BY r.started_at DESC LIMIT 1`;
  return row?.providerSessionId ?? null;
}

export async function findRunSession(db: Queryable, runId: Id, input: { agentId: Id; executorId: Id; provider: string; runner?: string }): Promise<string | null> {
  const [row] = await db<{ providerSessionId: string | null }[]>`
    SELECT r.provider_session_id FROM agent_runs r JOIN agents a ON a.id = r.agent_id
    WHERE r.id = ${runId} AND r.agent_id = ${input.agentId} AND coalesce(r.executor_user_id, r.acting_user_id) = ${input.executorId}
      AND r.provider = ${input.provider}
      ${input.runner ? db`AND r.runner = ${input.runner}` : db``}
      AND r.provider_session_id IS NOT NULL AND (a.session_reset_at IS NULL OR r.started_at > a.session_reset_at)`;
  return row?.providerSessionId ?? null;
}

export async function codeAuthorsOfTask(db: Queryable, taskId: Id): Promise<AuthorModel[]> {
  const rows = await db<{ provider: string; model: string | null; at: IsoDate }[]>`
    SELECT r.provider, r.model, max(v.created_at) AS at
    FROM agent_result_versions v
    JOIN agent_result_reviews rv ON rv.id = v.review_id
    JOIN agent_runs r ON r.id = v.run_id
    WHERE rv.task_id = ${taskId}
    GROUP BY r.provider, r.model
    ORDER BY at DESC
    LIMIT 20`;
  return rows.map((r) => ({ provider: r.provider, model: r.model }));
}

export async function activeRunsOf(db: Queryable, agentId: Id, channelId?: Id | null): Promise<{ id: Id; channelId: Id | null }[]> {
  return db<{ id: Id; channelId: Id | null }[]>`
    SELECT id, context ->> 'channelId' AS channel_id FROM agent_runs
    WHERE agent_id = ${agentId} AND status IN (${runStatusLiterals(db, ACTIVE_RUN_STATUSES)})
    ORDER BY (context ->> 'channelId') IS NOT DISTINCT FROM ${channelId ?? null} DESC, started_at DESC`;
}

export async function listActiveRunsOfPayer(db: Queryable, input: { orgId: Id; userId: Id; limit?: number }): Promise<(AgentRunDetails & { repoName: string | null })[]> {
  const rows = await db<(RunRow & { repoName: string | null })[]>`
    SELECT ${db.unsafe(RUN_COLS.replace(/(^|,\s*)(\w+)/g, '$1r.$2'))}, pr.name AS repo_name
    FROM agent_runs r LEFT JOIN project_repos pr ON pr.id = r.repo_id
    WHERE r.org_id = ${input.orgId} AND coalesce(r.executor_user_id, r.acting_user_id) = ${input.userId}
      AND r.status IN (${runStatusLiterals(db, ACTIVE_RUN_STATUSES)})
      AND NOT (r.context ? 'ownerCommand')
    ORDER BY r.started_at DESC LIMIT ${Math.min(input.limit ?? 50, 100)}`;
  return rows.map((row) => ({ ...toRun(row), repoName: row.repoName }));
}

export async function activeRunStatuses(db: Queryable, agentId: Id): Promise<RunStatus[]> {
  const rows = await db<{ status: RunStatus }[]>`SELECT status FROM agent_runs WHERE agent_id = ${agentId} AND status IN (${runStatusLiterals(db, ACTIVE_RUN_STATUSES)})`;
  return rows.map((r) => r.status);
}

export async function insertRunEvent(db: Queryable, runId: Id, seq: number, event: AgentRunEvent): Promise<void> {
  await db`INSERT INTO agent_run_events (run_id, seq, type, data) VALUES (${runId}, ${seq}, ${event.type}, ${db.json(event as never)})`;
}

export async function getRuns(db: Queryable, runIds: Id[]): Promise<AgentRunDetails[]> {
  if (!runIds.length) return [];
  const rows = await db<RunRow[]>`SELECT ${db.unsafe(RUN_COLS)} FROM agent_runs WHERE id = ANY(${runIds}::uuid[])`;
  return rows.map(toRun);
}

export async function listSummaryEvents(db: Queryable, runIds: Id[]): Promise<Map<Id, PersistedRunEvent[]>> {
  const out = new Map<Id, PersistedRunEvent[]>();
  if (!runIds.length) return out;
  const rows = await db<(PersistedRunEvent & { runId: Id })[]>`
    SELECT run_id, seq, type, created_at,
      CASE WHEN type = 'tool_result' AND length(data ->> 'output') > 4000
        THEN jsonb_set(data, '{output}', to_jsonb(left(data ->> 'output', 2000) || E'\\n…\\n' || right(data ->> 'output', 2000)))
        ELSE data END AS data
    FROM agent_run_events
    WHERE run_id = ANY(${runIds}::uuid[]) AND type IN ('tool_use', 'tool_result', 'approval_request', 'approval_auto', 'status', 'error', 'message', 'guard', 'done')
    ORDER BY run_id, seq`;
  for (const { runId, ...e } of rows) {
    const list = out.get(runId);
    if (list) list.push(e);
    else out.set(runId, [e]);
  }
  return out;
}

export async function listRunEvents(db: Queryable, runId: Id, afterSeq = -1): Promise<PersistedRunEvent[]> {
  return db<PersistedRunEvent[]>`SELECT seq, type, data, created_at FROM agent_run_events WHERE run_id = ${runId} AND seq > ${afterSeq} ORDER BY seq`;
}

export async function recoverRestartedRuns(db: Db, keep: Id[] = []): Promise<{ failed: number; pauseIds: Id[] }> {
  return db.begin(async (tx) => {
    const pauses = await tx<{ id: Id; runId: Id }[]>`
      WITH paused AS (
        UPDATE agent_runs SET status = 'blocked'
        WHERE status IN ('running', 'blocked') AND NOT (id = ANY(${keep}::uuid[])) AND NOT (context ? 'workflowRunId')
        RETURNING id, org_id, agent_id, acting_user_id, executor_user_id
      )
      INSERT INTO agent_run_pauses (run_id, org_id, agent_id, payer_id, acting_user_id, window_id, window_label, used_percent, resets_at, reason)
      SELECT id, org_id, agent_id, coalesce(executor_user_id, acting_user_id), acting_user_id, 'restart', 'Restart', 0, NULL, 'restart' FROM paused
      ON CONFLICT DO NOTHING
      RETURNING id, run_id`;
    await tx`UPDATE agent_approvals SET status = 'cancelled', decided_at = now() WHERE status = 'pending' AND NOT (run_id = ANY(${keep}::uuid[]))`;
    keep = [...keep, ...pauses.map((p) => p.runId)];
    const runs = await tx<{ id: Id; agentId: Id }[]>`
      UPDATE agent_runs SET status = 'failed', error = 'Run interrupted by a server restart', finished_at = now()
      WHERE status IN (${runStatusLiterals(tx, DISPATCHED_RUN_STATUSES)}) AND NOT (id = ANY(${keep}::uuid[])) RETURNING id, agent_id`;
    await tx`
      UPDATE agents a SET status = 'done', status_reason = 'interrupted', turn = turn + 1
      WHERE a.status IN ('working', 'blocked')
        AND NOT EXISTS (SELECT 1 FROM agent_runs r WHERE r.agent_id = a.id AND r.id = ANY(${keep}::uuid[]))`;
    return { failed: runs.length, pauseIds: pauses.map((p) => p.id) };
  });
}

export async function insertApproval(
  db: Queryable,
  input: Pick<AgentApproval, 'runId' | 'agentId' | 'orgId' | 'actingUserId' | 'kind' | 'title' | 'detail' | 'tool' | 'input'> & { externalId?: string | null; stopRule?: StopRuleRef | null },
): Promise<AgentApproval> {
  const [row] = await db<AgentApproval[]>`
    INSERT INTO agent_approvals (run_id, agent_id, org_id, acting_user_id, kind, title, detail, tool, input, external_id, stop_rule)
    VALUES (${input.runId}, ${input.agentId}, ${input.orgId}, ${input.actingUserId}, ${input.kind}, ${input.title}, ${input.detail},
            ${input.tool}, ${input.input === undefined ? null : db.json(input.input as never)}, ${input.externalId ?? null},
            ${input.stopRule ? db.json(input.stopRule as never) : null})
    RETURNING *`;
  return row!;
}

export async function getApproval(db: Queryable, id: Id): Promise<AgentApproval | null> {
  const [row] = await db<AgentApproval[]>`SELECT * FROM agent_approvals WHERE id = ${id}`;
  return row ?? null;
}

export async function decideApprovalRow(db: Queryable, id: Id, input: { status: ApprovalStatus; decidedBy: Id | null; comment: string | null }): Promise<AgentApproval | null> {
  const [row] = await db<AgentApproval[]>`
    UPDATE agent_approvals SET status = ${input.status}, decided_by = ${input.decidedBy}, comment = ${input.comment}, decided_at = now()
    WHERE id = ${id} AND status = 'pending' RETURNING *`;
  return row ?? null;
}

export async function listChannelApprovals(db: Queryable, filter: { orgId: Id; channelId: Id; limit?: number }): Promise<AgentApproval[]> {
  const rows = await db<(AgentApproval & { chatThreadId: Id | null; chatMessageId: Id | null; chatConversationId: Id | null })[]>`
    SELECT ap.*, r.context ->> 'threadId' AS chat_thread_id, r.context ->> 'chatMessageId' AS chat_message_id,
           r.context ->> 'conversationId' AS chat_conversation_id
    FROM agent_approvals ap JOIN agent_runs r ON r.id = ap.run_id
    WHERE ap.org_id = ${filter.orgId} AND r.context ->> 'channelId' = ${filter.channelId} AND ap.rule_id IS NULL AND ap.autonomy_level IS NULL
    ORDER BY ap.created_at DESC LIMIT ${filter.limit ?? 100}`;
  return rows.map(({ chatThreadId, chatMessageId, chatConversationId, ...a }) => ({
    ...a,
    chat: { channelId: filter.channelId, threadId: chatThreadId, triggerMessageId: chatMessageId, conversationId: chatConversationId },
  }));
}

export async function listApprovals(db: Queryable, filter: { orgId: Id; actingUserId?: Id; runId?: Id; status?: ApprovalStatus }): Promise<AgentApproval[]> {
  return db<AgentApproval[]>`
    SELECT * FROM agent_approvals WHERE org_id = ${filter.orgId}
    ${filter.actingUserId ? db`AND acting_user_id = ${filter.actingUserId}` : db``}
    ${filter.runId ? db`AND run_id = ${filter.runId}` : db``}
    ${filter.status ? db`AND status = ${filter.status}` : db``}
    ORDER BY created_at DESC LIMIT 100`;
}
