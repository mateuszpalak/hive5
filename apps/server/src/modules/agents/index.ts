import { RUNNER_RESUME_GRACE_MS } from '@hive/contracts';
import type { ModuleContext, ModuleManifestInput } from '../../sdk.ts';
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

/** D86: core module, always on (the product core) */
export const manifest = { id: 'agents', optional: false, requires: [] } satisfies ModuleManifestInput;

/**
 * Agents module (PLAN §4, §4a server runner, §5): agent definitions, sidebar statuses, runs on the
 * Claude provider plugin with the acting user's account, Hive5 tools as in-process MCP, skills and
 * guidelines, approvals, and the "AI accounts" provider account API. Routes: /api/agents/*.
 */
/** F7: how often due "Resume after reset" pauses are continued */
const PAUSE_SWEEP_MS = 30_000;

export async function register(ctx: ModuleContext): Promise<void> {
  let pauseTimer: NodeJS.Timeout | null = null;
  const providers = createProvidersService(ctx);
  const approvals = new ApprovalCenter(ctx.db, ctx.bus, createApprovalAudience(ctx));
  const workspaces = new WorkspaceManager({ dataDir: ctx.config.dataDir });
  // PLAN §4b: server runs execute in the hive5-core daemon (HIVE_AGENT_RUNTIME=core|sdk|auto), but only
  // in the transitional server mode (D60 h2, HIVE_LEGACY_SERVER_RUNTIME=1). PLQ-575: off (the default),
  // no bridge to the session daemon exists and the run manager never starts a server session.
  const runtime = ctx.config.modules.agentRuntime;
  const core =
    !ctx.config.modules.legacyServerRuntime || runtime === 'sdk'
      ? null
      : new CoreBridge({ socketPath: coreSocketPath(ctx.config.dataDir, ctx.config.moduleEnv), db: ctx.db, log: ctx.log.child({ component: 'hive5-core' }) });
  const tokens = new RunTokens(ctx);
  const stopRules = createStopRules(ctx);
  // PLQ-430: autonomy levels are checked together with the rules at every tool approval (after the stops)
  const autonomy = createAutonomy(ctx);
  const rules = createPermissionRules(ctx, stopRules, autonomy);
  // PLQ-429: versions of agent results in task worktrees, accepted / revised by people
  const reviews = new ResultReviews(ctx);
  // PLQ-555 (D53): the egress allowlist runs get (org policy, project overrides)
  const egress = createEgress(ctx);
  // PLQ-561 PR 7 (D57): the flow budget of decide-and-report flows (runs park at it; workflows ask before steps)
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
  // PLQ-431: line comments on versions and on the live worktree ("Send to the agent")
  const comments = new DiffComments(ctx, reviews);
  comments.setDeps({ start: startTurn, steer: (runId, text, author) => runs.steer(runId, text, author) });
  // PLQ-561 PR 4 (D57): "Change to…" on an agent decision (revision on the clicker's limit)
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
  // PLQ-561 part 6: a workflow revision run of a changed decision point ended
  ctx.bus.on('workflow.run.updated', async ({ run }) => {
    if (!run.revisionOf || (run.status !== 'succeeded' && run.status !== 'failed' && run.status !== 'cancelled')) return;
    await decisionChanges
      .onWorkflowRunEnded(run.id, run.status, (run as { error?: string | null }).error ?? null)
      .catch((err: unknown) => ctx.log.warn({ err, workflowRunId: run.id }, 'agent decision changes after a workflow revision failed'));
  });
  registerRunMcp(ctx, { tokens, toolsFor: (runId) => runs.toolsForRun(runId) });
  const service = createAgentsService(ctx, { runs, providers, egress });
  // agents learn from people: feedback on replies, lessons, instruction proposals (learning.ts)
  const learning = createLearning(ctx, { service });
  service.proposeInstructionsChange = (input) => learning.proposals.create(input);
  // F12: the autonomy brake of agent ↔ agent chains (asked by the chat before agent-triggered runs)
  const chains = createChainBrakes(ctx, { providers });
  service.checkChain = (input) => chains.check(input).then((r) => ({ allowed: r.allowed }));
  service.checkFlowBudget = (input) => flowBudgets.checkStart(input);
  service.getFlowBudget = (flowId) => flowBudgets.get(flowId);
  // idea F3: the chat router's scoring call (cheapest model, paid by the message author)
  service.quickJudge = createQuickJudge(ctx, providers);

  ctx.services.provide('agents', service);
  ctx.services.provide('providers', providers);

  // Live run streams: `agent.run:<runId>`: same rule as reading the run (see access.ts).
  const access = createRunAccess(ctx);
  ctx.bus.registerTopicAuthorizer('agent.run', async (userId, topic) => {
    const runId = topic.slice('agent.run:'.length);
    if (!/^[0-9a-f-]{36}$/i.test(runId)) return false;
    const run = await repo.getRun(ctx.db, runId);
    return run !== null && (await access.canRead(userId, run));
  });

  // Marketplace agents: install / update / uninstall keep agent definitions in sync.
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

  // PLAN §4a: a device came back online → start the runs that waited for it
  ctx.bus.on('runner.device.changed', async ({ device }) => {
    if (device.online && !device.revokedAt) await runs.onDeviceOnline(device);
  });

  // PLQ-561 PR 3 (D57): agent decisions in Inbox, on the run page, the dashboard and the Notice Island
  const decisionReport = createDecisionReport(ctx);
  decisionReport.listen();
  registerRoutes(ctx, { service, runs, approvals, providers, rules, comments, decisionReport });
  registerPermissionRuleRoutes(ctx, rules);
  registerStopRuleRoutes(ctx, stopRules);
  registerAutonomyRoutes(ctx, autonomy);
  registerLearningRoutes(ctx, learning);
  registerLimitRoutes(ctx, { runs, chains, flows: flowBudgets });
  registerPlanRoutes(ctx, { runs });
  // PLQ-615 (D66 a2): "Share" a run with a person or a channel
  registerRunShareRoutes(ctx);
  // PLQ-561 part 8: refused tool calls and "Approve and finish" (the clicker runs and pays, D9)
  registerToolRefusalRoutes(ctx, {
    start: async (agentId, o) => ({ runId: (await runs.start(agentId, o)).runId }),
  });
  registerReviewRoutes(ctx, reviews, comments);
  registerDecisionChangeRoutes(ctx, decisionChanges);
  // PLQ-612 (D67): "Add an instruction" to a finished run (a new linked run; the caller pays, D9)
  registerContinueRunRoutes(ctx, createRunContinuation(ctx, { start: startTurn, reviews }));

  // PLQ-437: a merged PR (GitHub webhook) → remove / offer to remove its task worktree; the branch stays
  const worktreeCleanups = createWorktreeCleanups(ctx, { workspaces });
  ctx.bus.on('integration.event', async (ev) => {
    await worktreeCleanups.onIntegrationEvent(ev).catch((err: unknown) => ctx.log.warn({ err, app: ev.app, event: ev.event }, 'worktree cleanup after a merged PR failed'));
  });
  registerWorktreeCleanupRoutes(ctx, worktreeCleanups);
  registerEgressRoutes(ctx, egress);
  // PLQ-631 (D89): deleting an archived project (refused while its runs are in progress)
  ctx.onProjectDelete((tx, project) => deleteProjectData(ctx, workspaces, tx, project));

  ctx.onReady(async () => {
    ctx.services.optional('dashboard')?.register(
      agentsDashboard(ctx.db, {
        proposals: (orgId, userId, locale) => learning.proposals.decisionsFor(orgId, userId, locale),
        // F7 / F12: paused runs and braked agent chains wait for the person
        limitPauses: (orgId, userId, locale) => pauseDecisions(ctx.db, orgId, userId, locale),
        chainBrakes: (orgId, userId, locale) => chains.decisionsFor(orgId, userId, locale),
        flowBudgets: (orgId, userId, locale) => flowBudgets.decisionsFor(orgId, userId, locale),
        // PLQ-438: plans of "Plan first" runs wait for the person behind the run
        plans: (orgId, userId, locale) => planDecisions(ctx.db, orgId, userId, locale),
        // PLQ-430: "Hive5 decided for you N times today"
        autoDecided: (orgId, userId) => autonomy.today(orgId, userId),
        // PLQ-561 (D57): "Agents decided for you": decisions of decide-and-report runs to review
        agentDecisions: (orgId, userId) => decisionReport.counter(orgId, userId),
      }),
    );
    ctx.services.optional('inbox')?.register(decisionReport.inbox);
    // hive5-core sessions survived the restart: re-attach them before failing the rest
    const kept = await runs.reattachCoreRuns().catch((err: unknown) => {
      ctx.log.error({ err }, 're-attaching hive5-core runs failed');
      return [] as string[];
    });
    // device runs keep going on the device; it resumes them when it reconnects (protocol v2)
    const runners = ctx.services.optional('runners');
    let keptDevice: string[] = [];
    if (runners?.setOrphanHandler) {
      runners.setOrphanHandler((input) => runs.adoptDeviceRun(input));
      keptDevice = await runs.keepDeviceRuns(RUNNER_RESUME_GRACE_MS);
    }
    // F7: runs paused near their payer's limit have no session: they keep waiting for their decision
    const paused = await pausedRunIds(ctx.db).catch(() => [] as string[]);
    // PLQ-433: so do runs whose plan waits for a person
    const planning = await planWaitingRunIds(ctx.db).catch(() => [] as string[]);
    // PLQ-436: runs the restart interrupted wait for "Continue" (workflow steps and queued runs fail)
    const recovered = await repo.recoverRestartedRuns(ctx.db, [...kept, ...keptDevice, ...paused, ...planning]);
    if (recovered.failed) ctx.log.warn({ failed: recovered.failed }, 'marked runs interrupted by a restart as failed');
    if (recovered.pauseIds.length) {
      ctx.log.warn({ paused: recovered.pauseIds.length }, 'runs interrupted by a restart wait for "Continue"');
      await runs.announceRestartPauses(recovered.pauseIds).catch((err: unknown) => ctx.log.warn({ err }, 'announcing restart pauses failed'));
    }
    await tokens.cleanup().catch(() => 0);
    // PLQ-561 PR 4: changes queued for runs that ended during the restart, revisions that ended unnoticed
    await decisionChanges.sweep().catch((err: unknown) => ctx.log.warn({ err }, 'agent decision changes: sweep failed'));
    // F7: "Resume after reset": continue the paused runs whose window has reset; D60 (PLQ-573): block
    // the runs whose wait for a device ran out (same sweeper, HIVE_LIMIT_PAUSE_SWEEP)
    if (ctx.config.modules.limitPauseSweep) {
      let sweeping = false;
      pauseTimer = setInterval(() => {
        if (sweeping) return;
        sweeping = true;
        void runs
          .resumeDuePauses()
          .then((n) => n && ctx.log.info({ resumed: n }, 'paused runs resumed after the limit reset'))
          .catch((err: unknown) => ctx.log.warn({ err }, 'resuming paused runs failed'))
          // D60 (PLQ-573, a1): runs that waited too long for a device are blocked with "Hand off…"
          .then(() => runs.expireRunnerWaits())
          .then((n) => n && ctx.log.info({ blocked: n }, 'runs that waited for a device were blocked'))
          .catch((err: unknown) => ctx.log.warn({ err }, 'blocking runs that waited for a device failed'))
          .finally(() => (sweeping = false));
      }, ctx.config.modules.limitPauseSweepMs ?? PAUSE_SWEEP_MS);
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
