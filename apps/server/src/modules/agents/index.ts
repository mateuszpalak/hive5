import { RUNNER_RESUME_GRACE_MS } from '@hive/contracts';
import type { ModuleManifestInput } from '../../sdk.ts';
import { createRunAccess } from './access.ts';
import { ApprovalCenter, createApprovalAudience } from './approvals.ts';
import { registerToolRefusalRoutes } from './refuse-and-continue.ts';
import { createChainBrakes } from './chain-brake.ts';
import { createFlowBudgets } from './flow-budget.ts';
import { CoreBridge, coreSocketPath } from './core-bridge.ts';
import { agentsDashboard } from './dashboard.ts';
import { createDecisionReport } from './decision-report.ts';
import { createLearning, registerLearningRoutes } from './learning.ts';
import { pauseDecisions, pausedRunIds } from './limit-pause.ts';
import { registerLimitRoutes } from './limit-routes.ts';
import { registerPlanRoutes } from './plan-routes.ts';
import { registerRunShareRoutes } from './run-shares.ts';
import { planDecisions, planWaitingRunIds } from './plans.ts';
import { createAutonomy } from './autonomy.ts';
import { registerAutonomyRoutes } from './autonomy-routes.ts';
import { createEgress, registerEgressRoutes } from './egress.ts';
import { createPermissionRules } from './permission-rules.ts';
import { createStopRules } from './stop-rules.ts';
import { registerPermissionRuleRoutes, registerStopRuleRoutes } from './permission-rules-routes.ts';
import { createProvidersService } from './providers.ts';
import { createQuickJudge } from './quick-judge.ts';
import * as repo from './repo.ts';
import { registerReviewRoutes } from './review-routes.ts';
import { ResultReviews, type ReviseRequest } from './reviews.ts';
import { DiffComments } from './diff-comments.ts';
import { DecisionChanges, registerDecisionChangeRoutes } from './decision-changes.ts';
import { registerRoutes } from './routes.ts';
import { createRunContinuation, registerContinueRunRoutes } from './continue-run.ts';
import { RunManager } from './runner.ts';
import { registerRunMcp, RunTokens } from './run-mcp.ts';
import { createAgentsService } from './service.ts';
import { WorkspaceManager } from './workspace.ts';
import { deleteProjectData } from './project-delete.ts';
import { createWorktreeCleanups, registerWorktreeCleanupRoutes } from './worktree-cleanup.ts';
import './types.ts';
import { agentsSettings, type AgentsContext } from './settings.ts';

export const manifest = { id: 'agents', optional: false, requires: [], settings: agentsSettings } satisfies ModuleManifestInput;

const PAUSE_SWEEP_MS = 30_000;

