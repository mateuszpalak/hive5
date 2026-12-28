import type { AppsService, AppSummary, AutomationDeliveryProblem, Id } from '@hive/contracts';
import type { AppPlugin } from '@hive/plugin-sdk';
import { badRequest, notFound, type ModuleContext, sm } from '../../sdk.ts';
import { clampInterval, DEFAULT_POLL_INTERVAL_SECONDS, pollersOf, toPollerStatus, type PollersRepo, type SeenEvents } from './polling.ts';
import type { IntegrationDelivery, IntegrationSummary } from './types.ts';

export type IntegrationCatalog = ReturnType<typeof createIntegrationCatalog>;

export function isAvailableApp(apps: AppsService, slug: string): boolean {
  return apps.availableApps().some((a) => a.slug === slug);
}

export function createIntegrationCatalog(ctx: ModuleContext, apps: () => AppsService, pollRepo: PollersRepo, seen: SeenEvents) {
  async function pluginOf(slug: string, version: string | null): Promise<AppPlugin | null> {
    try {
      return await ctx.plugins.getApp(slug, version ?? undefined);
    } catch (err) {
      ctx.log.debug({ err, slug }, 'app plugin not available');
      return null;
    }
  }

  function triggersOfNewerVersion(app: AppSummary): AutomationDeliveryProblem[] {
    const installed = ctx.plugins.available(app.slug).find((v) => v.version === app.version)?.manifest;
    const newest = apps()
      .availableApps()
      .find((a) => a.slug === app.slug);
    if (installed?.kind !== 'app' || !newest || newest.version === app.version) return [];
    const triggers = newest.webhooks.filter((event) => !installed.app.webhooks.includes(event));
    return triggers.length ? [{ kind: 'version', name: newest.version, triggers, confirmed: true }] : [];
  }

  async function problemsOf(orgId: Id, app: AppSummary): Promise<AutomationDeliveryProblem[]> {
    if (!app.available || !app.configured) return [];
    const loaded = await apps().load(orgId, app.slug);
    const reported = await loaded?.plugin.webhook?.problems?.(loaded.ctx).catch((err: unknown) => {
      ctx.log.warn({ err, slug: app.slug }, 'the app could not say what its triggers are missing');
      return [];
    });
    return [...triggersOfNewerVersion(app), ...(reported ?? [])];
  }

  async function deliveryFor(orgId: Id, app: AppSummary): Promise<IntegrationDelivery> {
    const plugin = app.available ? await pluginOf(app.slug, app.version) : null;
    const pollers = pollersOf(plugin);
    const rows = await pollRepo.listForIntegration(orgId, app.slug);
    const activity = await seen.webhookActivity(orgId, app.slug);
    const defaults = Object.values(pollers).map((p) => p.defaultIntervalSeconds);
    const defaultIntervalSeconds = clampInterval(defaults.length ? Math.min(...defaults) : DEFAULT_POLL_INTERVAL_SECONDS);
    const enabledRows = rows.filter((r) => r.enabled && pollers[r.poller]);
    const intervalSeconds = enabledRows[0]?.intervalSeconds ?? rows[0]?.intervalSeconds ?? defaultIntervalSeconds;
    const webhookConfigured = Object.entries(app.secrets).some(([k, set]) => set && /webhook/i.test(k));
    const polling = enabledRows.length > 0;
    const webhook = webhookConfigured || !!activity?.lastWebhookAt;
    return {
      mode: webhook && polling ? 'webhook+polling' : webhook ? 'webhook' : polling ? 'polling' : 'none',
      webhook: { configured: webhookConfigured, lastAt: activity?.lastWebhookAt ?? null, lastEvent: activity?.lastWebhookEvent ?? null, count: activity?.webhookCount ?? 0 },
      polling: {
        supported: Object.keys(pollers).length > 0,
        enabled: polling,
        intervalSeconds,
        defaultIntervalSeconds,
        pollers: Object.entries(pollers).map(([id, def]) =>
          toPollerStatus(
            rows.find((r) => r.poller === id),
            id,
            def,
            intervalSeconds,
          ),
        ),
      },
      problems: await problemsOf(orgId, app),
    };
  }

  async function withDelivery(orgId: Id, app: AppSummary): Promise<IntegrationSummary> {
    return { ...app, delivery: await deliveryFor(orgId, app) };
  }

  async function summary(orgId: Id, slug: string): Promise<IntegrationSummary> {
    return withDelivery(orgId, await apps().summary(orgId, slug));
  }

  async function list(orgId: Id): Promise<IntegrationSummary[]> {
    return Promise.all((await apps().list(orgId)).map((app) => withDelivery(orgId, app)));
  }

  async function setPolling(orgId: Id, slug: string, input: { enabled: boolean; intervalSeconds?: number | undefined }, userId: Id): Promise<IntegrationSummary> {
    const plugin = await pluginOf(slug, (await apps().summary(orgId, slug)).version);
    if (!plugin) throw notFound(sm('integrationNotAvailable', { slug }));
    const pollers = pollersOf(plugin);
    if (input.enabled && Object.keys(pollers).length === 0) {
      throw badRequest(sm('installedVersionAppDoesNotSupport', { name: plugin.name }));
    }
    const current = await pollRepo.listForIntegration(orgId, slug);
    for (const [id, def] of Object.entries(pollers)) {
      const intervalSeconds = clampInterval(input.intervalSeconds ?? current.find((r) => r.poller === id)?.intervalSeconds ?? def.defaultIntervalSeconds);
      await pollRepo.upsertIntegration({ orgId, source: slug, poller: id, enabled: input.enabled, intervalSeconds });
    }
    for (const row of current) {
      if (!pollers[row.poller] && row.enabled) await pollRepo.upsertIntegration({ orgId, source: slug, poller: row.poller, enabled: false, intervalSeconds: row.intervalSeconds });
    }
    await ctx.audit({
      orgId,
      actor: { kind: 'user', id: userId },
      action: 'automations.integration.polling',
      target: slug,
      data: { enabled: input.enabled, intervalSeconds: input.intervalSeconds ?? null },
    });
    return summary(orgId, slug);
  }

  return { withDelivery, summary, list, setPolling };
}
