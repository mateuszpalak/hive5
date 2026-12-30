import type { HiveEventMap, Id, WorkflowGraph, WorkflowRun, WsServerMessage } from '@hive/contracts';
import type { ModuleContext, Queryable } from '../../../sdk.ts';
import { createKeyedLock, notFound, sm, isModuleOn, moduleOff } from '../../../sdk.ts';
import type { GraphIndex } from '../graph.ts';
import { CiStatusCache, gateComment } from '../gates.ts';
import { conversationTexts } from '../conversation-text.ts';
import { restrictRunView } from '../participants.ts';
import { stepPayers } from '../step-executors.ts';
import * as store from '../store.ts';
import type { RunRow, StepRow, WorkflowRunView } from '../types.ts';
import { isJsonObject } from '@hive/contracts';

export const TERMINAL = new Set<WorkflowRun['status']>(['succeeded', 'failed', 'cancelled']);
export const OPEN_STEP = new Set<string>(['running', 'blocked', 'needs_review']);
const LOG_FLUSH_MS = 600;

export interface ActiveStep {
  runId: Id;
  controller: AbortController;
  cancelHooks: (() => void | Promise<void>)[];
}

export interface PendingEvents {
  steps: StepRow[];
  run: boolean;
}

export function now(): string {
  return new Date().toISOString();
}

export function clock(): string {
  return new Date().toISOString().slice(11, 19);
}

export class EngineCore {
  readonly ctx: ModuleContext;
  readonly locks = createKeyedLock<Id>();
  readonly active = new Map<Id, ActiveStep>();
  readonly inflight = new Set<Promise<unknown>>();
  readonly executors = new Set<Promise<unknown>>();
  readonly graphs = new Map<string, WorkflowGraph>();
  readonly logBuffers = new Map<Id, { runId: Id; text: string; timer: ReturnType<typeof setTimeout> | null }>();
  closed = false;
  readonly ci: CiStatusCache;
  gateTimer: ReturnType<typeof setInterval> | null = null;
  holdTimer: ReturnType<typeof setInterval> | null = null;

  constructor(ctx: ModuleContext) {
    this.ctx = ctx;
    this.ci = new CiStatusCache(ctx);
  }

  track<T>(p: Promise<T>): Promise<T> {
    this.inflight.add(p);
    void p.finally(() => this.inflight.delete(p)).catch(() => {});
    return p;
  }

  async idle(): Promise<void> {
    while (this.inflight.size || this.locks.size) {
      await Promise.allSettled([...this.inflight, ...this.locks.pending()]);
    }
  }

  async close(): Promise<void> {
    this.closed = true;
    if (this.gateTimer) clearInterval(this.gateTimer);
    if (this.holdTimer) clearInterval(this.holdTimer);
    for (const a of this.active.values()) a.controller.abort();
    for (const [stepId, buf] of this.logBuffers) {
      if (buf.timer) clearTimeout(buf.timer);
      await this.flushLog(stepId).catch(() => {});
    }
    await Promise.race([Promise.allSettled([...this.inflight, ...this.executors]), new Promise((r) => setTimeout(r, 2000))]);
  }

  async graphFor(workflowId: Id, version: number): Promise<WorkflowGraph> {
    const key = `${workflowId}@${version}`;
    const cached = this.graphs.get(key);
    if (cached) return cached;
    const snap = await store.getVersion(this.ctx.db, workflowId, version);
    if (!snap) throw notFound(sm('versionWorkflowNotFound', { version }));
    this.graphs.set(key, snap.graph);
    return snap.graph;
  }

  async workflowName(workflowId: Id): Promise<string> {
    const def = await store.getDefinition(this.ctx.db, workflowId);
    return def?.name ?? 'Workflow';
  }

  async emit(run: RunRow, events: PendingEvents, workflowName?: string): Promise<void> {
    const topic = `workflow.run:${run.id}`;
    const hiddenTexts = conversationTexts(run.context);
    for (const step of events.steps) {
      await this.ctx.bus.emit('workflow.step.updated', { runId: run.id, step: store.toStep(step, hiddenTexts) }, { audience: { topic } });
    }
    if (events.run) {
      const view = await this.view(run.id, workflowName);
      if (view) {
        await this.toOrg(run.orgId, 'workflow.run.updated', { run: restrictRunView(view, { showError: false }) });
        await this.ctx.bus.emit('workflow.run.updated', { run: view }, { audience: { topic } });
      }
    }
  }

  async toOrg<K extends 'workflow.run.updated' | 'workflow.approval.decided' | 'workflow.review.decided'>(orgId: Id, type: K, payload: HiveEventMap[K]): Promise<void> {
    await this.ctx.bus.deliver({ org: orgId }, { t: 'event', type, payload, ts: new Date().toISOString() } as WsServerMessage);
  }

