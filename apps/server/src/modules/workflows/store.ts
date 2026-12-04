import type {
  Actor,
  DecideAndReportSettings,
  GateRuleSet,
  Id,
  JsonObject,
  RunProvenance,
  WorkflowDefinition,
  WorkflowGraph,
  WorkflowLongFlowDefault,
  WorkflowRun,
  WorkflowRunLongFlow,
  WorkflowRunRevision,
  WorkflowRunRevisionRef,
  WorkflowStep,
  WorkflowStepStatus,
} from '@hive/contracts';
import { runDeviceHold } from '@hive/contracts';
import { parseRunLongFlow, parseStoredSettings } from './long-flow.ts';
import type { AgentOpinion, ChecklistItem, GateCard, GateRuleLevels } from './gate-rules.ts';
import type { Queryable } from '../../sdk.ts';
import { slugify } from '../../sdk.ts';
import type {
  ApprovalDecisionEntry,
  CiTarget,
  EdgeStateMap,
  RunRow,
  StepRow,
  WorkflowApproval,
  WorkflowArtifact,
  WorkflowRunView,
  WorkflowStepReview,
  WorkflowVersionInfo,
  WorkflowVersionSnapshot,
} from './types.ts';

/** Data access for the workflows module. Every function takes a Queryable (pool or transaction). */

const j = (db: Queryable, v: unknown) => db.json(v as never);

// ---------------------------------------------------------------------------------------------
// definitions
// ---------------------------------------------------------------------------------------------

interface DefinitionRow extends Omit<WorkflowDefinition, 'longFlow' | 'runWhere'> {
  /** PLQ-574 (D60, b2): "Where to run" for automatic starts (null = any device of the author) */
  runWhere: string | null;
  sourceRef: string | null;
  archivedAt: string | null;
  /** PLQ-561 (D57): the workflow's "Decide and report" default */
  longFlow: unknown;
  longFlowSetBy: Id | null;
  longFlowSetAt: string | null;
}

export type DefinitionView = WorkflowDefinition & { sourceRef: string | null; archivedAt: string | null };

function toDefinition(row: DefinitionRow): DefinitionView {
  return {
    id: row.id,
    orgId: row.orgId,
    projectId: row.projectId,
    slug: row.slug,
    name: row.name,
    description: row.description,
    version: row.version,
    graph: row.graph,
    source: row.source,
    createdBy: row.createdBy,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    sourceRef: row.sourceRef,
    archivedAt: row.archivedAt,
    longFlow: longFlowDefaultOf(row),
    runWhere: row.runWhere ?? null,
  };
}

function longFlowDefaultOf(row: DefinitionRow): WorkflowLongFlowDefault | null {
  const settings = parseStoredSettings(row.longFlow);
  if (!settings) return null;
  return { settings, setBy: row.longFlowSetBy, setAt: row.longFlowSetAt ? new Date(row.longFlowSetAt).toISOString() : new Date(0).toISOString() };
}

/** PLQ-561 (D57): set (settings) or clear (null) a workflow's "Decide and report" default. */
export async function setDefinitionLongFlow(db: Queryable, id: Id, settings: DecideAndReportSettings | null, userId: Id): Promise<DefinitionView | null> {
  const [row] = settings
    ? await db<DefinitionRow[]>`
        UPDATE workflows SET long_flow = ${j(db, settings)}, long_flow_set_by = ${userId}, long_flow_set_at = now()
        WHERE id = ${id} RETURNING *`
    : await db<DefinitionRow[]>`
        UPDATE workflows SET long_flow = NULL, long_flow_set_by = NULL, long_flow_set_at = NULL
        WHERE id = ${id} RETURNING *`;
  return row ? toDefinition(row) : null;
}

/** PLQ-574 (D60, b2): set a workflow's "Where to run" (null = any online device of the author). */
export async function setDefinitionRunWhere(db: Queryable, id: Id, runWhere: string | null): Promise<DefinitionView | null> {
  const [row] = await db<DefinitionRow[]>`UPDATE workflows SET run_where = ${runWhere} WHERE id = ${id} RETURNING *`;
  return row ? toDefinition(row) : null;
}

/**
 * PLQ-574 (D60, a1): runs whose latest step of a node is parked without a runner
 * (`meta.runnerHold`), optionally only those whose payer is `payerId` in `orgId`.
 */
export async function runnerHeldSteps(db: Queryable, opts: { orgId?: Id; payerId?: Id } = {}): Promise<{ runId: Id; orgId: Id; actingUserId: Id | null; stepId: Id; nodeId: string; hold: unknown }[]> {
  return db<{ runId: Id; orgId: Id; actingUserId: Id | null; stepId: Id; nodeId: string; hold: unknown }[]>`
    SELECT r.id AS run_id, r.org_id, r.acting_user_id, s.id AS step_id, s.node_id, s.meta->'runnerHold' AS hold
    FROM workflow_steps s JOIN workflow_runs r ON r.id = s.run_id
    WHERE s.status = 'blocked' AND s.meta ? 'runnerHold' AND r.status NOT IN ('succeeded', 'failed', 'cancelled')
      ${opts.orgId ? db`AND r.org_id = ${opts.orgId}` : db``}
      ${opts.payerId ? db`AND r.acting_user_id = ${opts.payerId}` : db``}
      AND s.attempt = (SELECT max(attempt) FROM workflow_steps x WHERE x.run_id = s.run_id AND x.node_id = s.node_id)
    ORDER BY r.started_at`;
}

