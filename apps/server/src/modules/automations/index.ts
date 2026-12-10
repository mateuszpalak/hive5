import type { ModuleContext, ModuleManifestInput } from '../../sdk.ts';
import { automationsDashboard } from './dashboard.ts';
import { CatalogBridge } from './catalog-bridge.ts';
import { AutomationEngine } from './engine.ts';
import { Integrations } from './integrations.ts';
import { PollersRepo, PollManager, SeenEvents } from './polling.ts';
import { AutomationsRepo, RunsRepo } from './repo.ts';
import { registerRoutes } from './routes.ts';
import { Scheduler } from './schedule.ts';
import { createAutomationsService, type AutomationsCore } from './service.ts';
import { registerWebhookRoutes } from './webhooks.ts';
import './types.ts';

/** D86: optional, an org admin or owner may switch it off (data kept, migrations still run) */
export const manifest = { id: 'automations', optional: true, requires: [] } satisfies ModuleManifestInput;

export type { AutomationsCore } from './service.ts';

/** Test hooks (not part of the public service contract). */
export interface AutomationsInternals {
  engine: AutomationEngine;
  scheduler: Scheduler;
  integrations: Integrations;
  service: AutomationsCore;
  polls: PollManager;
}

const internals = new WeakMap<object, AutomationsInternals>();

/** Internals of a registered module, keyed by its service object (tests only). */
export function automationsInternals(service: object): AutomationsInternals | undefined {
  return internals.get(service);
}

export async function register(ctx: ModuleContext): Promise<void> {
  const repo = new AutomationsRepo(ctx.db);
  const runs = new RunsRepo(ctx.db);
  const seen = new SeenEvents(ctx.db);
  const pollers = new PollersRepo(ctx.db);
  const engine = new AutomationEngine(ctx, repo, runs, seen);
  const integrations = new Integrations(ctx, async (orgId, source, event, payload) => {
    await engine.emitTrigger({ orgId, kind: 'webhook', source, event, payload });
  });
  integrations.attachDelivery(pollers, seen);
  const polls = new PollManager({ ctx, repo: pollers, seen, integrations, engine, automations: repo });
  const scheduler = new Scheduler(
    async (automationId, slot) => {
      await engine.fireSchedule(automationId, slot);
    },
    (automationId, err) => ctx.log.error({ err, automationId }, 'scheduled automation failed'),
  );
  const service = createAutomationsService({ ctx, repo, engine, scheduler, integrations, polls });
  ctx.services.provide('automations', service);
  internals.set(service, { engine, scheduler, integrations, service, polls });

  registerRoutes(ctx, { service, runs, integrations, polls, pollers });
  registerWebhookRoutes(ctx, { integrations, engine });

  const bridge = new CatalogBridge(ctx, repo, service);
  const offBus = ctx.bus.onAny(async (type, payload) => {
    if (type.startsWith('marketplace.')) await bridge.onEvent(type, payload);
    await engine.onBusEvent(type, payload);
  });
  // PLQ-574 (D60, a1): a device of the owner came online: automatic starts waiting for it run now
  const offDevice = ctx.bus.on('runner.device.changed', async ({ device }) => {
    if (!device.online || device.revokedAt) return;
    await engine.resumeWaiting(device).catch((err: unknown) => ctx.log.warn({ err, deviceId: device.id }, 'resuming automation runs waiting for a device failed'));
  });

  // PLQ-631 (D89): deleting an archived project: automations stay without the project; the
  // integrations' project mappings (Sentry) drop the project
  ctx.onProjectDelete(async (tx, project) => {
    await tx`UPDATE automations SET project_id = NULL WHERE project_id = ${project.id}`;
    await tx`
      UPDATE automation_integrations
      SET settings = jsonb_set(settings, '{projects}', (
        SELECT coalesce(jsonb_agg(e ORDER BY n), '[]'::jsonb) FROM jsonb_array_elements(settings -> 'projects') WITH ORDINALITY AS x(e, n)
        WHERE e ->> 'projectId' IS DISTINCT FROM ${project.id}::text))
      WHERE org_id = ${project.orgId} AND jsonb_typeof(settings -> 'projects') = 'array'`;
  });

  ctx.onReady(async () => {
    ctx.services.optional('dashboard')?.register(automationsDashboard(ctx.db));
    const stale = await runs.failStale();
    if (stale) ctx.log.warn({ stale }, 'marked interrupted automation runs as failed');
    for (const automation of await repo.listEnabledSchedules()) {
      if (automation.trigger.kind === 'schedule') scheduler.sync(automation.id, automation.trigger, true);
    }
    ctx.log.info({ schedules: scheduler.size }, 'automations scheduler started');
    void bridge.syncAll().catch((err) => ctx.log.warn({ err }, 'catalog automations sync failed'));
    // ticks missed while the server was down, then a watchdog for sleep / clock jumps
    if (ctx.config.modules.automationsBackground) {
      void engine.catchUpAll().catch((err) => ctx.log.warn({ err }, 'schedule catch-up failed'));
      watchdog = setInterval(() => {
        void engine.catchUpAll().catch((err) => ctx.log.warn({ err }, 'schedule catch-up failed'));
        // PLQ-574 (a1): waits for the owner's device end after 24 h
        void engine.expireWaiting().catch((err) => ctx.log.warn({ err }, 'automation runner hold sweep failed'));
      }, 60_000);
      watchdog.unref?.();
      polls.start();
    }
  });

  let watchdog: ReturnType<typeof setInterval> | null = null;
  ctx.onClose(async () => {
    offBus();
    offDevice();
    if (watchdog) clearInterval(watchdog);
    scheduler.stop();
    await polls.stop();
    await engine.close();
  });
}
