import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import {
  runDeviceHold,
  type DecideAndReportSettings,
  type EvidencePack,
  type Id,
  type JsonObject,
  type WorkflowDefinition,
  type WorkflowGraph,
  type WorkflowRun,
  type WorkflowsService,
} from '@hive/contracts';
import type { ModuleContext } from '../../sdk.ts';
import { badRequest, notFound, resolveItemFile, sm } from '../../sdk.ts';
import { WorkflowEngine, type GateCardEntry } from './engine.ts';
import { recordBrowserCheck } from './evidence/browser.ts';
import { emptyGraph, normalizeGraph } from './graph.ts';
import { isRunParticipant } from './participants.ts';
import { setStepExecutor } from './step-executors.ts';
import * as store from './store.ts';
import type { DefinitionView } from './store.ts';
import { handoffableStepRun } from './step-handoff.ts';
import { getTemplate } from './templates.ts';
import type { WorkflowRunView } from './types.ts';

export interface WorkflowsModule {
  service: WorkflowsService;
  engine: WorkflowEngine;
  createDefinition(input: { orgId: Id; projectId?: Id | null; name: string; description?: string; graph?: unknown; templateId?: string; createdBy: Id | null }): Promise<DefinitionView>;
  updateDefinition(id: Id, patch: { name?: string; description?: string; projectId?: Id | null; graph?: unknown; note?: string }, userId: Id): Promise<DefinitionView>;
  archiveDefinition(id: Id, userId: Id): Promise<DefinitionView>;
  setLongFlow(id: Id, settings: DecideAndReportSettings | null, userId: Id): Promise<DefinitionView>;
  setRunWhere(id: Id, runWhere: string | null, userId: Id): Promise<DefinitionView>;
  syncMarketplaceWorkflow(orgId: Id, slug: string): Promise<DefinitionView | null>;
}

const catalogWorkflowFileSchema = z.record(z.string(), z.unknown());

export async function readCatalogWorkflowFile(path: string, log: { warn(obj: object, msg: string): void }): Promise<Record<string, unknown>> {
  let raw: unknown;
  try {
    raw = JSON.parse(await readFile(path, 'utf8'));
  } catch (err) {
    log.warn({ err, path }, 'cannot read catalog workflow file; using an empty one');
    return {};
  }
  const parsed = catalogWorkflowFileSchema.safeParse(raw);
  if (!parsed.success) {
    log.warn({ path }, 'catalog workflow file is not a JSON object; using an empty one');
    return {};
  }
  return parsed.data;
}

async function evidencePackForViewer(ctx: ModuleContext, engine: WorkflowEngine, { runId, viewerId }: { runId: Id; viewerId: Id }): Promise<EvidencePack | null> {
  const run = await store.getRunRow(ctx.db, runId);
  if (!run || !(await ctx.auth.getOrgRole(viewerId, run.orgId)) || !(await isRunParticipant(ctx, run, viewerId))) return null;
  return engine.evidencePack(run, viewerId);
}

async function gateCardsOfTask(ctx: ModuleContext, engine: WorkflowEngine, taskId: Id): Promise<GateCardEntry[]> {
  const [run] = await ctx.db<{ orgId: Id }[]>`SELECT org_id FROM workflow_runs WHERE task_id = ${taskId} LIMIT 1`;
  return run ? engine.gateCardsForTask(run.orgId, taskId) : [];
}

async function runLabels({ db }: ModuleContext, { orgId, runIds }: { orgId: Id; runIds: Id[] }): Promise<{ id: Id; workflowName: string; status: WorkflowRun['status']; onHold: boolean }[]> {
  if (!runIds.length) return [];
  const [runs, open] = await Promise.all([
    db<{ id: Id; workflowName: string; status: WorkflowRun['status'] }[]>`
      SELECT r.id, r.status, w.name AS workflow_name FROM workflow_runs r JOIN workflows w ON w.id = r.workflow_id
      WHERE r.org_id = ${orgId} AND r.id = ANY(${runIds}::uuid[])`,
    store.openStepsOfRuns(db, runIds),
  ]);
  return runs.map((r) => ({ ...r, onHold: runDeviceHold(r.status, open.get(r.id) ?? []) === 'waiting' }));
}

