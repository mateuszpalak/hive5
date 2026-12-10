import type { Id, JsonObject } from '@hive/contracts';
import type { AppPlugin } from '@hive/plugin-sdk';
import { badRequest, notFound, type ModuleContext, sm } from '../../../sdk.ts';
import { clampInterval, DEFAULT_POLL_INTERVAL_SECONDS, pollersOf, toPollerStatus, type PollersRepo, type SeenEvents } from '../polling.ts';
import type { IntegrationDelivery, IntegrationSummary } from '../types.ts';
import type { ProjectMapping } from './mapping.ts';
import { fieldsOf, isSet, type IntegrationStore } from './store.ts';

export type DeliveryLinks = () => { pollers: PollersRepo | null; seen: SeenEvents | null };

export type IntegrationSummaries = ReturnType<typeof createIntegrationSummaries>;

export function createIntegrationSummaries(
  ctx: ModuleContext,
  store: IntegrationStore,
  mapping: Pick<ProjectMapping, 'withMapping'>,
  links: DeliveryLinks,
  webhookUrl: (slug: string, orgId: Id) => string,
) {
  async function installedMeta(orgId: Id, slug: string): Promise<{ name?: string | undefined; description?: string | undefined; icon?: string | null | undefined }> {
    try {
      const manifest = (await store.marketplace()?.getInstalledItem({ orgId, kind: 'app', slug }))?.manifest;
      const str = (v: unknown) => (typeof v === 'string' ? v : undefined);
      return manifest ? { name: str(manifest['name']), description: str(manifest['description']), icon: str(manifest['icon']) ?? null } : {};
    } catch {
      return {};
    }
  }

  async function summary(orgId: Id, slug: string): Promise<IntegrationSummary> {
    const app = store.availableApps().find((a) => a.slug === slug);
    const raw = await store.rawSettings(orgId, slug);
    const plugin = app ? await store.plugin(slug, raw?.version ?? undefined) : null;
    const fields = fieldsOf(plugin, app?.manifest);
    const secretKeys = new Set(fields.filter((f) => f.type === 'secret').map((f) => f.key));
    let configured = false;
    if (plugin && raw) configured = plugin.settingsSchema.safeParse(await mapping.withMapping(orgId, slug, raw.settings)).success;
    const publicSettings: JsonObject = {};
    for (const [k, v] of Object.entries(raw?.settings ?? {})) if (!secretKeys.has(k)) publicSettings[k] = v;
    const delivery = await deliveryFor(orgId, slug, plugin, raw?.settings ?? {}, secretKeys);
    const meta = app ? { name: app.manifest.name, description: app.manifest.description, icon: app.manifest.icon ?? null } : await installedMeta(orgId, slug);
    return {
      delivery,
      slug,
      name: meta.name ?? slug.charAt(0).toUpperCase() + slug.slice(1),
      description: meta.description ?? '',
      version: raw?.version ?? app?.version ?? null,
      icon: meta.icon ?? null,
      available: !!plugin,
      configured,
      enabled: raw?.enabled ?? false,
      settings: publicSettings,
      secrets: Object.fromEntries([...secretKeys].map((k) => [k, isSet(raw?.settings[k])])),
      fields: fields.map((f) => ({
        key: f.key,
        label: f.label,
        type: f.type,
        required: f.required,
        ...(f.help !== undefined ? { help: f.help } : {}),
        ...(f.placeholder !== undefined ? { placeholder: f.placeholder } : {}),
        ...(f.options !== undefined ? { options: f.options } : {}),
      })),
      webhookUrl: webhookUrl(slug, orgId),
      webhookEvents: app?.manifest.app.webhooks ?? [],
      tools: app?.manifest.app.tools ?? [],
      actions: app?.manifest.app.actions ?? [],
      updatedAt: raw?.updatedAt ?? null,
    };
  }

  async function deliveryFor(orgId: Id, slug: string, plugin: AppPlugin | null, settings: JsonObject, secretKeys: Set<string>): Promise<IntegrationDelivery> {
    const pollers = pollersOf(plugin);
    const { pollers: pollRepo, seen } = links();
    const rows = pollRepo ? await pollRepo.listForIntegration(orgId, slug) : [];
    const activity = seen ? await seen.webhookActivity(orgId, slug) : null;
    const defaults = Object.values(pollers).map((p) => p.defaultIntervalSeconds);
    const defaultIntervalSeconds = clampInterval(defaults.length ? Math.min(...defaults) : DEFAULT_POLL_INTERVAL_SECONDS);
    const enabledRows = rows.filter((r) => r.enabled && pollers[r.poller]);
    const intervalSeconds = enabledRows[0]?.intervalSeconds ?? rows[0]?.intervalSeconds ?? defaultIntervalSeconds;
    const webhookConfigured = [...secretKeys].some((k) => /webhook/i.test(k) && isSet(settings[k]));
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
    };
  }

  return { summary, delivery: deliveryFor };
}

export function createIntegrationCatalog(ctx: ModuleContext, store: IntegrationStore, links: DeliveryLinks, summaryOf: IntegrationSummaries['summary']) {
  async function isBuiltinApp(orgId: Id, slug: string): Promise<boolean> {
    const manifest = (await store.marketplace()?.getInstalledItem({ orgId, kind: 'app', slug }))?.manifest;
    const app = manifest?.['app'];
    return typeof app === 'object' && app !== null && !Array.isArray(app) && app['builtin'] === true;
  }

  async function setPolling(orgId: Id, slug: string, input: { enabled: boolean; intervalSeconds?: number | undefined }, userId: Id): Promise<IntegrationSummary> {
    const pollRepo = links().pollers;
    if (!pollRepo) throw badRequest(sm('pollingUnavailable'));
    const raw = await store.rawSettings(orgId, slug);
    const plugin = await store.plugin(slug, raw?.version ?? undefined);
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
    return summaryOf(orgId, slug);
  }

  async function list(orgId: Id): Promise<IntegrationSummary[]> {
    const slugs = new Set<string>();
    const installed = new Map<string, { enabled: boolean; version: string }>();
    const marketplace = store.marketplace();
    if (marketplace) {
      try {
        for (const i of await marketplace.getInstalled({ orgId, kind: 'app' })) {
          if (await isBuiltinApp(orgId, i.slug)) continue;
          slugs.add(i.slug);
          installed.set(i.slug, { enabled: i.enabled, version: i.version });
        }
      } catch (err) {
        ctx.log.warn({ err, orgId }, 'marketplace installations unavailable');
      }
    }
    const rows = await ctx.db<{ slug: string; hasSecrets: boolean }[]>`
      SELECT slug, secrets IS NOT NULL AS has_secrets FROM automation_integrations WHERE org_id = ${orgId}`;
    for (const r of rows) if (!marketplace || r.hasSecrets) slugs.add(r.slug);
    return Promise.all(
      [...slugs].sort().map(async (slug) => {
        const summary = await summaryOf(orgId, slug);
        const inst = installed.get(slug);
        return inst && !summary.available ? { ...summary, enabled: inst.enabled, version: summary.version ?? inst.version } : summary;
      }),
    );
  }

  return { setPolling, list };
}
