import { isModuleOn, type ModuleManifestInput } from '../../sdk.ts';
import { automationsDashboard } from './dashboard.ts';
import { CatalogBridge } from './catalog-bridge.ts';
import { AutomationEngine } from './engine.ts';
import { createIntegrationCatalog, type IntegrationCatalog } from './integrations.ts';
import { createPrFixLoop, type PrFixLoop } from './pr-fix/loop.ts';
import { registerPrFixRoutes } from './pr-fix/routes.ts';
import { createPrFixViews } from './pr-fix/view.ts';
import { PollersRepo, PollManager, SeenEvents } from './polling.ts';
import { AutomationsRepo, RunsRepo } from './repo.ts';
import { registerRoutes } from './routes.ts';
import { Scheduler } from './schedule.ts';
import { createAutomationsService, type AutomationsCore } from './service.ts';
import './types.ts';
import { automationsSettings, type AutomationsContext } from './settings.ts';

export const manifest = { id: 'automations', optional: true, requires: [], settings: automationsSettings } satisfies ModuleManifestInput;

const PR_FIX_SWEEP_MS = 15_000;

export type { AutomationsCore } from './service.ts';

export interface AutomationsInternals {
  engine: AutomationEngine;
  scheduler: Scheduler;
  integrations: IntegrationCatalog;
  service: AutomationsCore;
  polls: PollManager;
  prFixes: PrFixLoop;
}

const internals = new WeakMap<object, AutomationsInternals>();

export function automationsInternals(service: object): AutomationsInternals | undefined {
  return internals.get(service);
}

export async function register(ctx: AutomationsContext): Promise<void> {
  const repo = new AutomationsRepo(ctx.db, ctx.log);
  const runs = new RunsRepo(ctx.db, ctx.log);
  const seen = new SeenEvents(ctx.db);
  const pollers = new PollersRepo(ctx.db);
  const prFixes = createPrFixLoop(ctx);
  const prFixViews = createPrFixViews(ctx, prFixes);
  const engine = new AutomationEngine(ctx, repo, runs, seen, prFixes);
  const apps = () => ctx.services.get('apps');
  const integrations = createIntegrationCatalog(ctx, apps, pollers, seen);
  const polls = new PollManager({ ctx, repo: pollers, seen, apps, engine, automations: repo });
  const scheduler = new Scheduler(
    async (automationId, slot) => {
      await engine.fireSchedule(automationId, slot);
    },
    (automationId, err) => ctx.log.error({ err, automationId }, 'scheduled automation failed'),
  );
  const service = createAutomationsService({ ctx, repo, engine, scheduler, apps, polls });
  ctx.services.provide('automations', service);
  ctx.services.provide('appAutomations', {
    emitTrigger: (input) => engine.emitTrigger(input),
    isOn: (orgId) => isModuleOn(ctx, orgId, 'automations'),
  });
  internals.set(service, { engine, scheduler, integrations, service, polls, prFixes });

  registerPrFixRoutes(ctx, prFixes, prFixViews);
  registerRoutes(ctx, { service, runs, apps, integrations, polls, pollers });

  const bridge = new CatalogBridge(ctx, repo, service);
  const offBus = ctx.bus.onAny(async (type, payload) => {
    if (type.startsWith('marketplace.')) await bridge.onEvent(type, payload);
    await engine.onBusEvent(type, payload);
  });
  const offDevice = ctx.bus.on('runner.device.changed', async ({ device }) => {
    if (!device.online || device.revokedAt) return;
    await engine.resumeWaiting(device).catch((err: unknown) => ctx.log.warn({ err, deviceId: device.id }, 'resuming automation runs waiting for a device failed'));
  });

  const offPulls = ctx.bus.on('integration.event', (event) => prFixes.onIntegrationEvent(event).catch((err: unknown) => ctx.log.warn({ err }, 'pull request fix event failed')));
  const offFixRuns = ctx.bus.on('agent.run.finished', ({ runId }) => prFixes.onRunFinished(runId).catch((err: unknown) => ctx.log.warn({ err, runId }, 'pull request fix run not settled')));

  ctx.onProjectDelete(async (tx, project) => {
    await tx`UPDATE automations SET project_id = NULL WHERE project_id = ${project.id}`;
  });

  ctx.onReady(async () => {
    ctx.services.optional('dashboard')?.register(automationsDashboard(ctx.db, prFixViews));
    const stale = await runs.failStale();
    if (stale) ctx.log.warn({ stale }, 'marked interrupted automation runs as failed');
    for (const automation of await repo.listEnabledSchedules()) {
      if (automation.trigger.kind === 'schedule') scheduler.sync(automation.id, automation.trigger, true);
    }
    ctx.log.info({ schedules: scheduler.size }, 'automations scheduler started');
    void bridge.syncAll().catch((err) => ctx.log.warn({ err }, 'catalog automations sync failed'));
    if (ctx.settings.background) {
      void engine.catchUpAll().catch((err) => ctx.log.warn({ err }, 'schedule catch-up failed'));
      watchdog = setInterval(() => {
        void engine.catchUpAll().catch((err) => ctx.log.warn({ err }, 'schedule catch-up failed'));
        void engine.expireWaiting().catch((err) => ctx.log.warn({ err }, 'automation runner hold sweep failed'));
      }, 60_000);
      watchdog.unref?.();
      fixSweep = setInterval(() => void prFixes.sweep().catch((err: unknown) => ctx.log.warn({ err }, 'pull request fix sweep failed')), PR_FIX_SWEEP_MS);
      fixSweep.unref?.();
      polls.start();
    }
  });

  let watchdog: ReturnType<typeof setInterval> | null = null;
  let fixSweep: ReturnType<typeof setInterval> | null = null;
  ctx.onClose(async () => {
    offBus();
    offDevice();
    offPulls();
    offFixRuns();
    if (fixSweep) clearInterval(fixSweep);
    if (watchdog) clearInterval(watchdog);
    scheduler.stop();
    await polls.stop();
    await engine.close();
  });
}