/**
 * PLQ-574 (D60, b2): a waiting run of this workflow started by the same schedule (provenance kind
 * `schedule`, same source) whose step waits for a runner: a newer occurrence folds into it.
 */
export async function scheduleRunWaitingForRunner(db: Queryable, workflowId: Id, sourceId: string | null): Promise<{ runId: Id; stepId: Id; meta: JsonObject } | null> {
  const [row] = await db<{ runId: Id; stepId: Id; meta: JsonObject }[]>`
    SELECT r.id AS run_id, s.id AS step_id, s.meta
    FROM workflow_runs r JOIN workflow_steps s ON s.run_id = r.id
    WHERE r.workflow_id = ${workflowId} AND r.status NOT IN ('succeeded', 'failed', 'cancelled')
      AND r.provenance->>'kind' = 'schedule' AND coalesce(r.provenance->>'sourceId', '') = ${sourceId ?? ''}
      AND s.status = 'blocked' AND s.meta->'runnerHold'->>'state' = 'waiting'
    ORDER BY r.started_at LIMIT 1`;
  return row ?? null;
}

export async function listDefinitions(db: Queryable, orgId: Id, opts: { projectId?: Id | null; includeArchived?: boolean } = {}): Promise<DefinitionView[]> {
  const rows = await db<DefinitionRow[]>`
    SELECT * FROM workflows
    WHERE org_id = ${orgId}
      ${opts.includeArchived ? db`` : db`AND archived_at IS NULL`}
      ${opts.projectId ? db`AND (project_id = ${opts.projectId} OR project_id IS NULL)` : db``}
    ORDER BY lower(name)`;
  return rows.map(toDefinition);
}

export async function getDefinition(db: Queryable, id: Id): Promise<DefinitionView | null> {
  const [row] = await db<DefinitionRow[]>`SELECT * FROM workflows WHERE id = ${id}`;
  return row ? toDefinition(row) : null;
}

export async function getDefinitionBySlug(db: Queryable, orgId: Id, slug: string): Promise<DefinitionView | null> {
  const [row] = await db<DefinitionRow[]>`SELECT * FROM workflows WHERE org_id = ${orgId} AND slug = ${slug}`;
  return row ? toDefinition(row) : null;
}

export async function getDefinitionBySourceRef(db: Queryable, orgId: Id, slug: string): Promise<DefinitionView | null> {
  const [row] = await db<DefinitionRow[]>`
    SELECT * FROM workflows WHERE org_id = ${orgId} AND source = 'marketplace' AND split_part(source_ref, '@', 1) = ${slug}
    ORDER BY created_at LIMIT 1`;
  return row ? toDefinition(row) : null;
}

async function uniqueSlug(db: Queryable, orgId: Id, base: string): Promise<string> {
  const root = slugify(base);
  const rows = await db<{ slug: string }[]>`SELECT slug FROM workflows WHERE org_id = ${orgId} AND (slug = ${root} OR slug LIKE ${`${root}-%`})`;
  const taken = new Set(rows.map((r) => r.slug));
  if (!taken.has(root)) return root;
  for (let i = 2; ; i++) if (!taken.has(`${root}-${i}`)) return `${root}-${i}`;
}

export async function createDefinition(
  db: Queryable,
  input: {
    orgId: Id;
    projectId: Id | null;
    name: string;
    description: string;
    graph: WorkflowGraph;
    source: 'marketplace' | 'custom';
    sourceRef?: string | null;
    slug?: string;
    createdBy: Id | null;
  },
): Promise<DefinitionView> {
  const slug = await uniqueSlug(db, input.orgId, input.slug ?? input.name);
  const [row] = await db<DefinitionRow[]>`
    INSERT INTO workflows (org_id, project_id, slug, name, description, version, graph, source, source_ref, created_by)
    VALUES (${input.orgId}, ${input.projectId}, ${slug}, ${input.name}, ${input.description}, 1, ${j(db, input.graph)},
            ${input.source}, ${input.sourceRef ?? null}, ${input.createdBy})
    RETURNING *`;
  await db`
    INSERT INTO workflow_versions (workflow_id, version, graph, name, note, created_by)
    VALUES (${row!.id}, 1, ${j(db, input.graph)}, ${input.name}, ${input.sourceRef ? `From the marketplace: ${input.sourceRef}` : 'Created'}, ${input.createdBy})`;
  return toDefinition(row!);
}

function sameGraph(a: WorkflowGraph, b: WorkflowGraph): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

/** Update metadata; a changed graph creates a new immutable version. */
export async function updateDefinition(
  db: Queryable,
  id: Id,
  patch: { name?: string; description?: string; projectId?: Id | null; graph?: WorkflowGraph; note?: string; sourceRef?: string | null },
  userId: Id | null,
): Promise<DefinitionView> {
  const [current] = await db<DefinitionRow[]>`SELECT * FROM workflows WHERE id = ${id} FOR UPDATE`;
  if (!current) throw new Error('workflow not found');
  const graphChanged = patch.graph !== undefined && !sameGraph(patch.graph, current.graph);
  const version = graphChanged ? current.version + 1 : current.version;
  const name = patch.name ?? current.name;
  const [row] = await db<DefinitionRow[]>`
    UPDATE workflows SET
      name = ${name},
      description = ${patch.description ?? current.description},
      project_id = ${patch.projectId !== undefined ? patch.projectId : current.projectId},
      graph = ${j(db, graphChanged ? patch.graph : current.graph)},
      version = ${version},
      source_ref = ${patch.sourceRef !== undefined ? patch.sourceRef : current.sourceRef}
    WHERE id = ${id}
    RETURNING *`;
  if (graphChanged) {
    await db`
      INSERT INTO workflow_versions (workflow_id, version, graph, name, note, created_by)
      VALUES (${id}, ${version}, ${j(db, patch.graph)}, ${name}, ${patch.note ?? ''}, ${userId})`;
  }
  return toDefinition(row!);
}