export async function register(ctx: AgentsContext): Promise<void> {
  let pauseTimer: NodeJS.Timeout | null = null;
  const providers = createProvidersService(ctx);
  const approvals = new ApprovalCenter(ctx.db, ctx.bus, createApprovalAudience(ctx));
  const workspaces = new WorkspaceManager({ dataDir: ctx.config.dataDir });
  const runtime = ctx.settings.runtime;
  const core =
    !ctx.config.legacyServerRuntime || runtime === 'sdk'
      ? null
      : new CoreBridge({ socketPath: coreSocketPath(ctx.config.dataDir, ctx.settings.coreSocket), db: ctx.db, log: ctx.log.child({ component: 'hive5-core' }) });
  const tokens = new RunTokens(ctx);
  const stopRules = createStopRules(ctx);
  const autonomy = createAutonomy(ctx);
  const rules = createPermissionRules(ctx, stopRules, autonomy);
  const reviews = new ResultReviews(ctx);
  const egress = createEgress(ctx);
  const flowBudgets = createFlowBudgets(ctx, { providers });
  const runs = new RunManager({ ctx, providers, approvals, workspaces, core, runtime, tokens, rules, stopRules, reviews, egress, flowBudgets });
  const startTurn = async (request: ReviseRequest) => {
    const live = await runs.start(request.agentId, {
      prompt: request.prompt,
      actingUserId: request.actingUserId,
      context: request.context,
      idempotencyKey: request.idempotencyKey,
      ...(request.longFlow ? { longFlow: request.longFlow } : {}),
      ...(request.waitForMe ? { waitForMe: true } : {}),
    });
    return { runId: live.runId };
  };
  reviews.setRunStarter(startTurn);
  const comments = new DiffComments(ctx, reviews);
  comments.setDeps({ start: startTurn, steer: (runId, text, author) => runs.steer(runId, text, author) });
  const decisionChanges = new DecisionChanges(ctx, {
    start: async (agentId, options) => ({ runId: (await runs.start(agentId, options)).runId }),
    steer: (runId, text, author) => runs.steer(runId, text, author),
    providers,
    reviews,
    flowBudgets,
  });
  ctx.bus.on('agent.run.finished', async ({ runId, status, error }) => {
    await decisionChanges.onRunFinished(runId, status, error).catch((err: unknown) => ctx.log.warn({ err, runId }, 'agent decision changes after a run failed'));
  });
  ctx.bus.on('workflow.run.updated', async ({ run }) => {
    if (!run.revisionOf || (run.status !== 'succeeded' && run.status !== 'failed' && run.status !== 'cancelled')) return;
    await decisionChanges
      .onWorkflowRunEnded(run.id, run.status, (run as { error?: string | null }).error ?? null)
      .catch((err: unknown) => ctx.log.warn({ err, workflowRunId: run.id }, 'agent decision changes after a workflow revision failed'));
  });
  registerRunMcp(ctx, { tokens, toolsFor: (runId) => runs.toolsForRun(runId) });
  const service = createAgentsService(ctx, { runs, providers, egress });
  const learning = createLearning(ctx, { service });
  service.proposeInstructionsChange = (input) => learning.proposals.create(input);
  const chains = createChainBrakes(ctx, { providers });
  service.checkChain = (input) => chains.check(input).then((r) => ({ allowed: r.allowed }));
  service.checkFlowBudget = (input) => flowBudgets.checkStart(input);
  service.getFlowBudget = (flowId) => flowBudgets.get(flowId);
  service.quickJudge = createQuickJudge(ctx, providers);

  ctx.services.provide('agents', service);
  ctx.services.provide('providers', providers);

  const access = createRunAccess(ctx);
  ctx.bus.registerTopicAuthorizer('agent.run', async (userId, topic) => {
    const runId = topic.slice('agent.run:'.length);
    if (!/^[0-9a-f-]{36}$/i.test(runId)) return false;
    const run = await repo.getRun(ctx.db, runId);
    return run !== null && (await access.canRead(userId, run));
  });

  const syncFromMarketplace = async (orgId: string, slug: string, actingUserId: string | null) => {
    const item = await ctx.services.optional('marketplace')?.getInstalledItem({ orgId, kind: 'agent', slug });
    if (!item) return;
    await service.installFromManifest({ orgId, manifest: item.manifest, dir: item.dir, actingUserId });
  };
  ctx.bus.on('marketplace.installed', async ({ installation }) => {
    if (installation.kind === 'agent') await syncFromMarketplace(installation.orgId, installation.slug, installation.installedBy);
  });
  ctx.bus.on('marketplace.updated', async ({ installation }) => {
    if (installation.kind === 'agent') await syncFromMarketplace(installation.orgId, installation.slug, installation.installedBy);
  });
  ctx.bus.on('marketplace.uninstalled', async ({ orgId, kind, slug }) => {
    if (kind === 'agent') await service.archiveMarketplaceAgents(orgId, slug);
  });

  ctx.bus.on('runner.device.changed', async ({ device }) => {
    if (device.online && !device.revokedAt) await runs.onDeviceOnline(device);
  });

  const decisionReport = createDecisionReport(ctx);
  decisionReport.listen();
  registerRoutes(ctx, { service, runs, approvals, providers, rules, comments, decisionReport });
  registerPermissionRuleRoutes(ctx, rules);
  registerStopRuleRoutes(ctx, stopRules);
  registerAutonomyRoutes(ctx, autonomy);
  registerLearningRoutes(ctx, learning);
  registerLimitRoutes(ctx, { runs, chains, flows: flowBudgets });
  registerPlanRoutes(ctx, { runs });
  registerRunShareRoutes(ctx);
  registerToolRefusalRoutes(ctx, {
    start: async (agentId, o) => ({ runId: (await runs.start(agentId, o)).runId }),
  });
  registerReviewRoutes(ctx, reviews, comments);
  registerDecisionChangeRoutes(ctx, decisionChanges);
  registerContinueRunRoutes(ctx, createRunContinuation(ctx, { start: startTurn, reviews }));

  const worktreeCleanups = createWorktreeCleanups(ctx, { workspaces });
  ctx.bus.on('integration.event', async (ev) => {
    await worktreeCleanups.onIntegrationEvent(ev).catch((err: unknown) => ctx.log.warn({ err, app: ev.app, event: ev.event }, 'worktree cleanup after a merged PR failed'));
  });
  registerWorktreeCleanupRoutes(ctx, worktreeCleanups);
  registerEgressRoutes(ctx, egress);
  ctx.onProjectDelete((tx, project) => deleteProjectData(ctx, workspaces, tx, project));

  ctx.onReady(async () => {
    ctx.services.optional('dashboard')?.register(
      agentsDashboard(ctx.db, {
        proposals: (orgId, userId, locale) => learning.proposals.decisionsFor(orgId, userId, locale),
        limitPauses: (orgId, userId, locale) => pauseDecisions(ctx.db, orgId, userId, locale),
        chainBrakes: (orgId, userId, locale) => chains.decisionsFor(orgId, userId, locale),
        flowBudgets: (orgId, userId, locale) => flowBudgets.decisionsFor(orgId, userId, locale),
        plans: (orgId, userId, locale) => planDecisions(ctx.db, orgId, userId, locale),
        autoDecided: (orgId, userId) => autonomy.today(orgId, userId),
        agentDecisions: (orgId, userId) => decisionReport.counter(orgId, userId),
      }),
    );
    ctx.services.optional('inbox')?.register(decisionReport.inbox);
    const kept = await runs.reattachCoreRuns().catch((err: unknown) => {
      ctx.log.error({ err }, 're-attaching hive5-core runs failed');
      return [] as string[];
    });
    const runners = ctx.services.optional('runners');
    let keptDevice: string[] = [];
    if (runners?.setOrphanHandler) {
      runners.setOrphanHandler((input) => runs.adoptDeviceRun(input));
      keptDevice = await runs.keepDeviceRuns(RUNNER_RESUME_GRACE_MS);
    }
    const paused = await pausedRunIds(ctx.db).catch(() => [] as string[]);
    const planning = await planWaitingRunIds(ctx.db).catch(() => [] as string[]);
    const recovered = await repo.recoverRestartedRuns(ctx.db, [...kept, ...keptDevice, ...paused, ...planning]);
    if (recovered.failed) ctx.log.warn({ failed: recovered.failed }, 'marked runs interrupted by a restart as failed');
    if (recovered.pauseIds.length) {
      ctx.log.warn({ paused: recovered.pauseIds.length }, 'runs interrupted by a restart wait for "Continue"');
      await runs.announceRestartPauses(recovered.pauseIds).catch((err: unknown) => ctx.log.warn({ err }, 'announcing restart pauses failed'));
    }
    await tokens.cleanup().catch(() => 0);
    await decisionChanges.sweep().catch((err: unknown) => ctx.log.warn({ err }, 'agent decision changes: sweep failed'));
    if (ctx.settings.limitPauseSweep) {
      let sweeping = false;
      pauseTimer = setInterval(() => {
        if (sweeping) return;
        sweeping = true;
        void runs
          .resumeDuePauses()
          .then((n) => n && ctx.log.info({ resumed: n }, 'paused runs resumed after the limit reset'))
          .catch((err: unknown) => ctx.log.warn({ err }, 'resuming paused runs failed'))
          .then(() => runs.expireRunnerWaits())
          .then((n) => n && ctx.log.info({ blocked: n }, 'runs that waited for a device were blocked'))
          .catch((err: unknown) => ctx.log.warn({ err }, 'blocking runs that waited for a device failed'))
          .finally(() => (sweeping = false));
      }, ctx.settings.limitPauseSweepMs ?? PAUSE_SWEEP_MS);
      pauseTimer.unref();
    }
  });

  ctx.onClose(async () => {
    if (pauseTimer) clearInterval(pauseTimer);
    await runs.close();
    await approvals.close();
    await core?.close();
  });
}
