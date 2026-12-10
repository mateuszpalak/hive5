import type { ModuleContext, ModuleManifestInput } from '../../sdk.ts';
import './types.ts';
import { workflowsDashboard } from './dashboard.ts';
import { registerRoutes } from './routes.ts';
import { isRunParticipant } from './participants.ts';
import { createWorkflowsModule } from './service.ts';
import * as store from './store.ts';
import type { WorkflowEngine } from './engine.ts';

/** D86: optional, an org admin or owner may switch it off (data kept, migrations still run) */
export const manifest = { id: 'workflows', optional: true, requires: [] } satisfies ModuleManifestInput;

/**
 * Test hook: engine + context per running app, keyed by its service registry. Kept on globalThis
 * so it is shared even when the module loader and a test import this file as separate instances.
 */
const INTERNALS = Symbol.for('hive.workflows.internals');
type Internals = WeakMap<object, { engine: WorkflowEngine; ctx: ModuleContext }>;
export const workflowsInternals: Internals =
  ((globalThis as Record<symbol, unknown>)[INTERNALS] as Internals | undefined) ?? ((globalThis as Record<symbol, unknown>)[INTERNALS] = new WeakMap() as Internals);

/**
 * Workflows module (PLAN §8): versioned graph definitions, durable engine with approval gates,
 * agent / action / condition / human_task nodes and a live run diagram over `workflow.run:<id>`.
 */
export async function register(ctx: ModuleContext): Promise<void> {
  const mod = createWorkflowsModule(ctx);
  ctx.services.provide('workflows', mod.service);
  workflowsInternals.set(ctx.services, { engine: mod.engine, ctx });

  // live run diagram subscription: only the run's participants (PLQ-608, D66; admins included only as participants)
  ctx.bus.registerTopicAuthorizer('workflow.run', async (userId, topic) => {
    const runId = topic.slice('workflow.run:'.length);
    if (!/^[0-9a-f-]{36}$/i.test(runId)) return false;
    const run = await store.getRunRow(ctx.db, runId);
    if (!run || (await ctx.auth.getOrgRole(userId, run.orgId)) === null) return false;
    return isRunParticipant(ctx, run, userId);
  });

  registerRoutes(ctx, mod);

  // human_task steps complete when their task reaches a done column
  ctx.bus.on('task.updated', async ({ task, changes }) => {
    if (changes.length && !changes.includes('status')) return;
    await mod.engine.onTaskChanged(task);
  });
  ctx.bus.on('task.deleted', async ({ taskId }) => mod.engine.onTaskDeleted(taskId));
  // PLQ-561 PR 7 (D57): the payer or an admin decided a parked flow of a workflow run
  ctx.bus.on('agent.flow_budget.decided', async ({ workflowRunId, action, decidedBy }) => {
    if (workflowRunId) await mod.engine.onFlowBudgetDecided({ workflowRunId, action, decidedBy });
  });

  // PLQ-574 (D60, a1): a device of the author came online: steps waiting for it start again
  ctx.bus.on('runner.device.changed', async ({ device }) => {
    if (!device.online || device.revokedAt) return;
    await mod.engine.resumeRunnerHolds(device).catch((err: unknown) => ctx.log.warn({ err, deviceId: device.id }, 'resuming steps waiting for a device failed'));
  });

  // workflows installed from the marketplace become definitions (source: marketplace)
  const sync = async (orgId: string, slug: string) => {
    try {
      await mod.syncMarketplaceWorkflow(orgId, slug);
    } catch (err) {
      ctx.log.warn({ err, orgId, slug }, 'marketplace workflow sync failed');
    }
  };
  ctx.bus.on('marketplace.installed', async ({ installation }) => {
    if (installation.kind === 'workflow') await sync(installation.orgId, installation.slug);
  });
  ctx.bus.on('marketplace.updated', async ({ installation }) => {
    if (installation.kind === 'workflow') await sync(installation.orgId, installation.slug);
  });
  ctx.bus.on('marketplace.uninstalled', async ({ orgId, kind, slug }) => {
    if (kind !== 'workflow') return;
    const def = await store.getDefinitionBySourceRef(ctx.db, orgId, slug);
    if (def && !def.archivedAt) await store.setArchived(ctx.db, def.id, true);
  });

  // PLQ-631 (D89): deleting an archived project: workflows and their runs stay without the project;
  // the project's gate rules are deleted
  ctx.onProjectDelete(async (tx, project) => {
    await tx`DELETE FROM workflow_gate_rules WHERE project_id = ${project.id}`;
    await tx`UPDATE workflows SET project_id = NULL WHERE project_id = ${project.id}`;
    await tx`UPDATE workflow_runs SET project_id = NULL WHERE project_id = ${project.id}`;
  });

  ctx.onReady(async () => {
    ctx.services.optional('dashboard')?.register(workflowsDashboard(ctx));
    // durable engine: continue runs interrupted by a restart
    const resumed = await mod.engine.recover();
    // v3: CI checks of open gates change without a decision: re-check them periodically
    const pollMs = ctx.config.modules.workflowGatePollMs;
    if (pollMs > 0) mod.engine.startGatePolling(pollMs);
    // PLQ-574 (D60, a1): waits for the author's device end after 24 h (checked every minute)
    mod.engine.startRunnerHoldSweep(60_000);
    void mod.engine.expireRunnerHolds().catch((err: unknown) => ctx.log.warn({ err }, 'runner hold sweep failed'));
    if (resumed) ctx.log.info({ runs: resumed }, 'workflow runs resumed');
    // catch up with marketplace installs made while the module was down
    const marketplace = ctx.services.optional('marketplace');
    if (marketplace) {
      const orgs = await ctx.db<{ id: string }[]>`SELECT id FROM orgs`;
      for (const org of orgs) {
        const installed = await marketplace.getInstalled({ orgId: org.id, kind: 'workflow' }).catch(() => []);
        for (const inst of installed) await sync(org.id, inst.slug);
      }
    }
  });
  ctx.onClose(() => mod.engine.close());
}