export async function setArchived(db: Queryable, id: Id, archived: boolean): Promise<DefinitionView | null> {
  const [row] = await db<DefinitionRow[]>`
    UPDATE workflows SET archived_at = ${archived ? db`now()` : null} WHERE id = ${id} RETURNING *`;
  return row ? toDefinition(row) : null;
}

export async function listVersions(db: Queryable, workflowId: Id): Promise<WorkflowVersionInfo[]> {
  return db<WorkflowVersionInfo[]>`
    SELECT version, name, note, created_by, created_at FROM workflow_versions
    WHERE workflow_id = ${workflowId} ORDER BY version DESC`;
}

export async function getVersion(db: Queryable, workflowId: Id, version: number): Promise<WorkflowVersionSnapshot | null> {
  const [row] = await db<WorkflowVersionSnapshot[]>`
    SELECT workflow_id, version, graph, name, note, created_by, created_at FROM workflow_versions
    WHERE workflow_id = ${workflowId} AND version = ${version}`;
  return row ?? null;
}

// ---------------------------------------------------------------------------------------------
// runs & steps
// ---------------------------------------------------------------------------------------------

export function actorOf(kind: Actor['kind'], id: Id | null): Actor {
  if (kind === 'system' || !id) return { kind: 'system' };
  return { kind, id };
}

export async function insertRun(
  db: Queryable,
  input: {
    workflowId: Id;
    workflowVersion: number;
    orgId: Id;
    projectId: Id | null;
    taskId: Id | null;
    context: JsonObject;
    startedBy: Actor;
    actingUserId: Id | null;
    idempotencyKey?: string | null;
    provenance?: RunProvenance | null;
    longFlow?: WorkflowRunLongFlow | null;
    /** PLQ-561 part 6: a revision run (its copied edge states, the run it revises, its flow) */
    edges?: EdgeStateMap;
    revision?: { of: Id; fromNode: string; flowId: Id; info: WorkflowRunRevision } | null;
  },
): Promise<RunRow | null> {
  // with a key: a concurrent start with the same key loses the race and gets null (→ existing run)
  const rev = input.revision ?? null;
  const [row] = await db<RunRow[]>`
    INSERT INTO workflow_runs (workflow_id, workflow_version, org_id, project_id, task_id, status, context, state,
                               started_by_kind, started_by_id, acting_user_id, idempotency_key, provenance, long_flow,
                               revision_of, from_node, flow_id, revision)
    VALUES (${input.workflowId}, ${input.workflowVersion}, ${input.orgId}, ${input.projectId}, ${input.taskId}, 'running',
            ${j(db, input.context)}, ${j(db, { edges: input.edges ?? {} })}, ${input.startedBy.kind}, ${input.startedBy.id ?? null}, ${input.actingUserId},
            ${input.idempotencyKey ?? null}, ${input.provenance ? j(db, input.provenance) : null}, ${input.longFlow ? j(db, input.longFlow) : null},
            ${rev?.of ?? null}, ${rev?.fromNode ?? null}, ${rev?.flowId ?? null}, ${rev ? j(db, rev.info) : null})
    ON CONFLICT (org_id, idempotency_key) WHERE idempotency_key IS NOT NULL DO NOTHING
    RETURNING *`;
  return row ?? null;
}

export async function getRunByIdempotencyKey(db: Queryable, orgId: Id, key: string): Promise<RunRow | null> {
  const [row] = await db<RunRow[]>`SELECT * FROM workflow_runs WHERE org_id = ${orgId} AND idempotency_key = ${key}`;
  return row ?? null;
}

export async function getRunRow(db: Queryable, id: Id, opts: { forUpdate?: boolean } = {}): Promise<RunRow | null> {
  const [row] = opts.forUpdate ? await db<RunRow[]>`SELECT * FROM workflow_runs WHERE id = ${id} FOR UPDATE` : await db<RunRow[]>`SELECT * FROM workflow_runs WHERE id = ${id}`;
  return row ?? null;
}

export async function updateRun(
  db: Queryable,
  id: Id,
  patch: { status?: WorkflowRun['status']; edges?: EdgeStateMap; context?: JsonObject; error?: string | null; finished?: boolean | null },
): Promise<RunRow> {
  const [row] = await db<RunRow[]>`
    UPDATE workflow_runs SET
      status = coalesce(${patch.status ?? null}, status),
      state = ${patch.edges ? db`jsonb_set(state, '{edges}', ${j(db, patch.edges)})` : db`state`},
      context = ${patch.context ? j(db, patch.context) : db`context`},
      error = ${patch.error !== undefined ? db`${patch.error}` : db`error`},
      finished_at = ${patch.finished === true ? db`now()` : patch.finished === null ? null : db`finished_at`}
    WHERE id = ${id}
    RETURNING *`;
  return row!;
}

