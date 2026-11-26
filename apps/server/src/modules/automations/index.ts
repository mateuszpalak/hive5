import type { ModuleContext } from '../../sdk.ts';
import { CatalogBridge } from './catalog-bridge.ts';
import { AutomationEngine } from './engine.ts';
import { Integrations } from './integrations.ts';
import { AutomationsRepo, RunsRepo } from './repo.ts';
import { registerRoutes } from './routes.ts';
import { Scheduler } from './schedule.ts';
import { createAutomationsService, type AutomationsCore } from './service.ts';
import { registerWebhookRoutes } from './webhooks.ts';
import './types.ts';

export type { AutomationsCore } from './service.ts';

/** Test hooks (not part of the public service contract). */
export interface AutomationsInternals {
  engine: AutomationEngine;
  scheduler: Scheduler;
  integrations: Integrations;
  service: AutomationsCore;
}

const internals = new WeakMap<object, AutomationsInternals>();

/** Internals of a registered module, keyed by its service object (tests only). */
export function automationsInternals(service: object): AutomationsInternals | undefined {
  return internals.get(service);
}

export async function register(ctx: ModuleContext): Promise<void> {
  const repo = new AutomationsRepo(ctx.db);
  const runs = new RunsRepo(ctx.db);
  const engine = new AutomationEngine(ctx, repo, runs);
  const integrations = new Integrations(ctx, async (orgId, source, event, payload) => {
    await engine.emitTrigger({ orgId, kind: 'webhook', source, event, payload });
  });
  const scheduler = new Scheduler(
    async (automationId, slot) => {
      await engine.fireSchedule(automationId, slot);
    },
    (automationId, err) => ctx.log.error({ err, automationId }, 'scheduled automation failed'),
  );
  const service = createAutomationsService({ ctx, repo, engine, scheduler, integrations });
  ctx.services.provide('automations', service);
  internals.set(service, { engine, scheduler, integrations, service });

  registerRoutes(ctx, { service, runs, integrations });
  registerWebhookRoutes(ctx, { integrations, engine });

  const bridge = new CatalogBridge(ctx, repo, service);
  const offBus = ctx.bus.onAny(async (type, payload) => {
    if (type.startsWith('marketplace.')) await bridge.onEvent(type, payload);
    await engine.onBusEvent(type, payload);
  });

  ctx.onReady(async () => {
    const stale = await runs.failStale();
    if (stale) ctx.log.warn({ stale }, 'marked interrupted automation runs as failed');
    for (const automation of await repo.listEnabledSchedules()) {
      if (automation.trigger.kind === 'schedule') scheduler.sync(automation.id, automation.trigger, true);
    }
    ctx.log.info({ schedules: scheduler.size }, 'automations scheduler started');
    void bridge.syncAll().catch((err) => ctx.log.warn({ err }, 'catalog automations sync failed'));
  });

  ctx.onClose(async () => {
    offBus();
    scheduler.stop();
    await engine.close();
  });
}
