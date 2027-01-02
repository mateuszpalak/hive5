import { isUuid } from '@hive/contracts';
import type { ModuleContext, ModuleManifestInput } from '../../sdk.ts';
import './types.ts';
import { workflowsDashboard } from './dashboard.ts';
import { DeployWatcher } from './deploy/watch.ts';
import { endInterruptedCommandChecks } from './evidence/command-store.ts';
import { startEvidenceFileSweep } from './evidence/files.ts';
import { registerRoutes } from './routes/index.ts';
import { isRunParticipant } from './participants.ts';
import { createWorkflowsModule } from './service.ts';
import { PullRequestTracker } from './results/tracker.ts';
import * as store from './store.ts';
import { WorkStreams } from './streams/core.ts';
import { streamOfRun, streamsOfPullRequest } from './streams/store.ts';
import type { WorkflowEngine } from './engine.ts';
import { workflowsSettings, type WorkflowsContext } from './settings.ts';

export const manifest = { id: 'workflows', optional: true, requires: [], settings: workflowsSettings } satisfies ModuleManifestInput;

const STREAM_SWEEP_MS = 60_000;

const INTERNALS = Symbol.for('hive.workflows.internals');
type Internals = WeakMap<object, { engine: WorkflowEngine; ctx: ModuleContext; streams: WorkStreams; pullRequests: PullRequestTracker }>;
export const workflowsInternals: Internals =
  ((globalThis as Record<symbol, unknown>)[INTERNALS] as Internals | undefined) ?? ((globalThis as Record<symbol, unknown>)[INTERNALS] = new WeakMap() as Internals);

export async function register(ctx: WorkflowsContext): Promise<void> {
  const mod = createWorkflowsModule(ctx);
  for (const name of ['workflows', 'chatWorkflows', 'agentWorkflows', 'taskWorkflows'] as const) ctx.services.provide(name, mod.service);
  const streamLookupFailed = (err: unknown) => ctx.log.warn({ err }, 'finding the work stream failed; the next sweep picks it up');
  const pullRequests = new PullRequestTracker(ctx, (id) => {
    streamsOfPullRequest(ctx.db, id).then((ids) => ids.forEach((streamId) => streams.queue(streamId)), streamLookupFailed);
  });
  const streams = new WorkStreams(ctx, mod.engine, pullRequests);
  workflowsInternals.set(ctx.services, { engine: mod.engine, ctx, streams, pullRequests });

  ctx.bus.registerTopicAuthorizer('workflow.run', async (userId, topic) => {
    const runId = topic.slice('workflow.run:'.length);
    if (!isUuid(runId)) return false;
    const run = await store.getRunRow(ctx.db, runId);
    if (!run || (await ctx.auth.getOrgRole(userId, run.orgId)) === null) return false;
    return isRunParticipant(ctx, run, userId);
  });

  registerRoutes(ctx, mod, streams);

  ctx.bus.on('task.updated', async ({ task, changes }) => {
    if (changes.length && !changes.includes('status')) return;
    await mod.engine.onTaskChanged(task);
  });
  ctx.bus.on('task.deleted', async ({ taskId }) => mod.engine.onTaskDeleted(taskId));
  ctx.bus.on('agent.flow_budget.decided', async ({ workflowRunId, action, decidedBy }) => {
    if (workflowRunId) await mod.engine.onFlowBudgetDecided({ workflowRunId, action, decidedBy });
  });

  const deploys = new DeployWatcher(ctx);
  ctx.bus.on('workflow.run.updated', async ({ run }) => {
    const streamId = await streamOfRun(ctx.db, run.id).catch(streamLookupFailed);
    if (streamId) streams.queue(streamId);
  });
  ctx.bus.on('integration.event', (event) => pullRequests.onIntegrationEvent(event).catch((err: unknown) => ctx.log.warn({ err, event: event.event }, 'recording a pull request event failed')));

  ctx.bus.on('runner.device.changed', async ({ device }) => {
    if (!device.online || device.revokedAt) return;
    await mod.engine.resumeRunnerHolds(device).catch((err: unknown) => ctx.log.warn({ err, deviceId: device.id }, 'resuming steps waiting for a device failed'));
  });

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

  ctx.onProjectDelete(async (tx, project) => {
    await tx`DELETE FROM workflow_streams WHERE project_id = ${project.id}`;
    await tx`DELETE FROM workflow_gate_rules WHERE project_id = ${project.id}`;
    await tx`UPDATE workflows SET project_id = NULL WHERE project_id = ${project.id}`;
    await tx`UPDATE workflow_runs SET project_id = NULL WHERE project_id = ${project.id}`;
  });

  ctx.onReady(async () => {
    ctx.services.optional('dashboard')?.register(workflowsDashboard(ctx));
    await endInterruptedCommandChecks(ctx.db);
    const resumed = await mod.engine.recover();
    const pollMs = ctx.settings.gatePollMs;
    if (pollMs > 0) mod.engine.startGatePolling(pollMs);
    pullRequests.start(ctx.settings.pullRequestCheckMs);
    deploys.start(ctx.settings.deployCheckMs);
    mod.engine.startRunnerHoldSweep(60_000);
    await streams.sweep();
    streams.start(STREAM_SWEEP_MS);
    void mod.engine.expireRunnerHolds().catch((err: unknown) => ctx.log.warn({ err }, 'runner hold sweep failed'));
    if (resumed) ctx.log.info({ runs: resumed }, 'workflow runs resumed');
    const marketplace = ctx.services.optional('marketplace');
    if (marketplace) {
      const orgs = await ctx.db<{ id: string }[]>`SELECT id FROM orgs`;
      for (const org of orgs) {
        const installed = await marketplace.getInstalled({ orgId: org.id, kind: 'workflow' }).catch(() => []);
        for (const inst of installed) await sync(org.id, inst.slug);
      }
    }
  });
  const stopFileSweep = startEvidenceFileSweep(ctx);
  ctx.onClose(async () => {
    stopFileSweep();
    await pullRequests.close();
    await deploys.close();
    await streams.close();
    await mod.engine.close();
  });
}