/**
 * PLQ-608 (D66, PLQ-604 c1): who takes part in a workflow run. Only participants read the run page
 * (context, step input / output / log, artifacts, gate comments) and subscribe to the live topic
 * `workflow.run:<id>`; everyone else in the org (admins included, d1) sees that the run exists and
 * its status. Admins also see the run's error.
 *
 * A participant is:
 * - the person who started the run, or the person whose account its agent steps use (`acting_user_id`);
 * - the workflow's author (`workflows.created_by`);
 * - a person with a gate role on the run: an approver or decider of one of its gates (stored when
 *   the gate opened, or named now by the gate's rules) or anyone who decided one. The admin
 *   override (an admin may decide any gate) is not a gate role;
 * - a step executor: the executor of a handed-off step, the payer of a step, the assignee of a
 *   human task step (stored `assigneeId`, or the task's current assignee), or whoever completed
 *   a step by hand.
 */
export function participantSql(db: Queryable, userId: Id) {
  return db`(
    (r.started_by_kind = 'user' AND r.started_by_id = ${userId}::uuid)
    OR r.acting_user_id = ${userId}::uuid
    OR EXISTS (SELECT 1 FROM workflows pw WHERE pw.id = r.workflow_id AND pw.created_by = ${userId}::uuid)
    OR EXISTS (
      SELECT 1 FROM workflow_approvals pa
      WHERE pa.run_id = r.id
        AND (${userId}::uuid = ANY(pa.approver_ids) OR ${userId}::uuid = ANY(pa.decider_ids) OR pa.decided_by = ${userId}::uuid
             OR EXISTS (SELECT 1 FROM jsonb_array_elements(CASE WHEN jsonb_typeof(pa.decisions) = 'array' THEN pa.decisions ELSE '[]'::jsonb END) pd
                        WHERE pd ->> 'userId' = ${userId}::text)))
    OR EXISTS (
      SELECT 1 FROM jsonb_each(CASE WHEN jsonb_typeof(r.context -> 'stepExecutors') = 'object' THEN r.context -> 'stepExecutors' ELSE '{}'::jsonb END) pe
      WHERE pe.value ->> 'executorUserId' = ${userId}::text)
    OR EXISTS (
      SELECT 1 FROM workflow_steps ps
      WHERE ps.run_id = r.id
        AND (ps.meta ->> 'assigneeId' = ${userId}::text OR ps.meta ->> 'payerId' = ${userId}::text OR ps.output ->> 'completedBy' = ${userId}::text))
  )`;
}

/**
 * `projectId: null` = runs without a project. `participant`: whether `viewerId` takes part in the
 * run (`participantSql`; without a viewer: false).
 */
export async function listRunRows(
  db: Queryable,
  input: { orgId: Id; workflowId?: Id; taskId?: Id; status?: string; statuses?: string[]; projectId?: Id | null; limit?: number; before?: string; viewerId?: Id },
): Promise<(RunRow & { workflowName: string; participant: boolean })[]> {
  return db<(RunRow & { workflowName: string; participant: boolean })[]>`
    SELECT r.*, w.name AS workflow_name, ${input.viewerId ? participantSql(db, input.viewerId) : db`false`} AS participant
    FROM workflow_runs r JOIN workflows w ON w.id = r.workflow_id
    WHERE r.org_id = ${input.orgId}
      ${input.workflowId ? db`AND r.workflow_id = ${input.workflowId}` : db``}
      ${input.taskId ? db`AND r.task_id = ${input.taskId}` : db``}
      ${input.projectId ? db`AND r.project_id = ${input.projectId}` : input.projectId === null ? db`AND r.project_id IS NULL` : db``}
      ${input.status ? db`AND r.status = ${input.status}` : db``}
      ${input.statuses ? db`AND r.status IN ${db(input.statuses)}` : db``}
      ${input.before ? db`AND r.started_at < ${input.before}` : db``}
    ORDER BY r.started_at DESC
    LIMIT ${Math.min(Math.max(input.limit ?? 50, 1), 200)}`;
}

/** Artifact saved by a step attempt with this idempotency key (recovery check of hive.save_artifact). */
export async function findArtifactByStepKey(db: Queryable, runId: Id, key: string, name: string): Promise<WorkflowArtifact | null> {
  const [row] = await db<ArtifactRow[]>`
    SELECT a.* FROM workflow_artifacts a JOIN workflow_steps s ON s.id = a.step_id
    WHERE a.run_id = ${runId} AND s.idempotency_key = ${key} AND a.name = ${name}
    ORDER BY a.created_at DESC LIMIT 1`;
  return row ? toArtifact(row) : null;
}

/**
 * PLQ-561 (D57 answer a): "plan first" is one stop at the start of the flow. The first agent step
 * run of a decide-and-report workflow run claims it (atomically); every later one gets false.
 */
export async function claimPlanStop(db: Queryable, runId: Id): Promise<boolean> {
  const rows = await db<{ id: Id }[]>`
    UPDATE workflow_runs SET long_flow = long_flow || '{"planStopClaimed": true}'::jsonb
    WHERE id = ${runId} AND long_flow IS NOT NULL AND coalesce((long_flow->>'planStopClaimed')::boolean, false) = false
    RETURNING id`;
  return rows.length > 0;
}