async function definitionSummaries({ db }: ModuleContext, orgId: Id, projectId: Id | null): ReturnType<WorkflowsService['listDefinitions']> {
  const defs = await store.listDefinitions(db, orgId, { projectId });
  return defs.map((d) => ({ id: d.id, slug: d.slug, name: d.name, description: d.description, projectId: d.projectId, needsTask: d.needsTask }));
}

export function createWorkflowsModule(ctx: ModuleContext): WorkflowsModule {
  const engine = new WorkflowEngine(ctx);

  const emitDefinition = (workflow: WorkflowDefinition, change: 'created' | 'updated' | 'deleted') =>
    ctx.bus.emit('workflow.definition.changed', { workflow, change }, { audience: { org: workflow.orgId } });

  const service: WorkflowsService = {
    startRun: (input) => engine.startRun(input),
    startRevision: (input) => engine.startRevision(input),
    approveGate: (input) => engine.approveGate(input),
    decideGateAsAgent: (input) => engine.decideGateAsAgent(input),
    gateCardsForTask: (taskId) => gateCardsOfTask(ctx, engine, taskId),
    recordBrowserCheck: (input) => recordBrowserCheck(ctx, engine, input),
    evidencePack: (input) => evidencePackForViewer(ctx, engine, input),
    runLabels: (input) => runLabels(ctx, input),
    reviewStep: (input) => engine.reviewStep(input),
    getRun: async (runId) => engine.view(runId),
    cancelRun: (input) => engine.cancelRun(input),
    getDefinition: (id) => store.getDefinition(ctx.db, id),
    getDefinitionBySlug: (orgId, slug) => store.getDefinitionBySlug(ctx.db, orgId, slug),
    listDefinitions: (orgId, projectId) => definitionSummaries(ctx, orgId, projectId ?? null),
    async listRuns(input): Promise<WorkflowRun[]> {
      const rows = await store.listRunRows(ctx.db, {
        orgId: input.orgId,
        ...(input.workflowId ? { workflowId: input.workflowId } : {}),
        ...(input.taskId ? { taskId: input.taskId } : {}),
        ...(input.status ? { status: input.status } : {}),
        ...(input.limit ? { limit: input.limit } : {}),
      });
      const open = await store.openStepsOfRuns(
        ctx.db,
        rows.filter((r) => r.status === 'blocked').map((r) => r.id),
      );
      return rows.map((r): WorkflowRunView => store.toRunView(r, ctx.log, [], r.workflowName, [], open.get(r.id) ?? []));
    },
    checkStepHandoff: async (input) => void (await handoffableStepRun(ctx, input)),
    async handoffStep(input) {
      const run = await handoffableStepRun(ctx, input);
      const def = await store.getDefinition(ctx.db, run.workflowId);
      const node = def?.graph.nodes.find((n) => n.id === input.nodeId);
      if (!node || node.kind !== 'agent') throw badRequest(sm('onlyAgentStepHandedOff'));
      await setStepExecutor(ctx.db, input);
      await ctx.audit({
        orgId: run.orgId,
        actor: { kind: 'user', id: input.actingUserId },
        action: 'workflow.step.handed_off',
        target: run.id,
        data: { nodeId: input.nodeId, executorUserId: input.executorUserId },
      });
      if (run.status === 'failed' || run.status === 'cancelled') return engine.retryRun({ runId: run.id, actingUserId: input.actingUserId });
      await engine.resumePayerBlockedStep({ runId: run.id, nodeId: input.nodeId, actingUserId: input.actingUserId });
      return (await engine.view(run.id))!;
    },
  };

  return {
    service,
    engine,

    async createDefinition(input) {
      let graph: WorkflowGraph;
      if (input.graph !== undefined) graph = normalizeGraph(input.graph);
      else if (input.templateId) {
        const t = getTemplate(input.templateId);
        if (!t) throw notFound(sm('templateNotFoundPlain'));
        graph = structuredClone(t.graph);
      } else graph = emptyGraph();
      const def = await ctx.db.begin((tx) =>
        store.createDefinition(tx, {
          orgId: input.orgId,
          projectId: input.projectId ?? null,
          name: input.name,
          description: input.description ?? '',
          graph,
          source: 'custom',
          createdBy: input.createdBy,
        }),
      );
      await ctx.audit({ orgId: input.orgId, actor: input.createdBy ? { kind: 'user', id: input.createdBy } : { kind: 'system' }, action: 'workflow.created', target: def.id });
      await emitDefinition(def, 'created');
      return def;
    },

    async updateDefinition(id, patch, userId) {
      const graph = patch.graph !== undefined ? normalizeGraph(patch.graph) : undefined;
      const def = await ctx.db.begin((tx) =>
        store.updateDefinition(
          tx,
          id,
          {
            ...(patch.name !== undefined ? { name: patch.name } : {}),
            ...(patch.description !== undefined ? { description: patch.description } : {}),
            ...(patch.projectId !== undefined ? { projectId: patch.projectId } : {}),
            ...(graph ? { graph } : {}),
            ...(patch.note !== undefined ? { note: patch.note } : {}),
          },
          userId,
        ),
      );
      await emitDefinition(def, 'updated');
      return def;
    },

    async setLongFlow(id, settings, userId) {
      const def = await store.setDefinitionLongFlow(ctx.db, id, settings, userId);
      if (!def) throw notFound(sm('workflowNotFound'));
      await ctx.audit({
        orgId: def.orgId,
        actor: { kind: 'user', id: userId },
        action: settings ? 'workflow.long_flow.set' : 'workflow.long_flow.cleared',
        target: id,
        ...(settings ? { data: { budget: settings.budget as never, toolApprovalPolicy: settings.toolApprovalPolicy, planFirstAtStart: settings.planFirstAtStart } } : {}),
      });
      await emitDefinition(def, 'updated');
      return def;
    },

    async setRunWhere(id, runWhere, userId) {
      const def = await store.setDefinitionRunWhere(ctx.db, id, runWhere);
      if (!def) throw notFound(sm('workflowNotFound'));
      await ctx.audit({ orgId: def.orgId, actor: { kind: 'user', id: userId }, action: 'workflow.run_where.set', target: id, data: { runWhere } });
      await emitDefinition(def, 'updated');
      return def;
    },

    async archiveDefinition(id, userId) {
      const def = await store.setArchived(ctx.db, id, true);
      if (!def) throw notFound(sm('workflowNotFound'));
      await ctx.audit({ orgId: def.orgId, actor: { kind: 'user', id: userId }, action: 'workflow.archived', target: id });
      await emitDefinition(def, 'deleted');
      return def;
    },

    async syncMarketplaceWorkflow(orgId, slug) {
      const marketplace = ctx.services.optional('marketplace');
      if (!marketplace) return null;
      const item = await marketplace.getInstalledItem({ orgId, kind: 'workflow', slug });
      if (!item) return null;
      const manifest = item.manifest as JsonObject & { name?: string; description?: string; version?: string; workflow?: { entry?: string } };
      const entry = (manifest.workflow && typeof manifest.workflow === 'object' && typeof manifest.workflow.entry === 'string' && manifest.workflow.entry) || 'workflow.json';
      const file = await resolveItemFile(item.dir, entry);
      if (!file.ok && file.reason !== 'missing') {
        ctx.log.warn({ slug, entry, reason: file.reason }, 'catalog workflow entry is not a file inside its directory; skipping it');
        return null;
      }
      const raw = await readCatalogWorkflowFile(file.ok ? file.path : join(item.dir, entry), ctx.log);
      const converted = await marketplace.getWorkflowGraph({ orgId, slug, version: item.installation.version }).catch(() => null);
      const graph = normalizeGraph(converted ?? raw);
      const ref = `${slug}@${item.installation.version}`;
      const name = (typeof manifest.name === 'string' && manifest.name) || (typeof raw['name'] === 'string' && raw['name']) || slug;
      const description = (typeof manifest.description === 'string' && manifest.description) || (typeof raw['description'] === 'string' ? raw['description'] : '');
      const existing = await store.getDefinitionBySourceRef(ctx.db, orgId, slug);
      if (existing) {
        if (existing.sourceRef === ref && !existing.archivedAt) return existing;
        const def = await ctx.db.begin(async (tx) => {
          if (existing.archivedAt) await store.setArchived(tx, existing.id, false);
          return store.updateDefinition(tx, existing.id, { graph, name, description, sourceRef: ref, note: `Update from the marketplace: ${ref}` }, item.installation.installedBy);
        });
        await emitDefinition(def, 'updated');
        return def;
      }
      const def = await ctx.db.begin((tx) =>
        store.createDefinition(tx, {
          orgId,
          projectId: null,
          name,
          description,
          graph,
          source: 'marketplace',
          sourceRef: ref,
          slug,
          createdBy: item.installation.installedBy,
        }),
      );
      await emitDefinition(def, 'created');
      return def;
    },
  };
}
