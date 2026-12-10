import { z } from 'zod';
import type { Id, JsonObject, MarketplaceService } from '@hive/contracts';
import type { AppContext, AppPlugin, AppManifest, SettingsField } from '@hive/plugin-sdk';
import type { ModuleContext } from '../../../sdk.ts';
import type { JsonSecretBox } from '../crypto.ts';

export interface IntegrationRow {
  orgId: Id;
  slug: string;
  enabled: boolean;
  settings: JsonObject;
  secrets: string | null;
  updatedAt: string;
}

export interface LoadedIntegration {
  slug: string;
  plugin: AppPlugin;
  ctx: AppContext;
  secretKeys: string[];
}

export type IntegrationEmit = (orgId: Id, source: string, event: string, payload: JsonObject) => Promise<void>;

export type RawIntegrationSettings = { enabled: boolean; settings: JsonObject; source: 'marketplace' | 'automations'; version: string | null; updatedAt: string | null };

const sealedSecretsSchema = z.record(z.string(), z.string());

export function zodIssues(err: unknown): { path: string; message: string }[] {
  const issues = (err as { issues?: { path: (string | number)[]; message: string }[] }).issues ?? [];
  return issues.map((i) => ({ path: i.path.join('.'), message: i.message }));
}

export function isSet(v: unknown): boolean {
  return v !== undefined && v !== null && v !== '';
}

export function fieldsOf(plugin: AppPlugin | null, manifest: AppManifest | undefined): SettingsField[] {
  return plugin?.settingsFields ?? manifest?.app.settings ?? [];
}

export type IntegrationStore = ReturnType<typeof createIntegrationStore>;

export function createIntegrationStore(ctx: ModuleContext, box: JsonSecretBox) {
  function marketplace(): MarketplaceService | null {
    return ctx.services.optional('marketplace') ?? null;
  }

  function availableApps(): { slug: string; version: string; manifest: AppManifest }[] {
    const seen = new Map<string, { slug: string; version: string; manifest: AppManifest }>();
    for (const info of ctx.plugins.available()) {
      if (info.manifest.kind !== 'app' || seen.has(info.slug)) continue;
      const version = ctx.plugins.activeVersion(info.slug) ?? info.version;
      const active = ctx.plugins.available(info.slug).find((v) => v.version === version) ?? info;
      seen.set(info.slug, { slug: info.slug, version: active.version, manifest: active.manifest as AppManifest });
    }
    return [...seen.values()].sort((a, b) => a.slug.localeCompare(b.slug));
  }

  async function plugin(slug: string, version?: string): Promise<AppPlugin | null> {
    try {
      return await ctx.plugins.getApp(slug, version);
    } catch (err) {
      ctx.log.debug({ err, slug }, 'app plugin not available');
      return null;
    }
  }

  async function row(orgId: Id, slug: string): Promise<IntegrationRow | null> {
    const [found] = await ctx.db<IntegrationRow[]>`
      SELECT org_id, slug, enabled, settings, secrets, updated_at FROM automation_integrations WHERE org_id = ${orgId} AND slug = ${slug}`;
    return found ?? null;
  }

  function secrets(stored: IntegrationRow | null): Record<string, string> {
    if (!stored?.secrets) return {};
    const opened = box.open(stored.secrets, sealedSecretsSchema);
    if (opened.ok) return opened.value;
    const level = opened.reason === 'unreadable' ? 'debug' : 'warn';
    ctx.log[level]({ slug: stored.slug, reason: opened.reason }, 'stored integration secrets cannot be read; treating them as not configured');
    return {};
  }

  async function rawSettings(orgId: Id, slug: string): Promise<RawIntegrationSettings | null> {
    const stored = await row(orgId, slug);
    const market = marketplace();
    if (market) {
      try {
        const item = await market.getInstalledItem({ orgId, kind: 'app', slug });
        if (item) {
          const settings = (await market.getAppSettings({ orgId, slug })) ?? {};
          return {
            enabled: item.installation.enabled,
            settings: { ...(stored?.settings ?? {}), ...settings },
            source: 'marketplace',
            version: item.installation.version,
            updatedAt: item.installation.updatedAt ?? stored?.updatedAt ?? null,
          };
        }
      } catch (err) {
        ctx.log.warn({ err, slug, orgId }, 'marketplace settings unavailable');
      }
    }
    if (!stored) return null;
    return { enabled: stored.enabled, settings: { ...stored.settings, ...secrets(stored) }, source: 'automations', version: null, updatedAt: stored.updatedAt };
  }

  return { marketplace, availableApps, plugin, row, rawSettings };
}