export async function activeRunIds(db: Queryable): Promise<Id[]> {
  const rows = await db<{ id: Id }[]>`SELECT id FROM workflow_runs WHERE status IN ('pending', 'running', 'blocked') ORDER BY started_at`;
  return rows.map((r) => r.id);
}

export async function insertSteps(
  db: Queryable,
  runId: Id,
  steps: { nodeId: string; nodeKind: string; attempt: number; status?: WorkflowStepStatus; log?: string; idempotencyKey?: string | null }[],
): Promise<StepRow[]> {
  if (steps.length === 0) return [];
  const rows = steps.map((s) => ({
    runId,
    nodeId: s.nodeId,
    nodeKind: s.nodeKind,
    attempt: s.attempt,
    status: s.status ?? 'pending',
    log: s.log ?? '',
    idempotencyKey: s.idempotencyKey ?? null,
  }));
  return db<StepRow[]>`INSERT INTO workflow_steps ${db(rows, 'runId', 'nodeId', 'nodeKind', 'attempt', 'status', 'log', 'idempotencyKey')} RETURNING *`;
}

/**
 * PLQ-561 part 6: copy a settled step of the original run into a revision run (status, input,
 * output, log, times), noting where it came from. The copy gets no idempotency key: it never runs.
 */
export async function copyStep(db: Queryable, runId: Id, source: StepRow, note: string): Promise<StepRow> {
  const [row] = await db<StepRow[]>`
    INSERT INTO workflow_steps (run_id, node_id, node_kind, attempt, status, input, output, log, error, meta, started_at, finished_at)
    SELECT ${runId}, node_id, node_kind, attempt, status, input, output, log || ${note}, error,
           meta || ${j(db, { copiedFrom: { runId: source.runId, stepId: source.id } })}, started_at, finished_at
    FROM workflow_steps WHERE id = ${source.id}
    RETURNING *`;
  return row!;
}

/** PLQ-561 part 6: the decided gate of a copied approval step comes along (templates read `approvals.*`). */
export async function copyDecidedApproval(db: Queryable, fromStepId: Id, runId: Id, stepId: Id): Promise<void> {
  await db`
    INSERT INTO workflow_approvals (run_id, step_id, org_id, node_id, title, criteria, approver_ids, mode, min_approvals, required_artifacts,
                                    status, decisions, decided_by, comment, created_at, decided_at, rule_levels, checklist, agent_opinions, card, ci_target, decider_ids)
    SELECT ${runId}, ${stepId}, org_id, node_id, title, criteria, approver_ids, mode, min_approvals, required_artifacts,
           status, decisions, decided_by, comment, created_at, decided_at, rule_levels, checklist, agent_opinions, card, ci_target, decider_ids
    FROM workflow_approvals WHERE step_id = ${fromStepId} AND status IN ('approved', 'rejected')`;
}

/**
 * PLQ-561 part 6: artifacts of the copied steps (and the run's own, saved without a step) come
 * along by reference: the same knowledge document and content, a row of the revision run.
 */
export async function copyArtifacts(db: Queryable, fromRunId: Id, runId: Id, stepMap: ReadonlyMap<Id, Id>, skipNodes: ReadonlySet<string>): Promise<number> {
  let n = 0;
  for (const a of await db<ArtifactRow[]>`SELECT * FROM workflow_artifacts WHERE run_id = ${fromRunId} ORDER BY created_at`) {
    const stepId = a.stepId ? (stepMap.get(a.stepId) ?? null) : null;
    if (a.stepId ? !stepId : a.nodeId !== null && skipNodes.has(a.nodeId)) continue;
    await db`
      INSERT INTO workflow_artifacts (run_id, step_id, node_id, name, title, doc_id, body, created_by_kind, created_by_id, created_at)
      VALUES (${runId}, ${stepId}, ${a.nodeId}, ${a.name}, ${a.title}, ${a.docId}, ${a.body}, ${a.createdByKind}, ${a.createdById}, ${a.createdAt})`;
    n++;
  }
  return n;
}

/** PLQ-561 part 6: the runs of a flow that still run (the original, earlier revisions). */
export async function activeFlowRuns(db: Queryable, flowId: Id): Promise<RunRow[]> {
  return db<RunRow[]>`
    SELECT * FROM workflow_runs WHERE (id = ${flowId} OR flow_id = ${flowId}) AND status IN ('pending', 'running', 'blocked') ORDER BY started_at`;
}

/** PLQ-561 part 6: the runs that revise this one ("Revised in …"), oldest first. */
export async function listRevisions(db: Queryable, runId: Id): Promise<WorkflowRunRevisionRef[]> {
  return db<WorkflowRunRevisionRef[]>`
    SELECT id, from_node AS node_id, status, started_at FROM workflow_runs WHERE revision_of = ${runId} ORDER BY started_at`;
}

/** PLQ-578: the latest attempt of every node of these runs that is blocked or waits for a review, by run. */
export async function openStepsOfRuns(db: Queryable, runIds: Id[]): Promise<Map<Id, StepRow[]>> {
  const out = new Map<Id, StepRow[]>();
  if (!runIds.length) return out;
  const rows = await db<StepRow[]>`
    SELECT * FROM (
      SELECT DISTINCT ON (run_id, node_id) * FROM workflow_steps WHERE run_id IN ${db(runIds)}
      ORDER BY run_id, node_id, attempt DESC
    ) latest WHERE status IN ('blocked', 'needs_review')`;
  for (const r of rows) out.set(r.runId, [...(out.get(r.runId) ?? []), r]);
  return out;
}

