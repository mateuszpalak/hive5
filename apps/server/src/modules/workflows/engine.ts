import type {
  Actor,
  HiveEventMap,
  Id,
  LongFlowRefusal,
  RunProvenance,
  StartWorkflowRunInput,
  StartWorkflowRevisionInput,
  StartWorkflowRevisionResult,
  JsonObject,
  KnowledgeDocType,
  Task,
  WorkflowGraph,
  WorkflowNode,
  WorkflowRun,
  WorkflowRunLongFlow,
  WorkflowRunRevision,
  WorkflowRunRunningDetails,
  WorkflowStepReview,
  WsServerMessage,
} from '@hive/contracts';
import { expiredRunnerHold, parseRunnerHold, toJson, toJsonObject, workflowStepIdempotencyKey, type RunnerHold } from '@hive/contracts';
import type { ModuleContext, Queryable } from '../../sdk.ts';
import { badRequest, conflict, forbidden, HttpError, notFound, renderServerMessage, sm } from '../../sdk.ts';
import { actionParams, artifactSpec, checkActionEffect, EXECUTORS, extractJsonBlock, notifyRunnerBlocked, rejectPathExists, renderInput, type ExecContext } from './executors.ts';
import { decisionOptions, hasErrors, indexGraph, validateGraph, type GraphIndex } from './graph.ts';
import { deriveRunStatus, edgesFrom, evaluateEdges, loopBody, plan, type NodeRuntime } from './planner.ts';
import * as store from './store.ts';
import { approversNeeded, cardSummary, excludedAuthors, gateDeciders, waitingFor, type AgentOpinion, type ChecklistItem, type GateCard } from './gate-rules.ts';
import { CiStatusCache, TRUSTED_CI_KEY, ciTargetOfTask, evaluateStored, gateAuthors, gateEnv, levelsOf, memberMaps, pullRequestOfTask, resolveCiTarget, runProvenance, type GateEnv } from './gates.ts';
import { describeLongFlowNote, resolveRunLongFlow, type WorkflowStartKind } from './long-flow.ts';
import { flowIdOf, revisionContext, revisionIdempotencyKey, revisionPlan } from './revision.ts';
import { runLongFlowOf } from './store.ts';
import { restrictRunView } from './participants.ts';
import type { ApprovalDecisionEntry, EdgeStateMap, RunRow, StepOutcome, StepRow, WorkflowApproval, WorkflowArtifact, WorkflowRunView } from './types.ts';

const TERMINAL = new Set<WorkflowRun['status']>(['succeeded', 'failed', 'cancelled']);
/** step states that wait for something (an executor, a person), not settled yet */
const OPEN_STEP = new Set<string>(['running', 'blocked', 'needs_review']);
/** agent run states in which the run may still finish (e.g. on a device / Hive5 Core session) */
const LIVE_AGENT_RUN = new Set<string>(['pending', 'running', 'blocked', 'waiting_for_runner', 'queued']);
/** max attempts of a node inside loops (protects against endless reject → redo cycles) */
export const DEFAULT_MAX_ITERATIONS = 20;
const LOG_FLUSH_MS = 600;

/** PLQ-561 (D57): why a start by hand may not switch "Decide and report" on */
const LONG_FLOW_REFUSALS: Record<LongFlowRefusal, ReturnType<typeof sm>> = {
  api_token: sm('decideAndReportApiToken'),
  agent: sm('decideAndReportAgent'),
  not_payer_or_admin: sm('decideAndReportPayerOrAdmin'),
};

/** started by an event, a schedule or a webhook (also through a person's automation), not by hand */
function isUnattendedStart(input: Pick<StartRunInput, 'startedBy' | 'provenance'>): boolean {
  const kind = input.provenance?.kind;
  if (kind === 'schedule' || kind === 'webhook' || kind === 'event') return true;
  return input.startedBy.kind === 'system';
}

export interface StartRunInput {
  workflowId: Id;
  orgId: Id;
  projectId?: Id | null;
  taskId?: Id | null;
  context?: JsonObject;
  startedBy: Actor;
  /** a second start with the same key (same org) returns the existing run */
  idempotencyKey?: string;
  /** v3: why the run starts (derived from `startedBy` when absent) */
  provenance?: RunProvenance;
  /** PLQ-561 (D57): a start by hand: the person's client and choice ("Decide and report") */
  longFlow?: StartWorkflowRunInput['longFlow'];
}

/** A gate's rules card as shown in the task panel / PR context. */
export interface GateCardEntry {
  runId: Id;
  nodeId: string;
  title: string;
  workflowName: string;
  card: GateCard;
  /** the pull request whose CI the gate checks */
  pullRequest?: { repo: string; number: number };
}

interface ActiveStep {
  runId: Id;
  controller: AbortController;
  cancelHooks: (() => void | Promise<void>)[];
}

interface PendingEvents {
  steps: StepRow[];
  run: boolean;
}

function now(): string {
  return new Date().toISOString();
}

function clock(): string {
  return new Date().toISOString().slice(11, 19);
}

function errMsg(err: unknown): string {
  return err instanceof Error ? err.message : String(err);
}

function taskSummary(task: Task): JsonObject {
  return {
    id: task.id,
    number: task.number,
    title: task.title,
    description: task.description,
    status: task.status,
    priority: task.priority,
    labels: task.labels,
    projectId: task.projectId,
    assignee: (task.assignee ?? null) as JsonObject[string],
    source: toJsonObject(task.source),
    context: JSON.parse(JSON.stringify(task.context ?? {})) as JsonObject,
    ...(task.source.url ? { url: task.source.url } : {}),
    ...(task.context.conversation?.transcript ? { transcript: task.context.conversation.transcript } : {}),
  };
}

/** Start-node inputs ({ key, label, required }); catalog workflows declare them. */
export function startInputs(graph: WorkflowGraph): { key: string; label: string; required: boolean }[] {
  const out: { key: string; label: string; required: boolean }[] = [];
  for (const n of graph.nodes) {
    if (n.kind !== 'start' || !Array.isArray(n.config['inputs'])) continue;
    for (const i of n.config['inputs']) {
      if (!i || typeof i !== 'object' || Array.isArray(i) || typeof i['key'] !== 'string' || !i['key']) continue;
      out.push({ key: i['key'], label: typeof i['label'] === 'string' && i['label'] ? i['label'] : i['key'], required: i['required'] === true });
    }
  }
  return out;
}

/**
 * Durable workflow engine.
 *
 * All state lives in Postgres (workflow_runs.state.edges + one workflow_steps row per node attempt);
 * the process only holds in-flight executors. Every state transition of a run happens inside a
 * per-run in-process lock and a DB transaction holding `SELECT … FOR UPDATE` on the run row.
 * After a restart `recover()` re-queues interrupted steps and continues.
 */
export class WorkflowEngine {
  readonly #ctx: ModuleContext;
  readonly #locks = new Map<Id, Promise<unknown>>();
  readonly #active = new Map<Id, ActiveStep>(); // stepId -> executor
  readonly #inflight = new Set<Promise<unknown>>();
  /** running executors (may take minutes: agent runs) */
  readonly #executors = new Set<Promise<unknown>>();
  readonly #graphs = new Map<string, WorkflowGraph>();
  readonly #logBuffers = new Map<Id, { runId: Id; text: string; timer: ReturnType<typeof setTimeout> | null }>();
  #closed = false;
  readonly #ci: CiStatusCache;
  #gateTimer: ReturnType<typeof setInterval> | null = null;
  #holdTimer: ReturnType<typeof setInterval> | null = null;

  constructor(ctx: ModuleContext) {
    this.#ctx = ctx;
    this.#ci = new CiStatusCache(ctx);
  }

  // -------------------------------------------------------------------------------------------
  // infrastructure
  // -------------------------------------------------------------------------------------------

  #track<T>(p: Promise<T>): Promise<T> {
    this.#inflight.add(p);
    void p.finally(() => this.#inflight.delete(p)).catch(() => {});
    return p;
  }

  /** Serialize work per run. */
  #withLock<T>(runId: Id, fn: () => Promise<T>): Promise<T> {
    const prev = this.#locks.get(runId) ?? Promise.resolve();
    const next = prev.catch(() => {}).then(fn);
    const settled = next.catch(() => {});
    this.#locks.set(runId, settled);
    void settled.then(() => {
      if (this.#locks.get(runId) === settled) this.#locks.delete(runId);
    });
    return next;
  }