  async view(runId: Id, workflowName?: string, db: Queryable = this.ctx.db): Promise<WorkflowRunView | null> {
    const run = await store.getRunRow(db, runId);
    if (!run) return null;
    const steps = await store.allSteps(db, runId);
    const view = store.toRunView(run, this.ctx.log, steps, workflowName ?? (await this.workflowName(run.workflowId)), await store.listRevisions(db, runId));
    view.stepPayers = stepPayers(run);
    const cards = new Map((await store.listApprovals(db, runId)).filter((a) => a.card).map((a) => [a.stepId, a.card!]));
    if (cards.size) view.steps = view.steps.map((st) => (cards.has(st.id) ? { ...st, rules: cards.get(st.id)! } : st));
    return view;
  }

  async buildScope(db: Queryable, run: RunRow, latest: StepRow[], idx: GraphIndex, workflowName: string): Promise<Record<string, unknown>> {
    const steps: Record<string, unknown> = {};
    for (const st of latest) {
      const out = (st.output ?? {}) as Record<string, unknown>;
      steps[st.nodeId] = { ...out, status: st.status, attempt: st.attempt, error: st.error, output: out, label: idx.nodes.get(st.nodeId)?.label ?? st.nodeId };
    }
    const artifacts: Record<string, unknown> = {};
    const artifactDocs: Record<string, unknown> = {};
    for (const a of await store.listArtifacts(db, run.id)) {
      artifacts[a.name] = a.body ?? '';
      artifactDocs[a.name] = { id: a.id, title: a.title, docId: a.docId };
    }
    const approvals: Record<string, unknown> = {};
    for (const node of idx.nodes.values()) {
      if (node.kind === 'approval') approvals[node.id] = { decision: '', status: 'pending', comment: '', decidedBy: null, decidedAt: null };
    }
    for (const a of await store.listApprovals(db, run.id)) {
      if (a.status !== 'approved' && a.status !== 'rejected') continue;
      approvals[a.nodeId] = { decision: a.status === 'approved' ? 'approve' : 'reject', status: a.status, comment: gateComment(a), decidedBy: a.decidedBy, decidedAt: a.decidedAt };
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
      inputs: { ...context, ...(isJsonObject(context['inputs']) ? context['inputs'] : {}) },
      steps,
      nodes: steps,
      artifacts,
      artifactDocs,
      approvals,
      now: now(),
    };
  }

  async assertModuleOn(orgId: Id): Promise<void> {
    if (!(await isModuleOn(this.ctx, orgId, 'workflows'))) throw moduleOff('workflows');
  }

  bufferLog(runId: Id, stepId: Id, line: string): void {
    const text = `[${clock()}] ${line.replace(/\s+$/, '')}\n`;
    const buf = this.logBuffers.get(stepId);
    if (buf) {
      buf.text += text;
      return;
    }
    const entry = { runId, text, timer: null as ReturnType<typeof setTimeout> | null };
    entry.timer = setTimeout(() => void this.track(this.flushLog(stepId)), LOG_FLUSH_MS);
    this.logBuffers.set(stepId, entry);
  }

  takeLog(stepId: Id): string {
    const buf = this.logBuffers.get(stepId);
    if (!buf) return '';
    if (buf.timer) clearTimeout(buf.timer);
    this.logBuffers.delete(stepId);
    return buf.text;
  }

  async flushLog(stepId: Id): Promise<void> {
    const buf = this.logBuffers.get(stepId);
    if (!buf) return;
    const text = this.takeLog(stepId);
    if (!text) return;
    const step = await store.updateStep(this.ctx.db, stepId, { appendLog: text });
    const run = await store.getRunRow(this.ctx.db, buf.runId);
    if (!run) return;
    await this.ctx.bus.emit('workflow.step.updated', { runId: buf.runId, step: store.toStep(step, conversationTexts(run.context)) }, { audience: { topic: `workflow.run:${buf.runId}` } });
  }

  async interruptActive(tx: Queryable, runId: Id, steps: StepRow[], exceptId: Id | null, reason: string, toAbort: Id[], status: 'failed' | 'skipped' = 'failed'): Promise<StepRow[]> {
    const out: StepRow[] = [];
    const ids: Id[] = [];
    for (const s of steps) {
      if (s.id === exceptId || !OPEN_STEP.has(s.status)) continue;
      const log = this.takeLog(s.id);
      out.push(await store.updateStep(tx, s.id, { status, error: reason, appendLog: `${log}[${clock()}] ${reason}\n`, finished: true }));
      ids.push(s.id);
      toAbort.push(s.id);
    }
    if (ids.length) await store.cancelPendingApprovals(tx, runId, ids);
    return out;
  }

  async abortStep(stepId: Id): Promise<void> {
    const a = this.active.get(stepId);
    if (!a) return;
    this.active.delete(stepId);
    a.controller.abort();
    for (const fn of a.cancelHooks) await Promise.resolve(fn()).catch((err: unknown) => this.ctx.log.warn({ err, stepId }, 'cancel hook failed'));
  }
}