/** Latest attempt of every node of a run. */
export async function latestSteps(db: Queryable, runId: Id): Promise<StepRow[]> {
  return db<StepRow[]>`
    SELECT DISTINCT ON (node_id) * FROM workflow_steps WHERE run_id = ${runId}
    ORDER BY node_id, attempt DESC`;
}

export async function allSteps(db: Queryable, runId: Id): Promise<StepRow[]> {
  return db<StepRow[]>`SELECT * FROM workflow_steps WHERE run_id = ${runId} ORDER BY created_at, attempt`;
}

export async function getStep(db: Queryable, stepId: Id): Promise<StepRow | null> {
  const [row] = await db<StepRow[]>`SELECT * FROM workflow_steps WHERE id = ${stepId}`;
  return row ?? null;
}

export async function updateStep(
  db: Queryable,
  stepId: Id,
  patch: {
    status?: WorkflowStepStatus;
    input?: JsonObject;
    output?: JsonObject | null;
    appendLog?: string;
    error?: string | null;
    meta?: JsonObject;
    started?: boolean;
    finished?: boolean;
    /** set only when the step has no key yet (inherited keys win) */
    idempotencyKey?: string;
    review?: WorkflowStepReview | null;
  },
): Promise<StepRow> {
  const [row] = await db<StepRow[]>`
    UPDATE workflow_steps SET
      status = coalesce(${patch.status ?? null}, status),
      input = ${patch.input ? j(db, patch.input) : db`input`},
      output = ${patch.output !== undefined ? (patch.output === null ? null : j(db, patch.output)) : db`output`},
      log = ${patch.appendLog ? db`log || ${patch.appendLog}` : db`log`},
      error = ${patch.error !== undefined ? db`${patch.error}` : db`error`},
      meta = ${patch.meta ? db`meta || ${j(db, patch.meta)}` : db`meta`},
      started_at = ${patch.started ? db`now()` : db`started_at`},
      finished_at = ${patch.finished ? db`now()` : db`finished_at`},
      idempotency_key = ${patch.idempotencyKey ? db`coalesce(idempotency_key, ${patch.idempotencyKey})` : db`idempotency_key`},
      review = ${patch.review !== undefined ? (patch.review === null ? null : j(db, patch.review)) : db`review`}
    WHERE id = ${stepId}
    RETURNING *`;
  return row!;
}

export function toStep(row: StepRow): WorkflowStep & { nodeKind: string; meta: JsonObject } {
  return {
    id: row.id,
    runId: row.runId,
    nodeId: row.nodeId,
    nodeKind: row.nodeKind,
    status: row.status,
    attempt: row.attempt,
    input: row.input,
    output: row.output,
    log: row.log,
    error: row.error,
    meta: row.meta,
    startedAt: row.startedAt,
    finishedAt: row.finishedAt,
    idempotencyKey: row.idempotencyKey ?? null,
    review: row.review ?? null,
  };
}

/**
 * `holdSteps`: the steps `deviceHold` is computed from (default: `steps`); run lists pass no steps
 * but the open steps of their blocked runs (`openStepsOfRuns`).
 */
export function toRunView(row: RunRow, steps: StepRow[], workflowName: string, revisions: WorkflowRunRevisionRef[] = [], holdSteps: StepRow[] = steps): WorkflowRunView {
  return {
    id: row.id,
    workflowId: row.workflowId,
    workflowVersion: row.workflowVersion,
    orgId: row.orgId,
    projectId: row.projectId,
    taskId: row.taskId,
    status: row.status,
    context: row.context,
    startedBy: actorOf(row.startedByKind, row.startedById),
    startedAt: row.startedAt,
    finishedAt: row.finishedAt,
    steps: steps.map(toStep),
    error: row.error,
    workflowName,
    edgeStates: row.state?.edges ?? {},
    updatedAt: row.updatedAt,
    idempotencyKey: row.idempotencyKey ?? null,
    provenance: row.provenance ?? null,
    longFlow: runLongFlowOf(row),
    flowId: row.flowId ?? row.id,
    revisionOf: revisionOfRow(row),
    revisions,
    deviceHold: runDeviceHold(row.status, holdSteps),
  };
}

/** PLQ-561 part 6: the stored revision info of a run (null: not a revision) */
export function revisionOfRow(row: Pick<RunRow, 'revisionOf' | 'fromNode' | 'revision'>): WorkflowRunRevision | null {
  if (!row.revisionOf || !row.fromNode) return null;
  const info = (row.revision && typeof row.revision === 'object' ? row.revision : {}) as Partial<WorkflowRunRevision>;
  return {
    runId: row.revisionOf,
    nodeId: row.fromNode,
    key: typeof info.key === 'string' ? info.key : '',
    previousKey: typeof info.previousKey === 'string' ? info.previousKey : null,
    decisionId: typeof info.decisionId === 'string' ? info.decisionId : null,
    requestedBy: typeof info.requestedBy === 'string' ? info.requestedBy : '',
    comment: typeof info.comment === 'string' ? info.comment : null,
  };
}

/** the run's mode (null: `ask`), without internal flags */
export function runLongFlowOf(row: Pick<RunRow, 'longFlow'>): WorkflowRunLongFlow | null {
  const lf = parseRunLongFlow(row.longFlow);
  if (!lf) return null;
  return { settings: lf.settings, enabledBy: lf.enabledBy, via: lf.via, source: lf.source };
}