  /** Resolves when no state transition / log flush is in flight (executors may still be running). */
  async idle(): Promise<void> {
    while (this.#inflight.size || this.#locks.size) {
      await Promise.allSettled([...this.#inflight, ...this.#locks.values()]);
    }
  }

  async close(): Promise<void> {
    this.#closed = true;
    if (this.#gateTimer) clearInterval(this.#gateTimer);
    if (this.#holdTimer) clearInterval(this.#holdTimer);
    for (const a of this.#active.values()) a.controller.abort();
    for (const [stepId, buf] of this.#logBuffers) {
      if (buf.timer) clearTimeout(buf.timer);
      await this.#flushLog(stepId).catch(() => {});
    }
    // executors aborted by shutdown are recovered on next start; don't wait for long agent runs
    await Promise.race([Promise.allSettled([...this.#inflight, ...this.#executors]), new Promise((r) => setTimeout(r, 2000))]);
  }

  async graphFor(workflowId: Id, version: number): Promise<WorkflowGraph> {
    const key = `${workflowId}@${version}`;
    const cached = this.#graphs.get(key);
    if (cached) return cached;
    const snap = await store.getVersion(this.#ctx.db, workflowId, version);
    if (!snap) throw notFound(sm('versionWorkflowNotFound', { version }));
    this.#graphs.set(key, snap.graph);
    return snap.graph;
  }

  async #workflowName(workflowId: Id): Promise<string> {
    const def = await store.getDefinition(this.#ctx.db, workflowId);
    return def?.name ?? 'Workflow';
  }

  async #emit(run: RunRow, events: PendingEvents, workflowName?: string): Promise<void> {
    const topic = `workflow.run:${run.id}`;
    for (const step of events.steps) {
      await this.#ctx.bus.emit('workflow.step.updated', { runId: run.id, step: store.toStep(step) }, { audience: { topic } });
    }
    if (events.run) {
      const view = await this.view(run.id, workflowName);
      if (view) {
        // PLQ-608 (D66): the org hears the run's status only; its participants (topic) the full view
        await this.#toOrg(run.orgId, 'workflow.run.updated', { run: restrictRunView(view, { showError: false }) });
        await this.#ctx.bus.emit('workflow.run.updated', { run: view }, { audience: { topic } });
      }
    }
  }

  /**
   * PLQ-608 (D66): a WebSocket-only copy of an event for the whole org (lists, dashboard refresh),
   * without content; in-process listeners and the run's topic get the full event from `emit`.
   */
  async #toOrg<K extends 'workflow.run.updated' | 'workflow.approval.decided' | 'workflow.review.decided'>(orgId: Id, type: K, payload: HiveEventMap[K]): Promise<void> {
    await this.#ctx.bus.deliver({ org: orgId }, { t: 'event', type, payload, ts: new Date().toISOString() } as WsServerMessage);
  }

  // -------------------------------------------------------------------------------------------
  // views
  // -------------------------------------------------------------------------------------------

  async view(runId: Id, workflowName?: string, db: Queryable = this.#ctx.db): Promise<WorkflowRunView | null> {
    const run = await store.getRunRow(db, runId);
    if (!run) return null;
    const steps = await store.allSteps(db, runId);
    const view = store.toRunView(run, steps, workflowName ?? (await this.#workflowName(run.workflowId)), await store.listRevisions(db, runId));
    // v3: rules card of every approval step
    const cards = new Map((await store.listApprovals(db, runId)).filter((a) => a.card).map((a) => [a.stepId, a.card!]));
    if (cards.size) view.steps = view.steps.map((st) => (cards.has(st.id) ? { ...st, rules: cards.get(st.id)! } : st));
    return view;
  }

  /** Scope for templates and conditions. */
  async buildScope(db: Queryable, run: RunRow, latest: StepRow[], idx: GraphIndex, workflowName: string): Promise<Record<string, unknown>> {
    const steps: Record<string, unknown> = {};
    for (const st of latest) {
      const out = (st.output ?? {}) as Record<string, unknown>;
      steps[st.nodeId] = { ...out, status: st.status, attempt: st.attempt, error: st.error, output: out, label: idx.nodes.get(st.nodeId)?.label ?? st.nodeId };
    }
    // {{artifacts.<name>}} = content (catalog convention); metadata under artifactDocs
    const artifacts: Record<string, unknown> = {};
    const artifactDocs: Record<string, unknown> = {};
    for (const a of await store.listArtifacts(db, run.id)) {
      artifacts[a.name] = a.body ?? '';
      artifactDocs[a.name] = { id: a.id, title: a.title, docId: a.docId };
    }
    // {{approvals.<nodeId>.decision|comment}} = latest decision on each gate
    const approvals: Record<string, unknown> = {};
    // gates not decided yet (e.g. a later gate referenced in a loop) read as empty, not as missing
    for (const node of idx.nodes.values()) {
      if (node.kind === 'approval') approvals[node.id] = { decision: '', status: 'pending', comment: '', decidedBy: null, decidedAt: null };
    }
    for (const a of await store.listApprovals(db, run.id)) {
      if (a.status !== 'approved' && a.status !== 'rejected') continue;
      // the comment is optional: an empty string, never a "missing variable" warning
      approvals[a.nodeId] = { decision: a.status === 'approved' ? 'approve' : 'reject', status: a.status, comment: a.comment ?? '', decidedBy: a.decidedBy, decidedAt: a.decidedAt };
    }
    const [rejection] = await db<{ nodeId: string; comment: string | null; decidedBy: Id | null; decidedAt: string }[]>`
      SELECT node_id, comment, decided_by, decided_at FROM workflow_approvals
      WHERE run_id = ${run.id} AND status = 'rejected' ORDER BY decided_at DESC LIMIT 1`;
    const context = run.context ?? {};
    return {
      lastRejection: rejection ? { ...rejection, comment: rejection.comment ?? '' } : null,
      ...context,
      context,
      task: context['task'] ?? null,
      run: { id: run.id, status: run.status, startedAt: run.startedAt, taskId: run.taskId, projectId: run.projectId, orgId: run.orgId },
      workflow: { id: run.workflowId, name: workflowName, version: run.workflowVersion },
      inputs: { ...context, ...(context['inputs'] && typeof context['inputs'] === 'object' && !Array.isArray(context['inputs']) ? (context['inputs'] as JsonObject) : {}) },
      steps,
      nodes: steps,
      artifacts,
      artifactDocs,
      approvals,
      now: now(),
    };
  }

  // -------------------------------------------------------------------------------------------
  // start
  // -------------------------------------------------------------------------------------------

  async startRun(input: StartRunInput): Promise<WorkflowRunView> {
    const key = input.idempotencyKey?.trim().slice(0, 300) || null;
    if (key) {
      const existing = await store.getRunByIdempotencyKey(this.#ctx.db, input.orgId, key);
      if (existing) return (await this.view(existing.id))!;
    }
    const def = await store.getDefinition(this.#ctx.db, input.workflowId);
    if (!def || def.orgId !== input.orgId) throw notFound(sm('workflowNotFound'));
    if (def.archivedAt) throw conflict(sm('workflowArchived'));
    const graph = await this.graphFor(def.id, def.version);
    const issues = validateGraph(graph);
    if (hasErrors(issues)) {
      throw badRequest(
        sm('workflowHasErrors', {
          errors: issues
            .filter((i) => i.level === 'error')
            .map((i) => i.message)
            .join('; '),
        }),
      );
    }

    const context: JsonObject = { ...(input.context ?? {}) };
    // server-derived keys: never taken from the caller's context
    delete context['task'];
    delete context['project'];
    delete context[TRUSTED_CI_KEY];
    // The run's project decides which project gate rules apply (PLAN §15.1 p.12), so it must be
    // the project of the linked task and of a project-bound workflow: a starter cannot pick a
    // project without rules for work of a project with rules.
    if (input.projectId && def.projectId && input.projectId !== def.projectId) throw badRequest(sm('workflowAssignedAnotherProject'));
    let projectId = input.projectId ?? def.projectId ?? null;
    const taskId = input.taskId ?? null;
    let linkedTask: Task | null = null;
    if (taskId) {
      const tasks = this.#ctx.services.optional('tasks');
      const task = tasks ? await tasks.getTask(taskId).catch(() => null) : null;
      if (tasks && !task) throw badRequest(sm('taskNotFound'));
      if (task) {
        if (task.orgId !== input.orgId) throw forbidden(sm('taskBelongsAnotherOrganization'));
        if (task.projectId && projectId && projectId !== task.projectId) {
          throw badRequest(def.projectId && !input.projectId ? sm('workflowProjectDiffersFromTask') : sm('runProjectMustBeTaskProject'));
        }
        context['task'] = taskSummary(task);
        projectId = projectId ?? task.projectId;
        linkedTask = task;
      }
    }
    // CI target of gates from trusted sources only: a verified integration payload (webhook
    // provenance, which only server modules such as automations can pass) or the task's linked PR.
    // Free-form start context (a manual start, a manual automation run) never points CI checks.
    const fromWebhook = input.provenance?.kind === 'webhook' ? resolveCiTarget({}, (input.context ?? {}) as JsonObject, { triggerOnly: true }) : null;
    const trustedCi = fromWebhook ?? (linkedTask ? ciTargetOfTask(linkedTask) : null);
    if (trustedCi) context[TRUSTED_CI_KEY] = toJsonObject(trustedCi);
    if (projectId) {
      const project = await this.#ctx.identity.getProject(projectId);
      if (!project || project.orgId !== input.orgId) throw badRequest(sm('invalidProject'));
      context['project'] = { id: project.id, name: project.name, slug: project.slug, settings: project.settings as JsonObject };
    }
    const provided = { ...context, ...(context['inputs'] && typeof context['inputs'] === 'object' && !Array.isArray(context['inputs']) ? (context['inputs'] as JsonObject) : {}) };
    const missingInputs = startInputs(graph).filter((i) => i.required && (provided[i.key] === undefined || provided[i.key] === null || provided[i.key] === ''));
    if (missingInputs.length) throw badRequest(sm('missingRequiredInputs', { inputs: missingInputs.map((i) => i.label).join(', ') }));
    const actingUserId = await this.#resolveActingUser(input, def.createdBy, context);
    const derived = runProvenance(input, actingUserId);
    // PLQ-414: an event / schedule start pays from the workflow author's limit, but the author did
    // not set up that trigger (e.g. someone else's automation): no owner authority then
    const provenance = isUnattendedStart(input) && input.startedBy.kind === 'user' && input.startedBy.id !== actingUserId ? { ...derived, onBehalfOfOwner: false } : derived;
    // PLQ-561 (D57): the run's "Decide and report" mode, fixed now (see long-flow.ts)
    const startKind: WorkflowStartKind = input.startedBy.kind === 'agent' || input.provenance?.kind === 'agent' ? 'agent' : isUnattendedStart(input) ? 'unattended' : 'manual';
    const starterId = input.startedBy.kind === 'user' ? input.startedBy.id : null;
    const mode = resolveRunLongFlow({
      workflowDefault: def.longFlow ?? null,
      start: startKind,
      authorId: def.createdBy,
      payerId: actingUserId,
      starterId,
      starterRole: starterId && startKind === 'manual' ? await this.#ctx.identity.getOrgRole(starterId, input.orgId) : null,
      via: input.longFlow?.via ?? null,
      requested: input.longFlow?.settings ?? null,
    });
    if (!mode.ok) throw forbidden(LONG_FLOW_REFUSALS[mode.reason]);
    const modeLog = mode.note ? `[${clock()}] ${describeLongFlowNote(mode.note)}\n` : mode.longFlow ? `[${clock()}] "Decide and report": the agents decide their own questions and report them\n` : '';
    // PLQ-574 (D60, a1): a schedule occurrence while an earlier one still waits for the author's
    // device folds into it (missed occurrences collapse into one run)
    if (provenance.kind === 'schedule') {
      const folded = await this.#foldIntoWaitingRun(def.id, provenance.sourceId ?? null);
      if (folded) return folded;
    }

    const run = await this.#ctx.db.begin(async (tx) => {
      const row = await store.insertRun(tx, {
        workflowId: def.id,
        workflowVersion: def.version,
        orgId: input.orgId,
        projectId,
        taskId,
        context,
        startedBy: input.startedBy,
        actingUserId,
        idempotencyKey: key,
        provenance,
        longFlow: mode.longFlow,
      });
      if (!row) return null; // lost a race against a start with the same key
      await store.insertSteps(
        tx,
        row.id,
        graph.nodes.map((n) => ({ nodeId: n.id, nodeKind: n.kind, attempt: 1, ...(n.kind === 'start' && modeLog ? { log: modeLog } : {}) })),
      );
      return row;
    });
    if (!run) {
      const existing = key ? await store.getRunByIdempotencyKey(this.#ctx.db, input.orgId, key) : null;
      if (!existing) throw conflict(sm('couldNotStartRun'));
      return (await this.view(existing.id))!;
    }
    await this.#ctx.audit({
      orgId: input.orgId,
      actor: input.startedBy,
      action: 'workflow.run.started',
      target: run.id,
      data: {
        workflowId: def.id,
        version: def.version,
        provenance: toJsonObject(provenance),
        decisionMode: mode.longFlow ? 'decide_and_report' : 'ask',
        ...(mode.longFlow ? { longFlowSource: mode.longFlow.source } : {}),
      },
    });
    if (taskId) void this.#track(this.#linkRunToTask(taskId, run.id));
    await this.#emit(run, { steps: [], run: true }, def.name);
    await this.#track(this.#withLock(run.id, () => this.#advanceLocked(run.id)));
    return (await this.view(run.id, def.name))!;
  }

  /**
   * Whose account the run acts on, and pays from (PLQ-414, `resolveRunPayer` rule `workflow`):
   * - a person started it → that person;
   * - an event / schedule / webhook (an automation, a system trigger) → the workflow's author;
   * - an agent started it → the human behind the agent (`context.actingUserId`), else the author.
   * Never the org owner: without a member to pay, agent steps refuse to run (no silent fallback).
   */
  async #resolveActingUser(input: StartRunInput, createdBy: Id | null, context: JsonObject): Promise<Id | null> {
    if (input.startedBy.kind === 'user' && !isUnattendedStart(input)) return input.startedBy.id;
    const members = await this.#ctx.identity.listMembers(input.orgId);
    const ids = new Set(members.map((m) => m.userId));
    const fromCtx = typeof context['actingUserId'] === 'string' ? context['actingUserId'] : null;
    if (input.startedBy.kind === 'agent' && fromCtx && ids.has(fromCtx)) return fromCtx;
    return createdBy && ids.has(createdBy) ? createdBy : null;
  }

  async #linkRunToTask(taskId: Id, runId: Id): Promise<void> {
    const tasks = this.#ctx.services.optional('tasks');
    if (!tasks) return;
    try {
      const task = await tasks.getTask(taskId);
      if (!task || task.links.some((l) => l.kind === 'workflow_run' && l.runId === runId)) return;
      await tasks.updateTask(taskId, { links: [...task.links, { kind: 'workflow_run', runId }] }, { kind: 'system' });
    } catch (err) {
      this.#ctx.log.warn({ err, taskId, runId }, 'linking run to task failed');
    }
  }

  // -------------------------------------------------------------------------------------------
  // scheduling
  // -------------------------------------------------------------------------------------------

  /** Re-evaluate a run (start ready nodes, skip dead paths, detect completion). */
  advance(runId: Id): Promise<void> {
    return this.#track(this.#withLock(runId, () => this.#advanceLocked(runId)));
  }

  async #advanceLocked(runId: Id): Promise<void> {
    if (this.#closed) return;
    const result = await this.#ctx.db.begin(async (tx) => {
      const run = await store.getRunRow(tx, runId, { forUpdate: true });
      if (!run || TERMINAL.has(run.status)) return null;
      const graph = await this.graphFor(run.workflowId, run.workflowVersion);
      const idx = indexGraph(graph);
      const latest = await store.latestSteps(tx, runId);
      const byNode = new Map(latest.map((s) => [s.nodeId, s]));
      const runtime = new Map<string, NodeRuntime>(latest.map((s) => [s.nodeId, { status: s.status, attempt: s.attempt }]));
      const p = plan(idx, runtime, run.state.edges);
      const changed: StepRow[] = [];
      for (const nodeId of p.skip) {
        const st = byNode.get(nodeId);
        if (!st) continue;
        const upd = await store.updateStep(tx, st.id, { status: 'skipped', finished: true });
        changed.push(upd);
        runtime.set(nodeId, { status: 'skipped', attempt: st.attempt });
      }
      const edges: EdgeStateMap = { ...run.state.edges, ...p.edgeUpdates };
      const workflowName = await this.#workflowName(run.workflowId);
      const toStart: { step: StepRow; node: WorkflowNode; input: JsonObject; scope: Record<string, unknown> }[] = [];
      if (p.start.length) {
        const scopeBase = await this.buildScope(tx, run, [...byNode.values()], idx, workflowName);
        for (const nodeId of p.start) {
          const st = byNode.get(nodeId);
          const node = idx.nodes.get(nodeId);
          if (!st || !node) continue;
          const scope = { ...scopeBase, prev: this.#previousOutput(idx, nodeId, edges, byNode) };
          const rendered = renderInput(node, scope);
          const notes = [...rendered.missing.map((m) => `No value for the variable {{${m}}}`), ...rendered.errors.map((e) => `Template error ${e}`)];
          const upd = await store.updateStep(tx, st.id, {
            status: 'running',
            input: rendered.input,
            started: true,
            idempotencyKey: workflowStepIdempotencyKey(run.id, nodeId, st.attempt),
            ...(notes.length ? { appendLog: notes.map((n) => `[${clock()}] ${n}\n`).join('') } : {}),
          });
          changed.push(upd);
          runtime.set(nodeId, { status: 'running', attempt: st.attempt });
          toStart.push({ step: upd, node, input: rendered.input, scope });
        }
      }
      const derived = deriveRunStatus(runtime);
      let updatedRun: RunRow;
      let runChanged = false;
      if (derived === 'idle') {
        // nothing running, blocked or ready → finished (no end node reached, but no failure either)
        updatedRun = await store.updateRun(tx, runId, { status: 'succeeded', edges, finished: true });
        runChanged = true;
      } else {
        const status = derived === 'running' ? 'running' : 'blocked';
        updatedRun = await store.updateRun(tx, runId, { status, edges });
        runChanged = status !== run.status;
      }
      return { run: updatedRun, changed, toStart, runChanged, workflowName, idx };
    });
    if (!result) return;
    await this.#emit(result.run, { steps: result.changed, run: result.runChanged }, result.workflowName);
    for (const item of result.toStart) this.#launch(result.run, result.workflowName, result.idx, item.node, item.step, item.input, item.scope);
  }

  #previousOutput(idx: GraphIndex, nodeId: string, edges: EdgeStateMap, byNode: Map<string, StepRow>): JsonObject | null {
    let best: StepRow | null = null;
    for (const e of idx.incoming.get(nodeId) ?? []) {
      if (edges[e.id] !== 'taken') continue;
      const src = byNode.get(e.source);
      if (src && (!best || (src.finishedAt ?? '') > (best.finishedAt ?? ''))) best = src;
    }
    return best?.output ?? null;
  }

  #launch(run: RunRow, workflowName: string, idx: GraphIndex, node: WorkflowNode, step: StepRow, input: JsonObject, scope: Record<string, unknown>): void {
    const controller = new AbortController();
    const active: ActiveStep = { runId: run.id, controller, cancelHooks: [] };
    this.#active.set(step.id, active);
    const ownKey = workflowStepIdempotencyKey(run.id, node.id, step.attempt);
    const idempotencyKey = step.idempotencyKey ?? ownKey;
    const ec: ExecContext = {
      ctx: this.#ctx,
      run,
      workflowName,
      idx,
      node,
      step,
      input,
      scope,
      signal: controller.signal,
      idempotencyKey,
      recovered: idempotencyKey !== ownKey,
      log: (line) => this.#log(run.id, step.id, line),
      setMeta: async (meta) => {
        await store.updateStep(this.#ctx.db, step.id, { meta });
      },
      onCancel: (fn) => {
        if (controller.signal.aborted) void Promise.resolve(fn()).catch(() => {});
        else active.cancelHooks.push(fn);
      },
      saveArtifact: (a) => this.saveArtifact({ runId: run.id, stepId: step.id, nodeId: node.id, ...a, author: { kind: 'system' } }),
      refreshGate: (approvalId) => this.#refreshGateById(approvalId),
    };
    const exec = EXECUTORS[node.kind];
    const job = (async () => {
      let outcome: StepOutcome;
      try {
        outcome = await exec(ec);
      } catch (err) {
        this.#ctx.log.warn({ err, runId: run.id, nodeId: node.id }, 'workflow step failed');
        outcome = { status: 'failed', error: errMsg(err) };
      }
      this.#active.delete(step.id);
      if (controller.signal.aborted && this.#closed) return; // shutdown: recovered on next start
      await this.completeStep(step.id, outcome);
    })();
    this.#executors.add(job);
    void job.finally(() => this.#executors.delete(job)).catch(() => {});
  }

  // -------------------------------------------------------------------------------------------
  // logs
  // -------------------------------------------------------------------------------------------

  #log(runId: Id, stepId: Id, line: string): void {
    const text = `[${clock()}] ${line.replace(/\s+$/, '')}\n`;
    const buf = this.#logBuffers.get(stepId);
    if (buf) {
      buf.text += text;
      return;
    }
    const entry = { runId, text, timer: null as ReturnType<typeof setTimeout> | null };
    entry.timer = setTimeout(() => void this.#track(this.#flushLog(stepId)), LOG_FLUSH_MS);
    this.#logBuffers.set(stepId, entry);
  }

  /** Take buffered log text for a step (used when its final update is written). */
  #takeLog(stepId: Id): string {
    const buf = this.#logBuffers.get(stepId);
    if (!buf) return '';
    if (buf.timer) clearTimeout(buf.timer);
    this.#logBuffers.delete(stepId);
    return buf.text;
  }

  async #flushLog(stepId: Id): Promise<void> {
    const buf = this.#logBuffers.get(stepId);
    if (!buf) return;
    const text = this.#takeLog(stepId);
    if (!text) return;
    const step = await store.updateStep(this.#ctx.db, stepId, { appendLog: text });
    await this.#ctx.bus.emit('workflow.step.updated', { runId: buf.runId, step: store.toStep(step) }, { audience: { topic: `workflow.run:${buf.runId}` } });
  }

  // -------------------------------------------------------------------------------------------
  // completion
  // -------------------------------------------------------------------------------------------

  /** Report the outcome of a step (executors, approvals, human tasks). Stale reports are ignored. */
  async completeStep(stepId: Id, outcome: StepOutcome): Promise<void> {
    const step = await store.getStep(this.#ctx.db, stepId);
    if (!step) return;
    await this.#track(this.#withLock(step.runId, () => this.#completeLocked(stepId, outcome)));
  }

  async #completeLocked(stepId: Id, outcome: StepOutcome): Promise<void> {
    const toAbort: Id[] = [];
    const result = await this.#ctx.db.begin(async (tx) => {
      const step0 = await store.getStep(tx, stepId);
      if (!step0) return null;
      const run = await store.getRunRow(tx, step0.runId, { forUpdate: true });
      if (!run) return null;
      const step = (await store.getStep(tx, stepId))!;
      const latest = await store.latestSteps(tx, run.id);
      const isCurrent = latest.some((s) => s.id === step.id);
      if (!isCurrent || !OPEN_STEP.has(step.status)) return null; // stale
      const log = this.#takeLog(stepId) + (outcome.log ? `[${clock()}] ${outcome.log}\n` : '');
      const changed: StepRow[] = [];

      if (TERMINAL.has(run.status)) {
        // run already finished (cancelled while this step was running): record the outcome only
        const upd = await store.updateStep(tx, stepId, {
          status: outcome.status === 'blocked' || outcome.status === 'needs_review' ? 'failed' : outcome.status,
          ...(outcome.status === 'failed' ? { error: outcome.error } : outcome.status === 'blocked' || outcome.status === 'needs_review' ? { error: 'The run ended' } : {}),
          ...('output' in outcome && outcome.output ? { output: outcome.output } : {}),
          ...(log ? { appendLog: log } : {}),
          finished: true,
        });
        return { run, changed: [upd], runChanged: false, advance: false };
      }

      const graph = await this.graphFor(run.workflowId, run.workflowVersion);
      const idx = indexGraph(graph);
      const node = idx.nodes.get(step.nodeId);

      if (outcome.status === 'blocked') {
        const upd = await store.updateStep(tx, stepId, {
          status: 'blocked',
          ...(outcome.output ? { output: outcome.output } : {}),
          ...(outcome.meta ? { meta: outcome.meta } : {}),
          ...(log ? { appendLog: log } : {}),
        });
        changed.push(upd);
        const runtime = new Map<string, NodeRuntime>(latest.map((s) => [s.nodeId, { status: s.id === stepId ? 'blocked' : s.status, attempt: s.attempt }]));
        const status = deriveRunStatus(runtime) === 'running' ? 'running' : 'blocked';
        const updatedRun = status !== run.status ? await store.updateRun(tx, run.id, { status }) : run;
        // PLQ-561: a decision point waits for a person to choose an option
        const choice = node?.kind === 'decision' ? { nodeId: step.nodeId, title: node.label || step.nodeId, question: String(outcome.output?.['question'] ?? '') } : undefined;
        return { run: updatedRun, changed, runChanged: status !== run.status, advance: false, ...(choice ? { choice } : {}) };
      }

      if (outcome.status === 'needs_review') {
        const review: WorkflowStepReview = { reason: outcome.reason, requestedAt: now() };
        const upd = await store.updateStep(tx, stepId, {
          status: 'needs_review',
          review,
          error: null,
          ...(outcome.output ? { output: outcome.output } : {}),
          appendLog: `${log}[${clock()}] Review manually: ${outcome.reason}\n`,
        });
        changed.push(upd);
        const runtime = new Map<string, NodeRuntime>(latest.map((s) => [s.nodeId, { status: s.id === stepId ? 'needs_review' : s.status, attempt: s.attempt }]));
        const status = deriveRunStatus(runtime) === 'running' ? 'running' : 'blocked';
        const updatedRun = status !== run.status ? await store.updateRun(tx, run.id, { status }) : run;
        return { run: updatedRun, changed, runChanged: status !== run.status, advance: false, review: { nodeId: step.nodeId, title: node?.label || step.nodeId, reason: outcome.reason } };
      }

      if (outcome.status === 'failed') {
        const upd = await store.updateStep(tx, stepId, {
          status: 'failed',
          error: outcome.error,
          ...(outcome.output ? { output: outcome.output } : {}),
          ...(log ? { appendLog: log } : {}),
          finished: true,
        });
        changed.push(upd);
        changed.push(...(await this.#interruptActive(tx, run.id, latest, stepId, 'Stopped: the run ended with an error', toAbort)));
        const updatedRun = await store.updateRun(tx, run.id, {
          status: 'failed',
          error: `${node?.label || step.nodeId}: ${outcome.error}`,
          finished: true,
        });
        return { run: updatedRun, changed, runChanged: true, advance: false };
      }

      // succeeded
      const upd = await store.updateStep(tx, stepId, {
        status: 'succeeded',
        output: outcome.output,
        error: null,
        ...(log ? { appendLog: log } : {}),
        finished: true,
      });
      changed.push(upd);
      let context = run.context;
      if (outcome.contextPatch) context = { ...context, ...outcome.contextPatch };

      if (node?.kind === 'end') {
        changed.push(...(await this.#interruptActive(tx, run.id, latest, stepId, 'The run ended in another node', toAbort, 'skipped')));
        const end = outcome.output['outcome'] === 'failed' ? 'failed' : outcome.output['outcome'] === 'cancelled' ? 'cancelled' : 'succeeded';
        const message = typeof outcome.output['message'] === 'string' ? outcome.output['message'] : null;
        const updatedRun = await store.updateRun(tx, run.id, {
          status: end,
          error: end !== 'succeeded' ? message || `Ended in the node "${node.label || node.id}"` : null,
          context,
          finished: true,
        });
        return { run: updatedRun, changed, runChanged: true, advance: false };
      }

      // decide outgoing edges
      const latestNow = latest.map((s) => (s.id === stepId ? upd : s));
      const workflowName = await this.#workflowName(run.workflowId);
      const scope = await this.buildScope(tx, { ...run, context }, latestNow, idx, workflowName);
      const out = outcome.output as Record<string, unknown>;
      const ev = evaluateEdges(idx, step.nodeId, { ...scope, output: out, decision: out['decision'], result: out['result'], comment: out['comment'] });
      let edges: EdgeStateMap = { ...run.state.edges, ...ev.states };
      if (ev.errors.length) {
        const s2 = await store.updateStep(tx, stepId, { appendLog: ev.errors.map((e) => `[${clock()}] ${e}\n`).join('') });
        changed[changed.length - 1] = s2;
      }

      if (ev.loops.length) {
        const body = new Set<string>();
        for (const id of ev.loops) for (const n of loopBody(idx, id)) body.add(n);
        const maxIterations = Number(idx.nodes.get(step.nodeId)?.config['maxIterations'] ?? DEFAULT_MAX_ITERATIONS) || DEFAULT_MAX_ITERATIONS;
        const tooMany = latestNow.filter((s) => body.has(s.nodeId) && s.attempt >= maxIterations);
        if (tooMany.length) {
          const updatedRun = await store.updateRun(tx, run.id, {
            status: 'failed',
            error: `The loop repeat limit was exceeded (${maxIterations})`,
            context,
            edges,
            finished: true,
          });
          changed.push(...(await this.#interruptActive(tx, run.id, latestNow, stepId, 'Stopped: repeat limit', toAbort)));
          return { run: updatedRun, changed, runChanged: true, advance: false };
        }
        // stop whatever is still running inside the loop body, then reset it to fresh attempts
        const inBody = latestNow.filter((s) => body.has(s.nodeId));
        changed.push(...(await this.#interruptActive(tx, run.id, inBody, stepId, 'Stopped: going back in the loop', toAbort, 'skipped')));
        const cleared = new Set(edgesFrom(idx, body));
        edges = Object.fromEntries(Object.entries(edges).filter(([id]) => !cleared.has(id)));
        const fresh = await store.insertSteps(
          tx,
          run.id,
          inBody.filter((s) => s.status !== 'pending').map((s) => ({ nodeId: s.nodeId, nodeKind: s.nodeKind, attempt: s.attempt + 1 })),
        );
        changed.push(...fresh);
        const backTo = ev.loops.map((id) => idx.nodes.get(idx.graph.edges.find((e) => e.id === id)?.target ?? '')?.label).filter(Boolean);
        const s3 = await store.updateStep(tx, stepId, { appendLog: `[${clock()}] Back to: ${backTo.join(', ')}\n` });
        changed.push(s3);
      }
      const updatedRun = await store.updateRun(tx, run.id, { edges, context });
      return { run: updatedRun, changed, runChanged: outcome.contextPatch !== undefined, advance: true };
    });
    if (!result) return;
    for (const id of toAbort) await this.#abortStep(id);
    await this.#emit(result.run, { steps: result.changed, run: result.runChanged });
    if ('review' in result && result.review) await this.#requestReview(result.run, result.review);
    if ('choice' in result && result.choice) await this.#requestChoice(result.run, result.choice);
    if (result.advance) await this.#advanceLocked(result.run.id);
  }

  /** People who may decide a `needs_review` step: the run's principal(s) and the org admins. */
  async reviewersOf(run: RunRow): Promise<Id[]> {
    const members = await this.#ctx.identity.listMembers(run.orgId);
    const ids = new Set<Id>(members.filter((m) => m.role === 'owner' || m.role === 'admin').map((m) => m.userId));
    if (run.startedByKind === 'user' && run.startedById) ids.add(run.startedById);
    if (run.actingUserId) ids.add(run.actingUserId);
    const memberIds = new Set(members.map((m) => m.userId));
    return [...ids].filter((id) => memberIds.has(id));
  }

  async #requestReview(run: RunRow, review: { nodeId: string; title: string; reason: string }): Promise<void> {
    try {
      const reviewerIds = await this.reviewersOf(run);
      const workflowName = await this.#workflowName(run.workflowId);
      await this.#ctx.bus.emit(
        'workflow.review.requested',
        { runId: run.id, nodeId: review.nodeId, reviewerIds, title: review.title, reason: review.reason },
        { audience: [{ users: reviewerIds }, { topic: `workflow.run:${run.id}` }] },
      );
      // PLQ-485 (D42): each reviewer gets the notification in their own language
      for (const userId of reviewerIds) {
        const locale = await this.#ctx.identity.localeOf(userId);
        await this.#ctx.bus.emit(
          'notification',
          {
            notification: {
              id: crypto.randomUUID(),
              // a decision waiting for the reviewer (like a gate): plays the notification sound (PLQ-411)
              kind: 'approval',
              title: renderServerMessage(locale, sm('notify.workflowReview', { title: review.title })),
              body: `${workflowName}: ${review.reason.slice(0, 200)}`,
              link: `/workflows/runs/${run.id}`,
              createdAt: now(),
            },
          },
          { audience: { users: [userId] } },
        );
      }
    } catch (err) {
      this.#ctx.log.warn({ err, runId: run.id }, 'review request notification failed');
    }
  }

  /** PLQ-561 (D57): a decision point waits for a person: the people who may choose get a notification. */
  async #requestChoice(run: RunRow, choice: { nodeId: string; title: string; question: string }): Promise<void> {
    try {
      const userIds = await this.reviewersOf(run);
      const workflowName = await this.#workflowName(run.workflowId);
      for (const userId of userIds) {
        const locale = await this.#ctx.identity.localeOf(userId);
        await this.#ctx.bus.emit(
          'notification',
          {
            notification: {
              id: crypto.randomUUID(),
              // waiting for a person (PLQ-411): like a gate or a review
              kind: 'approval',
              title: renderServerMessage(locale, sm('notify.workflowChoice', { title: choice.title })),
              body: `${workflowName}: ${choice.question.slice(0, 200)}`,
              link: `/workflows/runs/${run.id}`,
              createdAt: now(),
            },
          },
          { audience: { users: [userId] } },
        );
      }
    } catch (err) {
      this.#ctx.log.warn({ err, runId: run.id }, 'decision point notification failed');
    }
  }

  /**
   * PLQ-561 (D57): a person chooses an option of a decision point that waits (`ask` mode, or an
   * agent that could not or may not decide). Not a gate (D7): no rules card, no approvers list;
   * the caller checks who may choose. The option must be one of the node's outgoing edges.
   */
  async chooseOption(input: { runId: Id; nodeId: string; key: string; actingUserId: Id; comment?: string }): Promise<WorkflowRunView> {
    const user = await this.#ctx.identity.getUser(input.actingUserId);
    const who = user?.name ?? input.actingUserId;
    const comment = input.comment?.trim() || null;
    const orgId = await this.#track(
      this.#withLock(input.runId, async () => {
        const run = await store.getRunRow(this.#ctx.db, input.runId);
        if (!run) throw notFound(sm('runNotFound'));
        if (TERMINAL.has(run.status)) throw conflict(sm('runAlreadyFinished'));
        const step = (await store.latestSteps(this.#ctx.db, run.id)).find((st) => st.nodeId === input.nodeId);
        if (!step || step.nodeKind !== 'decision' || step.status !== 'blocked') throw conflict(sm('stepNotWaitingChoice'));
        const graph = await this.graphFor(run.workflowId, run.workflowVersion);
        const option = decisionOptions(graph, input.nodeId).find((o) => o.key === input.key);
        if (!option) throw badRequest(sm('unknownDecisionOption'));
        await this.#completeLocked(step.id, {
          status: 'succeeded',
          output: {
            ...(step.output ?? {}),
            waiting: false,
            choice: option.key,
            choiceLabel: option.label,
            edgeId: option.edgeId,
            decidedBy: 'person',
            decidedById: input.actingUserId,
            decidedByName: user?.name ?? null,
            ...(comment ? { comment } : {}),
          },
          log: `${who} chose ${option.key}. ${option.label}${comment ? `: ${comment}` : ''}`,
        });
        return run.orgId;
      }),
    );
    await this.#ctx.audit({
      orgId,
      actor: { kind: 'user', id: input.actingUserId },
      action: 'workflow.decision.chosen',
      target: input.runId,
      data: { nodeId: input.nodeId, key: input.key },
    });
    return (await this.view(input.runId))!;
  }

  /**
   * PLQ-561 part 6 (D57): a revision run from a decision point (see revision.ts). The person who
   * clicked starts it (and pays: D9, the starter of a manual start); only from the app. The same
   * `requestId` returns the same revision. Runs of the flow that still run are stopped first when
   * `stopRunning` is set, else 409 `workflow_run_running`: two runs of one flow never work at once.
   */
  async startRevision(input: StartWorkflowRevisionInput): Promise<StartWorkflowRevisionResult> {
    if (input.via !== 'app') throw forbidden(sm('revisionApiToken'));
    const original = await store.getRunRow(this.#ctx.db, input.runId);
    if (!original) throw notFound(sm('runNotFound'));
    const role = await this.#ctx.identity.getOrgRole(input.actingUserId, original.orgId);
    if (!role) throw forbidden(sm('noAccessRun'));
    const key = revisionIdempotencyKey(original.id, input.nodeId, input.requestId);
    const existing = await store.getRunByIdempotencyKey(this.#ctx.db, original.orgId, key);
    if (existing) return { run: (await this.view(existing.id))!, stoppedRunIds: [], replayed: true };

    const graph = await this.graphFor(original.workflowId, original.workflowVersion);
    const idx = indexGraph(graph);
    const node = idx.nodes.get(input.nodeId);
    if (!node || node.kind !== 'decision') throw badRequest(sm('revisionNotDecisionPoint'));
    const option = decisionOptions(graph, input.nodeId).find((o) => o.key === input.key);
    if (!option) throw badRequest(sm('unknownDecisionOption'));
    const decided = (await store.latestSteps(this.#ctx.db, original.id)).find((st) => st.nodeId === input.nodeId);
    const previousKey = typeof decided?.output?.['choice'] === 'string' ? decided.output['choice'] : null;
    if (!decided || decided.status !== 'succeeded' || !previousKey) throw conflict(sm('revisionStepNotDecided'));
    if (previousKey === input.key) throw badRequest(sm('revisionSameOption'));
    const nodeLabel = node.label || node.id;

    // two runs of one flow never work at once (the task worktree): stop the running ones first
    const flowId = flowIdOf(original);
    const running = await store.activeFlowRuns(this.#ctx.db, flowId);
    if (running.length && !input.stopRunning) {
      const details: WorkflowRunRunningDetails = { runIds: running.map((r) => r.id), nodeId: input.nodeId, nodeLabel };
      throw new HttpError(409, 'workflow_run_running', sm('revisionRunRunning', { step: nodeLabel }), details);
    }
    const user = await this.#ctx.identity.getUser(input.actingUserId);
    const who = user?.name ?? input.actingUserId;
    const stoppedRunIds: Id[] = [];
    for (const r of running) {
      try {
        await this.cancelRun({ runId: r.id, actingUserId: input.actingUserId, reason: `Stopped by ${who} for a revision from "${nodeLabel}"` });
        stoppedRunIds.push(r.id);
      } catch (err) {
        // finished meanwhile: nothing to stop
        if (!(err instanceof HttpError && err.status === 409)) throw err;
      }
    }

    const def = await store.getDefinition(this.#ctx.db, original.workflowId);
    const latest = await store.latestSteps(this.#ctx.db, original.id);
    const planned = revisionPlan(idx, input.nodeId, latest, original.state.edges);
    const context = revisionContext(original, planned.copy);
    const comment = input.comment?.trim() || null;
    const info: WorkflowRunRevision = { runId: original.id, nodeId: input.nodeId, key: input.key, previousKey, decisionId: input.decisionId ?? null, requestedBy: input.actingUserId, comment };
    // D9: a person's start: they act and pay. The authority never rises above the original's (a
    // webhook-started flow keeps working without the owner's authority, D5).
    const derived = runProvenance({ startedBy: { kind: 'user', id: input.actingUserId } }, input.actingUserId);
    const provenance = { ...derived, sourceId: original.id, onBehalfOfOwner: derived.onBehalfOfOwner && original.provenance?.onBehalfOfOwner !== false };
    // the flow's mode carries on, switched on by the person who clicked (its payer, in the app);
    // the flow's one "plan first" stop was at its start
    const lf = runLongFlowOf(original);
    const longFlow: WorkflowRunLongFlow | null = lf ? { settings: { ...lf.settings, planFirstAtStart: false }, enabledBy: input.actingUserId, via: 'app', source: lf.source } : null;
    const clockNow = clock();
    const short = original.id.slice(0, 8);
    const choice: JsonObject = {
      ...(decided.output ?? {}),
      waiting: false,
      choice: option.key,
      choiceLabel: option.label,
      edgeId: option.edgeId,
      decidedBy: 'person',
      decidedById: input.actingUserId,
      decidedByName: user?.name ?? null,
      previousChoice: previousKey,
      revisionOf: original.id,
      ...(comment ? { comment } : { comment: null }),
    };

    const created = await this.#ctx.db.begin(async (tx) => {
      const row = await store.insertRun(tx, {
        workflowId: original.workflowId,
        workflowVersion: original.workflowVersion,
        orgId: original.orgId,
        projectId: original.projectId,
        taskId: original.taskId,
        context,
        startedBy: { kind: 'user', id: input.actingUserId },
        actingUserId: input.actingUserId,
        idempotencyKey: key,
        provenance,
        longFlow,
        edges: planned.edges,
        revision: { of: original.id, fromNode: input.nodeId, flowId, info },
      });
      if (!row) return null; // a concurrent click with the same key won
      const stepMap = new Map<Id, Id>();
      for (const st of planned.copy) {
        const copy = await store.copyStep(tx, row.id, st, `[${clockNow}] Copied from run ${short} (revision from "${nodeLabel}")\n`);
        stepMap.set(st.id, copy.id);
        if (st.nodeKind === 'approval') await store.copyDecidedApproval(tx, st.id, row.id, copy.id);
      }
      await store.insertSteps(
        tx,
        row.id,
        planned.fresh.map((nodeId) => ({ nodeId, nodeKind: idx.nodes.get(nodeId)!.kind, attempt: 1 })),
      );
      const [point] = await store.insertSteps(tx, row.id, [
        {
          nodeId: input.nodeId,
          nodeKind: 'decision',
          attempt: 1,
          status: 'running',
          log: `[${clockNow}] Revision of run ${short}: ${who} changed the choice from ${previousKey} to ${option.key}. ${option.label}${comment ? `: ${comment}` : ''}\n`,
        },
      ]);
      // kept in meta, so a restart before the choice is applied finishes it (#recoveryPlan)
      await store.updateStep(tx, point!.id, { input: decided.input, started: true, meta: { revisionChoice: choice } });
      await store.copyArtifacts(tx, original.id, row.id, stepMap, planned.rerun);
      return { row, pointId: point!.id };
    });
    if (!created) {
      const again = await store.getRunByIdempotencyKey(this.#ctx.db, original.orgId, key);
      if (!again) throw conflict(sm('couldNotStartRun'));
      return { run: (await this.view(again.id))!, stoppedRunIds, replayed: true };
    }
    await this.#ctx.audit({
      orgId: original.orgId,
      actor: { kind: 'user', id: input.actingUserId },
      action: 'workflow.run.revision_started',
      target: created.row.id,
      data: {
        revisionOf: original.id,
        nodeId: input.nodeId,
        from: previousKey,
        to: option.key,
        flowId,
        copiedSteps: planned.copy.length,
        stoppedRunIds,
        ...(input.decisionId ? { decisionId: input.decisionId } : {}),
      },
    });
    if (created.row.taskId) void this.#track(this.#linkRunToTask(created.row.taskId, created.row.id));
    const name = def?.name ?? 'Workflow';
    await this.#emit(created.row, { steps: [], run: true }, name);
    // the original's page shows "Revised in …"
    await this.#emit(original, { steps: [], run: true }, name);
    await this.completeStep(created.pointId, { status: 'succeeded', output: choice, log: `Continues along ${option.key}. ${option.label}` });
    return { run: (await this.view(created.row.id, name))!, stoppedRunIds, replayed: false };
  }

  /** Mark running/blocked steps (except `exceptId`) as interrupted; returns changed rows. */
  async #interruptActive(tx: Queryable, runId: Id, steps: StepRow[], exceptId: Id | null, reason: string, toAbort: Id[], status: 'failed' | 'skipped' = 'failed'): Promise<StepRow[]> {
    const out: StepRow[] = [];
    const ids: Id[] = [];
    for (const s of steps) {
      if (s.id === exceptId || !OPEN_STEP.has(s.status)) continue;
      const log = this.#takeLog(s.id);
      out.push(await store.updateStep(tx, s.id, { status, error: reason, appendLog: `${log}[${clock()}] ${reason}\n`, finished: true }));
      ids.push(s.id);
      toAbort.push(s.id);
    }
    if (ids.length) await store.cancelPendingApprovals(tx, runId, ids);
    return out;
  }

  async #abortStep(stepId: Id): Promise<void> {
    const a = this.#active.get(stepId);
    if (!a) return;
    this.#active.delete(stepId);
    a.controller.abort();
    for (const fn of a.cancelHooks) await Promise.resolve(fn()).catch((err: unknown) => this.#ctx.log.warn({ err, stepId }, 'cancel hook failed'));
  }

  // -------------------------------------------------------------------------------------------
  // approvals (gate rules card, PLAN §15.1 p.3a, p.12) & manual completion
  // -------------------------------------------------------------------------------------------

  /** Run, current approval step and its gate (no locks): to prefetch the evaluation context. */
  async #openGate(runId: Id, nodeId: string): Promise<{ run: RunRow; step: StepRow; approval: WorkflowApproval }> {
    const run = await store.getRunRow(this.#ctx.db, runId);
    if (!run) throw notFound(sm('runNotFound'));
    if (TERMINAL.has(run.status)) throw conflict(sm('runAlreadyFinished'));
    const step = (await store.latestSteps(this.#ctx.db, run.id)).find((s) => s.nodeId === nodeId);
    if (!step || step.nodeKind !== 'approval') throw notFound(sm('approvalGateNotFound'));
    const approval = await store.getApprovalForStep(this.#ctx.db, step.id);
    if (!approval) throw conflict(sm('gateNotWaitingDecision'));
    return { run, step, approval };
  }

  /** Lock-side validation shared by every gate transition. */
  async #lockGate(tx: Queryable, runId: Id, nodeId: string): Promise<{ run: RunRow; step: StepRow; approval: WorkflowApproval }> {
    const run = await store.getRunRow(tx, runId, { forUpdate: true });
    if (!run) throw notFound(sm('runNotFound'));
    if (TERMINAL.has(run.status)) throw conflict(sm('runAlreadyFinished'));
    const step = (await store.latestSteps(tx, run.id)).find((s) => s.nodeId === nodeId);
    if (!step || step.nodeKind !== 'approval') throw notFound(sm('approvalGateNotFound'));
    if (step.status !== 'running' && step.status !== 'blocked') throw conflict(sm('gateNotWaitingDecision'));
    const approval = await store.getApprovalForStep(tx, step.id, { forUpdate: true });
    if (!approval || approval.status !== 'pending') throw conflict(sm('gateNotWaitingDecision'));
    return { run, step, approval };
  }

  /** Close a gate whose card became green / that was rejected; returns the step outcome. */
  async #closeGate(
    tx: Queryable,
    ctx: { run: RunRow; step: StepRow; approval: WorkflowApproval; decisions: ApprovalDecisionEntry[]; card: GateCard; checklist: ChecklistItem[] },
    decision: 'approve' | 'reject',
    deciderId: Id,
    comment: string | null,
  ): Promise<StepOutcome> {
    const at = now();
    await store.updateApproval(tx, ctx.approval.id, {
      status: decision === 'approve' ? 'approved' : 'rejected',
      decisions: ctx.decisions,
      checklist: ctx.checklist,
      card: ctx.card,
      decidedBy: deciderId,
      comment,
      decided: true,
    });
    const user = await this.#ctx.identity.getUser(deciderId);
    const output: JsonObject = {
      decision,
      comment,
      decidedBy: deciderId,
      decidedByName: user?.name ?? null,
      decidedAt: at,
      decisions: toJson(ctx.decisions),
      rules: { satisfied: ctx.card.satisfied, ...cardSummary(ctx.card) },
    };
    const verb = decision === 'approve' ? 'Approved' : 'Rejected';
    const logLine = `${verb} by ${user?.name ?? deciderId}${comment ? `: ${comment}` : ''}${decision === 'approve' ? '; the rules card is met' : ''}`;
    if (decision === 'approve') return { status: 'succeeded', output, log: logLine };
    const graph = await this.graphFor(ctx.run.workflowId, ctx.run.workflowVersion);
    const idx = indexGraph(graph);
    const cfg = idx.nodes.get(ctx.step.nodeId)?.config['onReject'];
    const route = cfg === 'fail' ? false : rejectPathExists(idx, ctx.step.nodeId);
    return route ? { status: 'succeeded', output, log: logLine } : { status: 'failed', error: `Rejected${comment ? `: ${comment}` : ''}`, output, log: logLine };
  }

  async #emitCard(run: RunRow, nodeId: string, card: GateCard): Promise<void> {
    await this.#ctx.bus.emit(
      'workflow.gate.rules.changed',
      // the card's `criteria` items extend the contract kinds (see gate-rules.ts)
      { runId: run.id, nodeId, card },
      { audience: [{ topic: `workflow.run:${run.id}` }, { org: run.orgId }] },
    );
  }

  /**
   * A person decides on a gate. Every decision is recorded; the gate passes only when its rules
   * card is green (approvals of the right people, CI, checklist, artifacts …) and any eligible
   * person's rejection closes it. With independent review the work's authors cannot approve.
   * `checkedCriteria`: checklist items the approver confirms (omitted = approving confirms all).
   */
  async approveGate(input: { runId: Id; nodeId: string; decision: 'approve' | 'reject'; comment?: string; actingUserId: Id; checkedCriteria?: string[] }): Promise<WorkflowRunView> {
    const comment = input.comment?.trim() || null;
    const pre = await this.#openGate(input.runId, input.nodeId);
    const env = await gateEnv(this.#ctx, this.#ctx.db, pre.run, pre.approval, this.#ci);
    let emitted: { run: RunRow; card: GateCard } | null = null;
    const decided = await this.#track(
      this.#withLock(input.runId, async () => {
        const res = await this.#ctx.db.begin(async (tx) => {
          const { run, step, approval } = await this.#lockGate(tx, input.runId, input.nodeId);
          const role = env.members.roles.get(input.actingUserId) ?? (await this.#ctx.auth.getOrgRole(input.actingUserId, run.orgId));
          if (!role) throw forbidden(sm('noAccessRun'));
          const levels = levelsOf(approval);
          if (!gateDeciders({ approverIds: approval.approverIds, levels, roles: env.members.roles }).has(input.actingUserId)) {
            throw forbidden(sm('notApproverGate'));
          }
          if (approval.decisions.some((d) => d.userId === input.actingUserId)) throw conflict(sm('decisionAlreadyMadeGate'));
          if (input.decision === 'reject' && !comment) throw badRequest(sm('giveReasonRejection'));
          if (input.decision === 'approve') {
            const own = env.authors.filter((a) => a.userId === input.actingUserId);
            if (own.length && excludedAuthors({ levels, authors: env.authors }).has(input.actingUserId)) {
              throw forbidden(sm('cannotApproveOwnWorkGateNeeds'));
            }
            if (approval.requiredArtifacts.length) {
              const have = new Set((await store.listArtifacts(tx, run.id)).map((a) => a.name));
              const missing = approval.requiredArtifacts.filter((n) => !have.has(n));
              if (missing.length) throw badRequest(sm('missingRequiredArtifacts', { artifacts: missing.join(', ') }));
            }
          }
          const at = now();
          const decisions: ApprovalDecisionEntry[] = [...approval.decisions, { userId: input.actingUserId, decision: input.decision, comment, at }];
          const confirm = input.decision === 'approve' ? new Set(input.checkedCriteria ?? approval.checklist.map((c) => c.id)) : new Set<string>();
          const checklist = approval.checklist.map((c) => (!c.checkedBy && confirm.has(c.id) ? { ...c, checkedBy: input.actingUserId, checkedAt: at } : c));
          const freshEnv = { ...env, artifacts: new Set((await store.listArtifacts(tx, run.id)).map((a) => a.name)) };
          const card = evaluateStored(approval, freshEnv, { decisions, checklist });
          if (input.decision === 'reject' || card.satisfied) {
            const final = await this.#closeGate(tx, { run, step, approval, decisions, card, checklist }, input.decision, input.actingUserId, comment);
            return { run, step, final, card };
          }
          await store.updateApproval(tx, approval.id, { decisions, checklist, card });
          const needed = approversNeeded(approval);
          const fromApprovers = approval.approverIds.filter((id) => card.countedApproverIds.includes(id)).length;
          const upd = await store.updateStep(tx, step.id, {
            appendLog: `[${clock()}] Approval (${Math.min(fromApprovers, needed)}/${needed})${comment ? `: ${comment}` : ''}; waiting for: ${waitingFor(card).join(', ')}\n`,
          });
          return { run, step: upd, final: null as StepOutcome | null, card };
        });
        if (res.final) await this.#completeLocked(res.step.id, res.final);
        else await this.#emit(res.run, { steps: [res.step], run: false });
        emitted = { run: res.run, card: res.card };
        return res;
      }),
    );
    if (emitted) await this.#emitCard((emitted as { run: RunRow }).run, input.nodeId, (emitted as { card: GateCard }).card);
    // PLQ-608 (D66): the comment only to the run's participants
    await this.#toOrg(decided.run.orgId, 'workflow.approval.decided', { runId: input.runId, nodeId: input.nodeId, decision: input.decision, userId: input.actingUserId });
    await this.#ctx.bus.emit(
      'workflow.approval.decided',
      { runId: input.runId, nodeId: input.nodeId, decision: input.decision, userId: input.actingUserId, ...(comment ? { comment } : {}) },
      { audience: { topic: `workflow.run:${input.runId}` } },
    );
    await this.#ctx.audit({
      orgId: decided.run.orgId,
      actor: { kind: 'user', id: input.actingUserId },
      action: `workflow.approval.${input.decision}`,
      target: input.runId,
      data: { nodeId: input.nodeId, ...(comment ? { comment } : {}), rulesSatisfied: decided.card.satisfied },
    });
    return (await this.view(input.runId))!;
  }

  /**
   * PLAN §15.1 p.3a: an agent's decision on a gate. It is recorded as an opinion attributed to the
   * agent's owner and shown on the rules card, but it never counts toward a required human
   * approval (and so never passes or rejects the gate).
   */
  async decideGateAsAgent(input: { runId: Id; nodeId: string; agentId: Id; decision: 'approve' | 'reject'; comment?: string; onBehalfOfOwner?: boolean }): Promise<WorkflowRunView> {
    const comment = input.comment?.trim() || null;
    const pre = await this.#openGate(input.runId, input.nodeId);
    const agent = await this.#ctx.services
      .optional('agents')
      ?.getAgent(input.agentId)
      .catch(() => null);
    if (!agent || agent.orgId !== pre.run.orgId) throw notFound(sm('agentNotFound'));
    // an opinion from a run without the owner's authority (webhook, someone else's workflow…) is
    // the agent's alone: it is not presented as the owner's decision
    const ownerId = input.onBehalfOfOwner === false ? null : (agent.ownerId ?? agent.authorId ?? null);
    const env = await gateEnv(this.#ctx, this.#ctx.db, pre.run, pre.approval, this.#ci);
    const res = await this.#track(
      this.#withLock(input.runId, async () => {
        const out = await this.#ctx.db.begin(async (tx) => {
          const { run, step, approval } = await this.#lockGate(tx, input.runId, input.nodeId);
          const opinion: AgentOpinion = { agentId: agent.id, agentName: agent.name, ownerId, decision: input.decision, comment, at: now() };
          const agentOpinions = [...approval.agentOpinions.filter((o) => o.agentId !== agent.id), opinion];
          const card = evaluateStored(approval, env, { agentOpinions });
          await store.updateApproval(tx, approval.id, { agentOpinions, card });
          const owner = ownerId ? (env.members.names.get(ownerId) ?? 'the owner') : null;
          const upd = await store.updateStep(tx, step.id, {
            appendLog: `[${clock()}] Agent ${agent.name} ${input.decision === 'approve' ? 'approved' : 'rejected'}${comment ? `: ${comment}` : ''}; this is an opinion, not human approval${owner ? ` (on behalf of the owner: ${owner})` : ''}\n`,
          });
          return { run, step: upd, card };
        });
        await this.#emit(out.run, { steps: [out.step], run: false });
        return out;
      }),
    );
    await this.#emitCard(res.run, input.nodeId, res.card);
    await this.#ctx.audit({
      orgId: res.run.orgId,
      actor: { kind: 'agent', id: agent.id },
      action: `workflow.approval.agent_${input.decision}`,
      target: input.runId,
      data: { nodeId: input.nodeId, ownerId, counted: false, ...(comment ? { comment } : {}) },
    });
    return (await this.view(input.runId))!;
  }

  /** Tick / untick an item of the gate's criteria checklist (approvers, required people, admins). */
  async setGateCriterion(input: { runId: Id; nodeId: string; itemId: string; checked: boolean; actingUserId: Id }): Promise<WorkflowRunView> {
    const pre = await this.#openGate(input.runId, input.nodeId);
    const env = await gateEnv(this.#ctx, this.#ctx.db, pre.run, pre.approval, this.#ci);
    await this.#gateChange(input.runId, input.nodeId, env, (approval) => {
      if (!gateDeciders({ approverIds: approval.approverIds, levels: levelsOf(approval), roles: env.members.roles }).has(input.actingUserId)) {
        throw forbidden(sm('criteriaConfirmedApproverGate'));
      }
      if (!approval.checklist.some((c) => c.id === input.itemId)) throw notFound(sm('criterionNotFound'));
      const at = now();
      return {
        checklist: approval.checklist.map((c) =>
          c.id === input.itemId ? (input.checked ? { ...c, checkedBy: c.checkedBy ?? input.actingUserId, checkedAt: c.checkedAt ?? at } : { ...c, checkedBy: null, checkedAt: null }) : c,
        ),
      };
    });
    return (await this.view(input.runId))!;
  }

  /** Re-evaluate a gate's card (CI states, artifacts, assignee …); `freshCi` skips the CI cache. */
  async refreshGate(input: { runId: Id; nodeId: string; freshCi?: boolean }): Promise<WorkflowRunView> {
    const pre = await this.#openGate(input.runId, input.nodeId);
    if (pre.approval.status === 'pending') {
      const env = await gateEnv(this.#ctx, this.#ctx.db, pre.run, pre.approval, this.#ci, { freshCi: input.freshCi ?? false });
      await this.#gateChange(input.runId, input.nodeId, env, () => ({})).catch((err: unknown) => {
        // the gate closed meanwhile: nothing to refresh
        if (!(err instanceof Error && /is not waiting for a decision|already finished/.test(err.message))) throw err;
      });
    }
    return (await this.view(input.runId))!;
  }

  /** Evaluate and store the card of a freshly opened gate (called by the approval executor). */
  async #refreshGateById(approvalId: Id): Promise<void> {
    const approval = await store.getApproval(this.#ctx.db, approvalId);
    if (!approval || approval.status !== 'pending') return;
    const run = await store.getRunRow(this.#ctx.db, approval.runId);
    if (!run) return;
    const env = await gateEnv(this.#ctx, this.#ctx.db, run, approval, this.#ci);
    const card = evaluateStored(approval, env);
    await store.updateApproval(this.#ctx.db, approval.id, { card });
    await this.#emitCard(run, approval.nodeId, card);
  }

  /**
   * Apply a change to a pending gate under the run lock, re-evaluate the card and close the gate
   * when it became green (the last approver's decision then counts as the gate's decision).
   */
  async #gateChange(runId: Id, nodeId: string, env: GateEnv, change: (approval: WorkflowApproval) => { checklist?: ChecklistItem[] }): Promise<void> {
    let emitted: { run: RunRow; card: GateCard; changed: boolean } | null = null;
    await this.#track(
      this.#withLock(runId, async () => {
        const res = await this.#ctx.db.begin(async (tx) => {
          const { run, step, approval } = await this.#lockGate(tx, runId, nodeId);
          const patch = change(approval);
          const checklist = patch.checklist ?? approval.checklist;
          const freshEnv = { ...env, artifacts: new Set((await store.listArtifacts(tx, run.id)).map((a) => a.name)) };
          const card = evaluateStored(approval, freshEnv, { checklist });
          const changed = JSON.stringify(card.requirements) !== JSON.stringify(approval.card?.requirements ?? null);
          const lastApprover = [...approval.decisions].reverse().find((d) => d.decision === 'approve' && card.countedApproverIds.includes(d.userId));
          if (card.satisfied && lastApprover) {
            const final = await this.#closeGate(tx, { run, step, approval, decisions: approval.decisions, card, checklist }, 'approve', lastApprover.userId, lastApprover.comment);
            return { run, step, final, card, changed: true };
          }
          await store.updateApproval(tx, approval.id, { checklist, card });
          return { run, step, final: null as StepOutcome | null, card, changed };
        });
        if (res.final) await this.#completeLocked(res.step.id, res.final);
        emitted = { run: res.run, card: res.card, changed: res.changed };
      }),
    );
    const e = emitted as { run: RunRow; card: GateCard; changed: boolean } | null;
    if (e?.changed) await this.#emitCard(e.run, nodeId, e.card);
  }

  /** Re-check pending gates with CI requirements (GitHub checks change without a decision). */
  async pollCiGates(): Promise<number> {
    if (this.#closed) return 0;
    let n = 0;
    for (const g of await store.listPendingCiApprovals(this.#ctx.db)) {
      const approval = await store.getApproval(this.#ctx.db, g.id);
      const run = approval ? await store.getRunRow(this.#ctx.db, approval.runId) : null;
      if (!approval || !run || TERMINAL.has(run.status)) continue;
      try {
        await this.refreshGate({ runId: run.id, nodeId: approval.nodeId, freshCi: true });
        n++;
      } catch (err) {
        this.#ctx.log.warn({ err, runId: run.id, nodeId: approval.nodeId }, 'gate CI re-check failed');
      }
    }
    return n;
  }

  startGatePolling(intervalMs: number): void {
    if (this.#gateTimer || intervalMs <= 0) return;
    this.#gateTimer = setInterval(() => void this.#track(this.pollCiGates()).catch(() => {}), intervalMs);
    this.#gateTimer.unref?.();
  }

  /** Who may decide on a gate and why not (UI explanation for the viewer). */
  async gateAccess(approval: WorkflowApproval, run: RunRow, userId: Id): Promise<{ canDecide: boolean; canApprove: boolean; reason: string | null }> {
    if (approval.status !== 'pending') return { canDecide: false, canApprove: false, reason: null };
    const [members, authors] = await Promise.all([memberMaps(this.#ctx, run.orgId), gateAuthors(this.#ctx, run)]);
    const levels = levelsOf(approval);
    if (!gateDeciders({ approverIds: approval.approverIds, levels, roles: members.roles }).has(userId)) {
      return { canDecide: false, canApprove: false, reason: 'You are not an approver of this gate.' };
    }
    if (approval.decisions.some((d) => d.userId === userId)) return { canDecide: false, canApprove: false, reason: 'Your decision is already recorded.' };
    if (excludedAuthors({ levels, authors }).has(userId)) {
      const why = authors.filter((a) => a.userId === userId).map((a) => (a.reason === 'starter' ? 'you started this run' : 'you are assigned to the task'));
      return { canDecide: true, canApprove: false, reason: `You cannot approve your own work (${why.join(', ')}); the gate needs an independent review. You can reject it.` };
    }
    return { canDecide: true, canApprove: true, reason: null };
  }

  /**
   * Cards of the open gates of a task: gates of runs linked to the task and, when the task is
   * linked to a GitHub pull request (its source URL), gates that check that PR.
   */
  async gateCardsForTask(orgId: Id, taskId: Id): Promise<GateCardEntry[]> {
    const gates = await store.listPendingApprovals(this.#ctx.db, orgId, { all: true, taskId });
    const out: GateCardEntry[] = gates
      .filter((g) => g.card)
      .map((g) => ({
        runId: g.runId,
        nodeId: g.nodeId,
        title: g.title,
        workflowName: g.workflowName,
        card: g.card!,
        ...(g.ciTarget?.pullNumber && g.ciTarget.repo ? { pullRequest: { repo: g.ciTarget.repo, number: g.ciTarget.pullNumber } } : {}),
      }));
    const task = await this.#ctx.services
      .optional('tasks')
      ?.getTask(taskId)
      .catch(() => null);
    const pr = task && task.orgId === orgId ? pullRequestOfTask(task) : null;
    if (pr) {
      for (const g of await this.gateCardsForPullRequest(orgId, pr.repo, pr.number)) {
        if (!out.some((x) => x.runId === g.runId && x.nodeId === g.nodeId)) out.push(g);
      }
    }
    return out;
  }

  /** Cards of the open gates that check a pull request (PR context). */
  async gateCardsForPullRequest(orgId: Id, repo: string, number: number): Promise<GateCardEntry[]> {
    const gates = await store.listPendingApprovals(this.#ctx.db, orgId, { all: true });
    return gates
      .filter((g) => g.card && g.ciTarget?.pullNumber === number && (g.ciTarget.repo ?? '').toLowerCase() === repo.toLowerCase())
      .map((g) => ({ runId: g.runId, nodeId: g.nodeId, title: g.title, workflowName: g.workflowName, card: g.card!, pullRequest: { repo: g.ciTarget!.repo!, number } }));
  }

  /** Manually finish a blocked human_task (or mark it failed). */
  async completeHumanTask(input: { runId: Id; nodeId: string; actingUserId: Id; comment?: string; failed?: boolean }): Promise<WorkflowRunView> {
    const latest = await store.latestSteps(this.#ctx.db, input.runId);
    const step = latest.find((s) => s.nodeId === input.nodeId);
    if (!step || step.nodeKind !== 'human_task') throw notFound(sm('taskNotFoundRun'));
    if (step.status !== 'blocked' && step.status !== 'running') throw conflict(sm('stepNotWaitingDone'));
    const user = await this.#ctx.identity.getUser(input.actingUserId);
    const comment = input.comment?.trim() || null;
    const output: JsonObject = { ...(step.output ?? {}), completedBy: input.actingUserId, completedByName: user?.name ?? null, comment };
    await this.#track(
      this.#withLock(input.runId, () =>
        this.#completeLocked(
          step.id,
          input.failed
            ? { status: 'failed', error: comment ? `Not done: ${comment}` : 'Marked as not done', output }
            : { status: 'succeeded', output, log: `Marked as done by ${user?.name ?? input.actingUserId}${comment ? `: ${comment}` : ''}` },
        ),
      ),
    );
    return (await this.view(input.runId))!;
  }

  /**
   * Human override for an agent / action step that failed or is still waiting (e.g. the acting
   * user has no Claude account connected): a person provides the result by hand and the run
   * continues as if the step succeeded. The text becomes `output.result` (+ fields of a trailing
   * ```json block) and is saved as the node's artifact when the node declares one.
   */
  async completeStepManually(input: { runId: Id; nodeId: string; actingUserId: Id; output: string; comment?: string }): Promise<WorkflowRunView> {
    const text = input.output.trim();
    if (!text) throw badRequest(sm('giveStepResult'));
    const user = await this.#ctx.identity.getUser(input.actingUserId);
    const who = user?.name ?? input.actingUserId;
    await this.#track(
      this.#withLock(input.runId, async () => {
        const prepared = await this.#ctx.db.begin(async (tx) => {
          const run = await store.getRunRow(tx, input.runId, { forUpdate: true });
          if (!run) throw notFound(sm('runNotFound'));
          if (run.status === 'succeeded' || run.status === 'cancelled') throw conflict(sm('runAlreadyFinished'));
          const latest = await store.latestSteps(tx, run.id);
          const step = latest.find((st) => st.nodeId === input.nodeId);
          if (!step || (step.nodeKind !== 'agent' && step.nodeKind !== 'action')) throw notFound(sm('agentActionStepNotFoundRun'));
          if (step.status !== 'failed' && !OPEN_STEP.has(step.status)) throw conflict(sm('stepDoesNotNeedFilled'));
          let target = step;
          const changed: StepRow[] = [];
          if (step.status === 'failed') {
            // a failed step is final: open a fresh attempt and (re)activate the run
            const [fresh] = await store.insertSteps(tx, run.id, [{ nodeId: step.nodeId, nodeKind: step.nodeKind, attempt: step.attempt + 1, log: `[${clock()}] Filled in by hand\n` }]);
            target = (await store.updateStep(tx, fresh!.id, { status: 'running', started: true }))!;
            changed.push(target);
          } else {
            this.#active.get(step.id)?.controller.abort();
          }
          const updatedRun = run.status === 'running' ? run : await store.updateRun(tx, run.id, { status: 'running', error: null, finished: null });
          return { run: updatedRun, step: target, changed };
        });
        await this.#emit(prepared.run, { steps: prepared.changed, run: true });

        const graph = await this.graphFor(prepared.run.workflowId, prepared.run.workflowVersion);
        const idx = indexGraph(graph);
        const node = idx.nodes.get(input.nodeId);
        const output: JsonObject = { ...(extractJsonBlock(text) ?? {}), result: text, manual: true, completedBy: input.actingUserId, completedByName: user?.name ?? null };
        if (input.comment?.trim()) output['comment'] = input.comment.trim();
        if (node) {
          const latest = await store.latestSteps(this.#ctx.db, prepared.run.id);
          const scope = await this.buildScope(this.#ctx.db, prepared.run, latest, idx, await this.#workflowName(prepared.run.workflowId));
          const spec = artifactSpec(renderInput(node, scope).input, node);
          if (spec) {
            const art = await this.saveArtifact({
              runId: prepared.run.id,
              stepId: prepared.step.id,
              nodeId: node.id,
              name: spec.name,
              title: spec.title,
              body: text,
              docType: spec.docType,
              author: { kind: 'user', id: input.actingUserId },
            });
            output['artifact'] = { id: art.id, name: art.name, docId: art.docId };
          }
        }
        await this.#completeLocked(prepared.step.id, {
          status: 'succeeded',
          output,
          log: `Result filled in by hand by ${who}${input.comment?.trim() ? `: ${input.comment.trim()}` : ''}`,
        });
        await this.#ctx.audit({
          orgId: prepared.run.orgId,
          actor: { kind: 'user', id: input.actingUserId },
          action: 'workflow.step.completed_manually',
          target: prepared.step.id,
          data: { runId: prepared.run.id, nodeId: input.nodeId },
        });
      }),
    );
    return (await this.view(input.runId))!;
  }

  /**
   * Decide a `needs_review` step ("Review manually"): `accept` = the effect happened / the output
   * is fine → the step succeeds and the run continues; `retry` = run the step again (same
   * idempotency key, so an integration that can tell skips an effect that exists after all);
   * `reject` = the step fails (and with it the run).
   */
  async reviewStep(input: { runId: Id; nodeId: string; decision: 'accept' | 'reject' | 'retry'; comment?: string; actingUserId: Id }): Promise<WorkflowRunView> {
    const comment = input.comment?.trim() || null;
    const user = await this.#ctx.identity.getUser(input.actingUserId);
    const who = user?.name ?? input.actingUserId;
    const orgId = await this.#track(
      this.#withLock(input.runId, async () => {
        const prepared = await this.#ctx.db.begin(async (tx) => {
          const run = await store.getRunRow(tx, input.runId, { forUpdate: true });
          if (!run) throw notFound(sm('runNotFound'));
          if (TERMINAL.has(run.status)) throw conflict(sm('runAlreadyFinished'));
          const step = (await store.latestSteps(tx, run.id)).find((st) => st.nodeId === input.nodeId);
          if (!step || step.status !== 'needs_review') throw conflict(sm('stepNotWaitingReview'));
          if (input.decision === 'reject' && !comment) throw badRequest(sm('giveReasonRejection'));
          const review: WorkflowStepReview = {
            ...(step.review ?? { reason: '', requestedAt: now() }),
            decision: input.decision,
            decidedBy: input.actingUserId,
            decidedAt: now(),
            ...(comment ? { comment } : {}),
          };
          const reviewed = await store.updateStep(tx, step.id, { review });
          if (input.decision !== 'retry') return { run, step: reviewed, changed: [] as StepRow[] };
          // a fresh attempt that inherits the key; the planner starts it (its incoming edges are taken)
          const closed = await store.updateStep(tx, step.id, {
            status: 'failed',
            error: 'Retried after review',
            appendLog: `[${clock()}] Retry after review by ${who}${comment ? `: ${comment}` : ''}\n`,
            finished: true,
          });
          const [fresh] = await store.insertSteps(tx, run.id, [
            { nodeId: step.nodeId, nodeKind: step.nodeKind, attempt: step.attempt + 1, idempotencyKey: step.idempotencyKey, log: `[${clock()}] Retry after review\n` },
          ]);
          const updatedRun = await store.updateRun(tx, run.id, { status: 'running' });
          return { run: updatedRun, step: closed, changed: [closed, fresh!] };
        });
        if (input.decision === 'retry') {
          await this.#emit(prepared.run, { steps: prepared.changed, run: true });
          await this.#advanceLocked(prepared.run.id);
        } else if (input.decision === 'accept') {
          await this.#completeLocked(prepared.step.id, {
            status: 'succeeded',
            output: { ...(prepared.step.output ?? {}), manual: true, reviewedBy: input.actingUserId, reviewedByName: user?.name ?? null, ...(comment ? { comment } : {}) },
            log: `Marked as done by ${who}${comment ? `: ${comment}` : ''}`,
          });
        } else {
          await this.#completeLocked(prepared.step.id, { status: 'failed', error: `Rejected after review: ${comment}`, log: `Rejected by ${who}` });
        }
        return prepared.run.orgId;
      }),
    );
    await this.#toOrg(orgId, 'workflow.review.decided', { runId: input.runId, nodeId: input.nodeId, decision: input.decision, userId: input.actingUserId });
    await this.#ctx.bus.emit(
      'workflow.review.decided',
      { runId: input.runId, nodeId: input.nodeId, decision: input.decision, userId: input.actingUserId, ...(comment ? { comment } : {}) },
      { audience: { topic: `workflow.run:${input.runId}` } },
    );
    await this.#ctx.audit({
      orgId,
      actor: { kind: 'user', id: input.actingUserId },
      action: `workflow.review.${input.decision}`,
      target: input.runId,
      data: { nodeId: input.nodeId, ...(comment ? { comment } : {}) },
    });
    return (await this.view(input.runId))!;
  }

  /** Bus hook: a task linked to a blocked human_task changed. */
  async onTaskChanged(task: Task): Promise<void> {
    const rows = await this.#ctx.db<StepRow[]>`
      SELECT * FROM workflow_steps WHERE status = 'blocked' AND node_kind = 'human_task' AND meta->>'taskId' = ${task.id}`;
    for (const step of rows) {
      const run = await store.getRunRow(this.#ctx.db, step.runId);
      if (!run) continue;
      const graph = await this.graphFor(run.workflowId, run.workflowVersion);
      const node = indexGraph(graph).nodes.get(step.nodeId);
      const doneStatuses = Array.isArray(node?.config['doneStatuses']) ? (node.config['doneStatuses'] as unknown[]).map(String) : ['done'];
      if (!doneStatuses.includes(String(task.status))) continue;
      await this.completeStep(step.id, {
        status: 'succeeded',
        output: { ...(step.output ?? {}), taskId: task.id, taskStatus: String(task.status) },
        log: `Task #${task.number} finished (${task.status})`,
      });
    }
  }

  async onTaskDeleted(taskId: Id): Promise<void> {
    const rows = await this.#ctx.db<StepRow[]>`
      SELECT * FROM workflow_steps WHERE status = 'blocked' AND node_kind = 'human_task' AND meta->>'taskId' = ${taskId}`;
    for (const step of rows) await this.completeStep(step.id, { status: 'failed', error: 'The linked task was deleted' });
  }

  // -------------------------------------------------------------------------------------------
  // artifacts
  // -------------------------------------------------------------------------------------------

  async saveArtifact(input: { runId: Id; stepId: Id | null; nodeId: string | null; name: string; title: string; body: string; author: Actor; docType?: KnowledgeDocType }): Promise<WorkflowArtifact> {
    const run = await store.getRunRow(this.#ctx.db, input.runId);
    if (!run) throw notFound(sm('runNotFound'));
    const knowledge = this.#ctx.services.optional('knowledge');
    let docId: Id | null = null;
    if (knowledge) {
      try {
        const doc = await knowledge.write({
          scope: run.projectId ? { kind: 'project', orgId: run.orgId, projectId: run.projectId } : { kind: 'org', orgId: run.orgId },
          type: input.docType ?? 'artifact',
          title: input.title,
          body: input.body,
          tags: ['workflow', 'artifact', `artifact:${input.name}`],
          author: input.author,
        });
        docId = doc.id;
      } catch (err) {
        this.#ctx.log.warn({ err, runId: input.runId }, 'saving artifact to knowledge failed; keeping it inline');
      }
    }
    const artifact = await store.insertArtifact(this.#ctx.db, {
      runId: input.runId,
      stepId: input.stepId,
      nodeId: input.nodeId,
      name: input.name,
      title: input.title,
      docId,
      // kept even when stored in knowledge: {{artifacts.<name>}} renders the content
      body: input.body,
      createdBy: input.author,
    });
    await this.#ctx.bus.emit('workflow.artifact.created', { runId: input.runId, artifact }, { audience: { topic: `workflow.run:${input.runId}` } });
    // artifact requirements on open gates of the run
    for (const a of await store.listApprovals(this.#ctx.db, input.runId)) {
      if (a.status === 'pending' && a.card) void this.#track(this.refreshGate({ runId: input.runId, nodeId: a.nodeId }).catch(() => {}));
    }
    if (docId && run.taskId) void this.#track(this.#linkDocToTask(run.taskId, docId));
    return artifact;
  }

  async #linkDocToTask(taskId: Id, docId: Id): Promise<void> {
    const tasks = this.#ctx.services.optional('tasks');
    if (!tasks) return;
    try {
      const task = await tasks.getTask(taskId);
      if (!task || task.links.some((l) => l.kind === 'knowledge' && l.docId === docId)) return;
      await tasks.updateTask(taskId, { links: [...task.links, { kind: 'knowledge', docId }] }, { kind: 'system' });
    } catch (err) {
      this.#ctx.log.warn({ err, taskId, docId }, 'linking artifact to task failed');
    }
  }

  // -------------------------------------------------------------------------------------------
  // cancel / retry / recovery
  // -------------------------------------------------------------------------------------------

  async cancelRun(input: { runId: Id; actingUserId: Id | null; reason?: string }): Promise<WorkflowRunView> {
    const toAbort: Id[] = [];
    await this.#track(
      this.#withLock(input.runId, async () => {
        const res = await this.#ctx.db.begin(async (tx) => {
          const run = await store.getRunRow(tx, input.runId, { forUpdate: true });
          if (!run) throw notFound(sm('runNotFound'));
          if (TERMINAL.has(run.status)) throw conflict(sm('runAlreadyFinished'));
          const latest = await store.latestSteps(tx, run.id);
          const reason = input.reason?.trim() || 'Cancelled';
          const changed = await this.#interruptActive(tx, run.id, latest, null, reason, toAbort);
          await store.cancelPendingApprovals(tx, run.id);
          const updated = await store.updateRun(tx, run.id, { status: 'cancelled', error: reason, finished: true });
          return { run: updated, changed };
        });
        for (const id of toAbort) await this.#abortStep(id);
        await this.#emit(res.run, { steps: res.changed, run: true });
        await this.#ctx.audit({
          orgId: res.run.orgId,
          actor: input.actingUserId ? { kind: 'user', id: input.actingUserId } : { kind: 'system' },
          action: 'workflow.run.cancelled',
          target: input.runId,
        });
      }),
    );
    return (await this.view(input.runId))!;
  }

  /** Retry a failed / cancelled run: failed steps get a fresh attempt and the run continues. */
  /**
   * PLQ-414: an agent step waits (`blocked`, `meta.payerBlocked`) because the payer has no account
   * or no limit left; an accepted handoff (`stepExecutors[nodeId]`) starts it again: a fresh
   * attempt with a new idempotency key (the blocked agent run is finished).
   */
  /**
   * PLQ-561 PR 7 (D57): the payer or an admin decided the flow budget stop of this workflow run
   * (`agent.flow_budget.decided`). `continue`: every step parked at the budget starts again as a
   * new attempt (it checks the raised budget first); `end`: the run is cancelled.
   */
  async onFlowBudgetDecided(input: { workflowRunId: Id; action: 'continue' | 'end'; decidedBy: Id | null }): Promise<void> {
    if (input.action === 'end') {
      const run = await store.getRunRow(this.#ctx.db, input.workflowRunId);
      if (!run || TERMINAL.has(run.status)) return;
      await this.cancelRun({ runId: run.id, actingUserId: input.decidedBy, reason: 'The flow reached its "Decide and report" budget and was ended' });
      return;
    }
    await this.#track(
      this.#withLock(input.workflowRunId, async () => {
        const res = await this.#ctx.db.begin(async (tx) => {
          const run = await store.getRunRow(tx, input.workflowRunId, { forUpdate: true });
          if (!run || TERMINAL.has(run.status)) return null;
          const parked = (await store.latestSteps(tx, run.id)).filter((st) => st.status === 'blocked' && st.meta?.['flowBudgetParked'] === true);
          if (!parked.length) return null;
          const changed: StepRow[] = [];
          for (const step of parked) {
            changed.push(await store.updateStep(tx, step.id, { status: 'failed', error: 'Parked at the flow budget', appendLog: `[${clock()}] The flow continues\n`, finished: true }));
            const [fresh] = await store.insertSteps(tx, run.id, [
              { nodeId: step.nodeId, nodeKind: step.nodeKind, attempt: step.attempt + 1, log: `[${clock()}] Continued after the flow budget stop\n` },
            ]);
            changed.push(step.meta['reviewCarry'] ? await store.updateStep(tx, fresh!.id, { meta: { reviewCarry: step.meta['reviewCarry'] } }) : fresh!);
          }
          const updated = await store.updateRun(tx, run.id, { status: 'running' });
          return { run: updated, changed };
        });
        if (!res) return;
        await this.#emit(res.run, { steps: res.changed, run: true });
        await this.#advanceLocked(res.run.id);
      }),
    );
  }

  // -------------------------------------------------------------------------------------------
  // PLQ-574 (D60, a1): unattended steps waiting for the author's device
  // -------------------------------------------------------------------------------------------

  /** A newer schedule occurrence joins the waiting run of the same schedule (no second run). */
  async #foldIntoWaitingRun(workflowId: Id, sourceId: string | null): Promise<WorkflowRunView | null> {
    const res = await this.#ctx.db.begin(async (tx) => {
      const waiting = await store.scheduleRunWaitingForRunner(tx, workflowId, sourceId);
      if (!waiting) return null;
      const run = await store.getRunRow(tx, waiting.runId, { forUpdate: true });
      const hold = parseRunnerHold(waiting.meta['runnerHold']);
      if (!run || TERMINAL.has(run.status) || !hold || hold.state !== 'waiting') return null;
      const next: RunnerHold = { ...hold, coalesced: (hold.coalesced ?? 0) + 1 };
      const info = { runnerHold: next as unknown as JsonObject };
      const step = await store.updateStep(tx, waiting.stepId, {
        meta: info,
        output: { ...((await store.getStep(tx, waiting.stepId))?.output ?? {}), ...info },
        appendLog: `[${clock()}] Another scheduled occurrence came while this run waits for a device: it runs once, here\n`,
      });
      return { run, step };
    });
    if (!res) return null;
    await this.#emit(res.run, { steps: [res.step], run: false });
    return (await this.view(res.run.id))!;
  }

  /**
   * A device of `ownerId` came online: every step of their runs in the org that waits for a runner
   * (this device, or any of theirs) gets a fresh attempt; the executor resolves the runner again
   * (the device now reports its sandbox and network restriction, b1). The first deadline and the
   * folded occurrences carry over.
   */
  async resumeRunnerHolds(device: { id: Id; ownerId: Id; orgId: Id }): Promise<number> {
    const held = await store.runnerHeldSteps(this.#ctx.db, { orgId: device.orgId, payerId: device.ownerId });
    let resumed = 0;
    for (const h of held) {
      const hold = parseRunnerHold(h.hold);
      if (!hold || hold.state !== 'waiting' || (!hold.anyDevice && hold.deviceId !== device.id)) continue;
      const ok = await this.#restartHeldStep(h.runId, h.nodeId, {
        reason: 'A device of the author came online',
        log: 'The device is online: the step starts again',
        carry: { runnerDeadline: hold.deadline, ...(hold.coalesced ? { runnerCoalesced: hold.coalesced } : {}) },
        only: 'waiting',
      });
      if (ok) resumed++;
    }
    return resumed;
  }

  /** Waits past their deadline become `blocked` (`timeout`) and the payer is told (Notice Island). */
  async expireRunnerHolds(at: Date = new Date()): Promise<number> {
    let expired = 0;
    for (const h of await store.runnerHeldSteps(this.#ctx.db)) {
      const blocked = expiredRunnerHold(parseRunnerHold(h.hold), at);
      if (!blocked) continue;
      const res = await this.#withLock(h.runId, () =>
        this.#ctx.db.begin(async (tx) => {
          const run = await store.getRunRow(tx, h.runId, { forUpdate: true });
          const step = await store.getStep(tx, h.stepId);
          if (!run || TERMINAL.has(run.status) || !step || step.status !== 'blocked' || !expiredRunnerHold(parseRunnerHold(step.meta['runnerHold']), at)) return null;
          const info = { runnerHold: blocked as unknown as JsonObject };
          const updated = await store.updateStep(tx, step.id, {
            meta: info,
            output: { ...(step.output ?? {}), ...info },
            appendLog: `[${clock()}] No device of the author came online within 24 hours: the step is blocked; hand it off or try again\n`,
          });
          return { run, step: updated };
        }),
      );
      if (!res) continue;
      expired++;
      await this.#emit(res.run, { steps: [res.step], run: false });
      if (res.run.actingUserId) {
        const def = await store.getDefinition(this.#ctx.db, res.run.workflowId);
        const node = def?.graph.nodes.find((n) => n.id === h.nodeId);
        await notifyRunnerBlocked(this.#ctx, { runId: res.run.id, payerId: res.run.actingUserId, title: `${def?.name ?? 'Workflow'}: ${node?.label || h.nodeId}`, hold: blocked });
      }
    }
    return expired;
  }

  /** "Try again" on a step blocked without a runner (after adding a device or changing "Where to run"). */
  async retryRunnerHold(input: { runId: Id; nodeId: string; actingUserId: Id }): Promise<boolean> {
    const ok = await this.#restartHeldStep(input.runId, input.nodeId, { reason: 'Tried again', log: 'Tried again by a person', carry: {}, only: 'any' });
    if (ok) {
      const run = await store.getRunRow(this.#ctx.db, input.runId);
      if (run) await this.#ctx.audit({ orgId: run.orgId, actor: { kind: 'user', id: input.actingUserId }, action: 'workflow.step.runner_retried', target: run.id, data: { nodeId: input.nodeId } });
    }
    return ok;
  }

  /** The periodic deadline sweep (a1); `intervalMs <= 0` = off. */
  startRunnerHoldSweep(intervalMs: number): void {
    if (this.#holdTimer || intervalMs <= 0) return;
    this.#holdTimer = setInterval(() => void this.#track(this.expireRunnerHolds()).catch(() => {}), intervalMs);
    this.#holdTimer.unref?.();
  }

  async #restartHeldStep(runId: Id, nodeId: string, opts: { reason: string; log: string; carry: JsonObject; only: 'waiting' | 'any' }): Promise<boolean> {
    return this.#track(
      this.#withLock(runId, async () => {
        const res = await this.#ctx.db.begin(async (tx) => {
          const run = await store.getRunRow(tx, runId, { forUpdate: true });
          if (!run || TERMINAL.has(run.status)) return null;
          const step = (await store.latestSteps(tx, run.id)).find((st) => st.nodeId === nodeId);
          const hold = step ? parseRunnerHold(step.meta['runnerHold']) : null;
          if (!step || step.status !== 'blocked' || !hold || (opts.only === 'waiting' && hold.state !== 'waiting')) return null;
          const closed = await store.updateStep(tx, step.id, { status: 'failed', error: opts.reason, appendLog: `[${clock()}] ${opts.log}\n`, finished: true });
          const [inserted] = await store.insertSteps(tx, run.id, [{ nodeId: step.nodeId, nodeKind: step.nodeKind, attempt: step.attempt + 1, log: `[${clock()}] ${opts.log}\n` }]);
          const meta: JsonObject = { ...opts.carry, ...(step.meta['reviewCarry'] ? { reviewCarry: step.meta['reviewCarry'] } : {}) };
          const fresh = Object.keys(meta).length ? await store.updateStep(tx, inserted!.id, { meta }) : inserted!;
          const updated = await store.updateRun(tx, run.id, { status: 'running' });
          return { run: updated, changed: [closed, fresh] };
        });
        if (!res) return false;
        await this.#emit(res.run, { steps: res.changed, run: true });
        await this.#advanceLocked(res.run.id);
        return true;
      }),
    );
  }

  async resumePayerBlockedStep(input: { runId: Id; nodeId: string; actingUserId: Id }): Promise<boolean> {
    return this.#track(
      this.#withLock(input.runId, async () => {
        const res = await this.#ctx.db.begin(async (tx) => {
          const run = await store.getRunRow(tx, input.runId, { forUpdate: true });
          if (!run || TERMINAL.has(run.status)) return null;
          const step = (await store.latestSteps(tx, run.id)).find((st) => st.nodeId === input.nodeId);
          // PLQ-574: a step waiting for the author's device may be handed off too (a1)
          if (!step || step.status !== 'blocked' || (!step.meta?.['payerBlocked'] && !step.meta?.['runnerHold'])) return null;
          const closed = await store.updateStep(tx, step.id, {
            status: 'failed',
            error: 'Handed off to another person',
            appendLog: `[${clock()}] Handed off; the step starts on the executor account\n`,
            finished: true,
          });
          const [inserted] = await store.insertSteps(tx, run.id, [{ nodeId: step.nodeId, nodeKind: step.nodeKind, attempt: step.attempt + 1, log: `[${clock()}] Retry after the handoff\n` }]);
          // PLQ-541: a multi-model review keeps the reviews that already finished
          const fresh = step.meta['reviewCarry'] ? await store.updateStep(tx, inserted!.id, { meta: { reviewCarry: step.meta['reviewCarry'] } }) : inserted!;
          const updated = await store.updateRun(tx, run.id, { status: 'running' });
          return { run: updated, changed: [closed, fresh] };
        });
        if (!res) return false;
        await this.#emit(res.run, { steps: res.changed, run: true });
        await this.#advanceLocked(res.run.id);
        return true;
      }),
    );
  }

  /**
   * PLQ-541 (D52): a person skips one blocked reviewer of a multi-model review. The step gets a
   * fresh attempt that keeps the finished reviews, leaves this reviewer out and runs the others
   * again (on the same payer: a reviewer still blocked waits again).
   */
  async skipReviewer(input: { runId: Id; nodeId: string; index: number; actingUserId: Id }): Promise<void> {
    await this.#track(
      this.#withLock(input.runId, async () => {
        const res = await this.#ctx.db.begin(async (tx) => {
          const run = await store.getRunRow(tx, input.runId, { forUpdate: true });
          if (!run || TERMINAL.has(run.status)) throw conflict(sm('reviewerNotWaiting'));
          const step = (await store.latestSteps(tx, run.id)).find((st) => st.nodeId === input.nodeId);
          const blocked = Array.isArray(step?.meta['blockedReviewers']) ? (step.meta['blockedReviewers'] as { index?: unknown; provider?: unknown; model?: unknown }[]) : [];
          const reviewer = blocked.find((r) => r.index === input.index);
          if (!step || step.status !== 'blocked' || !reviewer) throw conflict(sm('reviewerNotWaiting'));
          const carry = (step.meta['reviewCarry'] ?? {}) as { results?: unknown[]; skipped?: unknown[] };
          const skipped = [
            ...(Array.isArray(carry.skipped) ? carry.skipped : []),
            { index: input.index, provider: typeof reviewer.provider === 'string' ? reviewer.provider : '', model: typeof reviewer.model === 'string' ? reviewer.model : null },
          ];
          const closed = await store.updateStep(tx, step.id, {
            status: 'failed',
            error: 'A reviewer was skipped',
            appendLog: `[${clock()}] Reviewer ${input.index + 1} skipped by a person\n`,
            finished: true,
          });
          const [inserted] = await store.insertSteps(tx, run.id, [
            { nodeId: step.nodeId, nodeKind: step.nodeKind, attempt: step.attempt + 1, log: `[${clock()}] Continues without reviewer ${input.index + 1}\n` },
          ]);
          const fresh = await store.updateStep(tx, inserted!.id, { meta: { reviewCarry: { results: Array.isArray(carry.results) ? carry.results : [], skipped } as never } });
          const updated = await store.updateRun(tx, run.id, { status: 'running' });
          return { run: updated, changed: [closed, fresh] };
        });
        await this.#emit(res.run, { steps: res.changed, run: true });
        await this.#ctx.audit({
          orgId: res.run.orgId,
          actor: { kind: 'user', id: input.actingUserId },
          action: 'workflow.step.reviewer_skipped',
          target: input.runId,
          data: { nodeId: input.nodeId, index: input.index },
        });
        await this.#advanceLocked(input.runId);
      }),
    );
  }

  async retryRun(input: { runId: Id; actingUserId: Id }): Promise<WorkflowRunView> {
    await this.#track(
      this.#withLock(input.runId, async () => {
        const res = await this.#ctx.db.begin(async (tx) => {
          const run = await store.getRunRow(tx, input.runId, { forUpdate: true });
          if (!run) throw notFound(sm('runNotFound'));
          if (run.status !== 'failed' && run.status !== 'cancelled') throw conflict(sm('onlyRunFailedCancelledRetried'));
          const latest = await store.latestSteps(tx, run.id);
          const failed = latest.filter((s) => s.status === 'failed');
          const fresh = await store.insertSteps(
            tx,
            run.id,
            failed.map((s) => ({ nodeId: s.nodeId, nodeKind: s.nodeKind, attempt: s.attempt + 1, log: `[${clock()}] Retry\n` })),
          );
          const updated = await store.updateRun(tx, run.id, { status: 'running', error: null, finished: null });
          return { run: updated, changed: fresh };
        });
        await this.#emit(res.run, { steps: res.changed, run: true });
        await this.#ctx.audit({ orgId: res.run.orgId, actor: { kind: 'user', id: input.actingUserId }, action: 'workflow.run.retried', target: input.runId });
        await this.#advanceLocked(input.runId);
      }),
    );
    return (await this.view(input.runId))!;
  }

  /**
   * What to do with a step that was `running` when the process died:
   * - agent: its agent run succeeded → take the result; still alive (device / Hive5 Core session)
   *   → re-attach (new attempt with the same idempotency key); else run it again;
   * - approval with an opened gate → keep waiting;
   * - action that may have called its integration (`actionStartedAt`) → ask the integration by the
   *   idempotency key: found → succeeded, provably not executed → run again (same key),
   *   unknown → `needs_review` ("Review manually");
   * - anything else (never reached its side effect) → run again.
   */
  async #recoveryPlan(run: RunRow, st: StepRow): Promise<{ kind: 'complete'; outcome: StepOutcome } | { kind: 'requeue'; inheritKey: boolean; log: string }> {
    if (st.nodeKind === 'agent' && typeof st.meta['agentRunId'] === 'string') {
      const agentRun = await this.#ctx.services
        .optional('agents')
        ?.getRun(st.meta['agentRunId'])
        .catch(() => null);
      if (agentRun?.status === 'succeeded') {
        return {
          kind: 'complete',
          outcome: { status: 'succeeded', output: { result: agentRun.result ?? '', agentRunId: agentRun.id, agentId: agentRun.agentId }, log: 'Agent result recovered after a restart' },
        };
      }
      if (agentRun && LIVE_AGENT_RUN.has(String(agentRun.status))) return { kind: 'requeue', inheritKey: true, log: 'Resumed after a server restart; joining the running agent run' };
      return { kind: 'requeue', inheritKey: false, log: 'Resumed after a server restart' };
    }
    if (st.nodeKind === 'decision' && st.meta['revisionChoice'] && typeof st.meta['revisionChoice'] === 'object') {
      // PLQ-561 part 6: the changed choice of a revision run, not applied before the restart
      return { kind: 'complete', outcome: { status: 'succeeded', output: st.meta['revisionChoice'] as JsonObject, log: 'The changed choice applied after a restart' } };
    }
    if (st.nodeKind === 'decision' && typeof st.meta['agentRunId'] === 'string') {
      // PLQ-561: re-attach to the recommending agent run (same key returns it), then decide again
      return { kind: 'requeue', inheritKey: true, log: 'Resumed after a server restart; joining the agent run that recommends' };
    }
    if (st.nodeKind === 'approval' && typeof st.meta['approvalId'] === 'string') {
      // approval row exists → the gate was opened, just mark it blocked
      return { kind: 'complete', outcome: { status: 'blocked', log: 'Gate resumed after a restart' } };
    }
    if (st.nodeKind === 'action' && typeof st.meta['actionStartedAt'] === 'string') {
      const key = st.idempotencyKey ?? workflowStepIdempotencyKey(run.id, st.nodeId, st.attempt);
      const action = typeof st.input['action'] === 'string' ? st.input['action'] : '';
      const check = await checkActionEffect(this.#ctx, run, action, actionParams(st.input), key);
      if (check.status === 'found') {
        return {
          kind: 'complete',
          outcome: { status: 'succeeded', output: { ...check.output, idempotent: true, recovered: true }, log: `Action ${action} was done before the restart (key ${key})` },
        };
      }
      if (check.status === 'not_found') return { kind: 'requeue', inheritKey: true, log: `Resumed after a server restart; action ${action} was not done` };
      return {
        kind: 'complete',
        outcome: {
          status: 'needs_review',
          reason: `The server was restarted during the action ${action}. ${check.reason}. Check whether the effect (e.g. a comment, a deployment) exists, and choose "Retry" or "Mark as done".`,
        },
      };
    }
    // human tasks / actions that never reached the integration: running them again is safe
    // (human tasks reuse the task created under the same key)
    return { kind: 'requeue', inheritKey: st.nodeKind === 'human_task', log: 'Resumed after a server restart' };
  }

  /** Resume runs after a restart (see #recoveryPlan), re-check blocked human tasks, advance. */
  async recover(): Promise<number> {
    const ids = await store.activeRunIds(this.#ctx.db);
    for (const runId of ids) {
      await this.#track(
        this.#withLock(runId, async () => {
          const latest = await store.latestSteps(this.#ctx.db, runId);
          const run = await store.getRunRow(this.#ctx.db, runId);
          if (!run) return;
          const requeue: { step: StepRow; inheritKey: boolean; log: string }[] = [];
          const completions: { step: StepRow; outcome: StepOutcome }[] = [];
          for (const st of latest) {
            if (st.status !== 'running' || this.#active.has(st.id)) continue;
            let decision;
            try {
              decision = await this.#recoveryPlan(run, st);
            } catch (err) {
              decision = { kind: 'complete' as const, outcome: { status: 'needs_review' as const, reason: `Could not resume the step after a restart: ${errMsg(err)}` } };
            }
            if (decision.kind === 'complete') completions.push({ step: st, outcome: decision.outcome });
            else requeue.push({ step: st, inheritKey: decision.inheritKey, log: decision.log });
          }
          for (const c of completions) await this.#completeLocked(c.step.id, c.outcome);
          if (requeue.length) {
            const changed = await this.#ctx.db.begin(async (tx) => {
              const out: StepRow[] = [];
              for (const { step } of requeue) {
                out.push(await store.updateStep(tx, step.id, { status: 'failed', error: 'Stopped by a server restart', finished: true }));
              }
              // a gate opened by the dead attempt (approval row written, meta not yet) is closed
              await store.cancelPendingApprovals(
                tx,
                runId,
                requeue.map((r) => r.step.id),
              );
              out.push(
                ...(await store.insertSteps(
                  tx,
                  runId,
                  requeue.map(({ step, inheritKey, log }) => ({
                    nodeId: step.nodeId,
                    nodeKind: step.nodeKind,
                    attempt: step.attempt + 1,
                    log: `[${clock()}] ${log}\n`,
                    idempotencyKey: inheritKey ? (step.idempotencyKey ?? workflowStepIdempotencyKey(runId, step.nodeId, step.attempt)) : null,
                  })),
                )),
              );
              return out;
            });
            await this.#emit(run, { steps: changed, run: false });
          }
          await this.#advanceLocked(runId);
        }),
      );
      // PLQ-561 PR 7: a flow budget stop decided while we were down
      const parked = (await store.latestSteps(this.#ctx.db, runId)).some((s) => s.status === 'blocked' && s.meta['flowBudgetParked'] === true);
      if (parked) {
        const flow = await this.#ctx.services
          .optional('agents')
          ?.getFlowBudget?.(flowIdOf((await store.getRunRow(this.#ctx.db, runId)) ?? { id: runId, flowId: null }))
          .catch(() => null);
        if (flow?.status === 'active') await this.onFlowBudgetDecided({ workflowRunId: runId, action: 'continue', decidedBy: null });
        else if (flow?.status === 'ended') await this.onFlowBudgetDecided({ workflowRunId: runId, action: 'end', decidedBy: null });
      }
      // blocked human tasks whose task finished while we were down
      const blocked = (await store.latestSteps(this.#ctx.db, runId)).filter((s) => s.status === 'blocked' && s.nodeKind === 'human_task' && typeof s.meta['taskId'] === 'string');
      for (const st of blocked) {
        const task = await this.#ctx.services
          .optional('tasks')
          ?.getTask(st.meta['taskId'] as string)
          .catch(() => null);
        if (task) await this.onTaskChanged(task);
      }
    }
    return ids.length;
  }
}
