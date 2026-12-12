import type { AppSummary, Id, JsonObject } from '@hive/contracts';
import type { ModuleContext } from '../../sdk.ts';
import type { ProjectMapping } from './mapping.ts';
import { fieldsOf, isSet, type IntegrationStore } from './store.ts';

export type AppSummaries = ReturnType<typeof createAppSummaries>;

export function createAppSummaries(ctx: ModuleContext, store: IntegrationStore, mapping: Pick<ProjectMapping, 'withMapping'>, webhookUrl: (slug: string, orgId: Id) => string) {
  async function installedMeta(orgId: Id, slug: string): Promise<{ name?: string | undefined; description?: string | undefined; icon?: string | null | undefined }> {
    try {
      const manifest = (await store.marketplace()?.getInstalledItem({ orgId, kind: 'app', slug }))?.manifest;
      const str = (v: unknown) => (typeof v === 'string' ? v : undefined);
      return manifest ? { name: str(manifest['name']), description: str(manifest['description']), icon: str(manifest['icon']) ?? null } : {};
    } catch {
      return {};
    }
  }

  async function summary(orgId: Id, slug: string): Promise<AppSummary> {
    const app = store.availableApps().find((a) => a.slug === slug);
    const raw = await store.rawSettings(orgId, slug);
    const plugin = app ? await store.plugin(slug, raw?.version ?? undefined) : null;
    const fields = fieldsOf(plugin, app?.manifest);
    const secretKeys = new Set(fields.filter((f) => f.type === 'secret').map((f) => f.key));
    let configured = false;
    if (plugin && raw) configured = plugin.settingsSchema.safeParse(await mapping.withMapping(orgId, slug, raw.settings)).success;
    const publicSettings: JsonObject = {};
    for (const [k, v] of Object.entries(raw?.settings ?? {})) if (!secretKeys.has(k)) publicSettings[k] = v;
    const meta = app ? { name: app.manifest.name, description: app.manifest.description, icon: app.manifest.icon ?? null } : await installedMeta(orgId, slug);
    return {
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

  async function isBuiltinApp(orgId: Id, slug: string): Promise<boolean> {
    const manifest = (await store.marketplace()?.getInstalledItem({ orgId, kind: 'app', slug }))?.manifest;
    const app = manifest?.['app'];
    return typeof app === 'object' && app !== null && !Array.isArray(app) && app['builtin'] === true;
  }

  async function list(orgId: Id): Promise<AppSummary[]> {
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
        const one = await summary(orgId, slug);
        const inst = installed.get(slug);
        return inst && !one.available ? { ...one, enabled: inst.enabled, version: one.version ?? inst.version } : one;
      }),
    );
  }

  return { summary, list };
}