// ---------------------------------------------------------------------------------------------
// approvals
// ---------------------------------------------------------------------------------------------

export async function insertApproval(
  db: Queryable,
  input: {
    runId: Id;
    stepId: Id;
    orgId: Id;
    nodeId: string;
    title: string;
    criteria: string;
    approverIds: Id[];
    mode: 'any' | 'all';
    minApprovals?: number | null;
    requiredArtifacts: string[];
    ruleLevels?: GateRuleLevels | null;
    checklist?: ChecklistItem[];
    ciTarget?: CiTarget | null;
    deciderIds?: Id[];
  },
): Promise<WorkflowApproval> {
  const [row] = await db<WorkflowApproval[]>`
    INSERT INTO workflow_approvals (run_id, step_id, org_id, node_id, title, criteria, approver_ids, mode, min_approvals, required_artifacts,
                                    rule_levels, checklist, ci_target, decider_ids)
    VALUES (${input.runId}, ${input.stepId}, ${input.orgId}, ${input.nodeId}, ${input.title}, ${input.criteria},
            ${input.approverIds}::uuid[], ${input.mode}, ${input.minApprovals ?? null}, ${j(db, input.requiredArtifacts)},
            ${input.ruleLevels ? j(db, input.ruleLevels) : null}, ${j(db, input.checklist ?? [])}, ${input.ciTarget ? j(db, input.ciTarget) : null},
            ${input.deciderIds ?? []}::uuid[])
    RETURNING *`;
  return normalizeApproval(row!);
}

/** Defaults for gates opened before v3 (columns added later). */
function normalizeApproval<T extends WorkflowApproval>(row: T): T {
  return {
    ...row,
    ruleLevels: row.ruleLevels ?? null,
    checklist: row.checklist ?? [],
    agentOpinions: row.agentOpinions ?? [],
    card: row.card ?? null,
    ciTarget: row.ciTarget ?? null,
    deciderIds: row.deciderIds ?? [],
  };
}

export async function getApprovalForStep(db: Queryable, stepId: Id, opts: { forUpdate?: boolean } = {}): Promise<WorkflowApproval | null> {
  const [row] = opts.forUpdate
    ? await db<WorkflowApproval[]>`SELECT * FROM workflow_approvals WHERE step_id = ${stepId} FOR UPDATE`
    : await db<WorkflowApproval[]>`SELECT * FROM workflow_approvals WHERE step_id = ${stepId}`;
  return row ? normalizeApproval(row) : null;
}

export async function getApproval(db: Queryable, id: Id): Promise<WorkflowApproval | null> {
  const [row] = await db<WorkflowApproval[]>`SELECT * FROM workflow_approvals WHERE id = ${id}`;
  return row ? normalizeApproval(row) : null;
}

export async function updateApproval(
  db: Queryable,
  id: Id,
  patch: {
    status?: WorkflowApproval['status'];
    decisions?: ApprovalDecisionEntry[];
    decidedBy?: Id | null;
    comment?: string | null;
    decided?: boolean;
    checklist?: ChecklistItem[];
    agentOpinions?: AgentOpinion[];
    card?: GateCard;
  },
): Promise<WorkflowApproval> {
  const [row] = await db<WorkflowApproval[]>`
    UPDATE workflow_approvals SET
      status = coalesce(${patch.status ?? null}, status),
      decisions = ${patch.decisions ? j(db, patch.decisions) : db`decisions`},
      checklist = ${patch.checklist ? j(db, patch.checklist) : db`checklist`},
      agent_opinions = ${patch.agentOpinions ? j(db, patch.agentOpinions) : db`agent_opinions`},
      card = ${patch.card ? j(db, patch.card) : db`card`},
      decided_by = ${patch.decidedBy !== undefined ? patch.decidedBy : db`decided_by`},
      comment = ${patch.comment !== undefined ? patch.comment : db`comment`},
      decided_at = ${patch.decided ? db`now()` : db`decided_at`}
    WHERE id = ${id}
    RETURNING *`;
  return normalizeApproval(row!);
}

export async function cancelPendingApprovals(db: Queryable, runId: Id, stepIds?: Id[]): Promise<void> {
  await db`
    UPDATE workflow_approvals SET status = 'cancelled', decided_at = now()
    WHERE run_id = ${runId} AND status = 'pending' ${stepIds ? db`AND step_id IN ${db(stepIds.length ? stepIds : ['00000000-0000-0000-0000-000000000000'])}` : db``}`;
}

export async function listApprovals(db: Queryable, runId: Id): Promise<WorkflowApproval[]> {
  const rows = await db<WorkflowApproval[]>`SELECT * FROM workflow_approvals WHERE run_id = ${runId} ORDER BY created_at`;
  return rows.map(normalizeApproval);
}

export async function listPendingApprovals(
  db: Queryable,
  orgId: Id,
  opts: { userId?: Id; all?: boolean; taskId?: Id },
): Promise<(WorkflowApproval & { workflowName: string; workflowId: Id; taskId: Id | null; projectId: Id | null })[]> {
  const rows = await db<(WorkflowApproval & { workflowName: string; workflowId: Id; taskId: Id | null; projectId: Id | null })[]>`
    SELECT a.*, w.name AS workflow_name, w.id AS workflow_id, r.task_id, r.project_id
    FROM workflow_approvals a
    JOIN workflow_runs r ON r.id = a.run_id
    JOIN workflows w ON w.id = r.workflow_id
    WHERE a.org_id = ${orgId} AND a.status = 'pending'
      ${opts.all || !opts.userId ? db`` : db`AND (${opts.userId}::uuid = ANY(a.approver_ids) OR ${opts.userId}::uuid = ANY(a.decider_ids))`}
      ${opts.taskId ? db`AND r.task_id = ${opts.taskId}` : db``}
    ORDER BY a.created_at`;
  return rows.map(normalizeApproval);
}

/** Pending gates whose card has CI requirements (re-checked periodically). */
export async function listPendingCiApprovals(db: Queryable, limit = 200): Promise<{ id: Id; runId: Id; stepId: Id }[]> {
  return db<{ id: Id; runId: Id; stepId: Id }[]>`
    SELECT id, run_id, step_id FROM workflow_approvals
    WHERE status = 'pending' AND card IS NOT NULL AND card -> 'requirements' @> '[{"kind":"ci_check"}]'::jsonb
    ORDER BY created_at LIMIT ${limit}`;
}

// ---------------------------------------------------------------------------------------------
// gate rule defaults (org / project)
// ---------------------------------------------------------------------------------------------

export interface GateRulesRow {
  orgId: Id;
  projectId: Id | null;
  rules: GateRuleSet;
  updatedBy: Id | null;
  updatedAt: string;
}

export async function listGateRules(db: Queryable, orgId: Id): Promise<GateRulesRow[]> {
  return db<GateRulesRow[]>`
    SELECT org_id, project_id, rules, updated_by, updated_at FROM workflow_gate_rules WHERE org_id = ${orgId}
    ORDER BY project_id NULLS FIRST`;
}

export async function getGateRules(db: Queryable, orgId: Id, projectId: Id | null): Promise<GateRuleSet | null> {
  const [row] = projectId
    ? await db<{ rules: GateRuleSet }[]>`SELECT rules FROM workflow_gate_rules WHERE org_id = ${orgId} AND project_id = ${projectId}`
    : await db<{ rules: GateRuleSet }[]>`SELECT rules FROM workflow_gate_rules WHERE org_id = ${orgId} AND project_id IS NULL`;
  return row?.rules ?? null;
}

export async function putGateRules(db: Queryable, input: { orgId: Id; projectId: Id | null; rules: GateRuleSet; userId: Id }): Promise<GateRulesRow> {
  const [row] = input.projectId
    ? await db<GateRulesRow[]>`
        INSERT INTO workflow_gate_rules (org_id, project_id, rules, updated_by) VALUES (${input.orgId}, ${input.projectId}, ${j(db, input.rules)}, ${input.userId})
        ON CONFLICT (org_id, project_id) WHERE project_id IS NOT NULL DO UPDATE SET rules = excluded.rules, updated_by = excluded.updated_by
        RETURNING org_id, project_id, rules, updated_by, updated_at`
    : await db<GateRulesRow[]>`
        INSERT INTO workflow_gate_rules (org_id, project_id, rules, updated_by) VALUES (${input.orgId}, NULL, ${j(db, input.rules)}, ${input.userId})
        ON CONFLICT (org_id) WHERE project_id IS NULL DO UPDATE SET rules = excluded.rules, updated_by = excluded.updated_by
        RETURNING org_id, project_id, rules, updated_by, updated_at`;
  return row!;
}

export async function deleteGateRules(db: Queryable, orgId: Id, projectId: Id): Promise<void> {
  await db`DELETE FROM workflow_gate_rules WHERE org_id = ${orgId} AND project_id = ${projectId}`;
}

// ---------------------------------------------------------------------------------------------
// artifacts
// ---------------------------------------------------------------------------------------------

interface ArtifactRow {
  id: Id;
  runId: Id;
  stepId: Id | null;
  nodeId: string | null;
  name: string;
  title: string;
  docId: Id | null;
  body: string | null;
  createdByKind: Actor['kind'];
  createdById: Id | null;
  createdAt: string;
}

function toArtifact(row: ArtifactRow): WorkflowArtifact {
  return {
    id: row.id,
    runId: row.runId,
    stepId: row.stepId,
    nodeId: row.nodeId,
    name: row.name,
    title: row.title,
    docId: row.docId,
    body: row.body,
    createdBy: actorOf(row.createdByKind, row.createdById),
    createdAt: row.createdAt,
  };
}

export async function insertArtifact(
  db: Queryable,
  input: { runId: Id; stepId: Id | null; nodeId: string | null; name: string; title: string; docId: Id | null; body: string | null; createdBy: Actor },
): Promise<WorkflowArtifact> {
  const [row] = await db<ArtifactRow[]>`
    INSERT INTO workflow_artifacts (run_id, step_id, node_id, name, title, doc_id, body, created_by_kind, created_by_id)
    VALUES (${input.runId}, ${input.stepId}, ${input.nodeId}, ${input.name}, ${input.title}, ${input.docId}, ${input.body},
            ${input.createdBy.kind}, ${input.createdBy.id ?? null})
    RETURNING *`;
  return toArtifact(row!);
}

export async function listArtifacts(db: Queryable, runId: Id): Promise<WorkflowArtifact[]> {
  const rows = await db<ArtifactRow[]>`SELECT * FROM workflow_artifacts WHERE run_id = ${runId} ORDER BY created_at`;
  return rows.map(toArtifact);
}
