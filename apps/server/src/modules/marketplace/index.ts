import semver from 'semver';
import type { ModuleContext, ModuleManifestInput } from '../../sdk.ts';
import './types.ts';
import { createOrgItems } from './org-items.ts';
import { registerRoutes } from './routes.ts';
import { createMarketplaceService } from './service.ts';
import { createTemplateChannels } from './template-channels.ts';
import { registerWebhooks } from './webhooks.ts';

/** D86: core module, always on (providers and apps are installed here) */
export const manifest = { id: 'marketplace', optional: false, requires: [] } satisfies ModuleManifestInput;

/**
 * Marketplace (PLAN §6): built-in catalog (catalog/ + plugins/) and org items, per-org
 * installations with dependency resolution, updates, settings (encrypted secrets), app webhooks.
 */
export async function register(ctx: ModuleContext): Promise<void> {
  const service = createMarketplaceService(ctx);
  const orgItems = createOrgItems(ctx, service);
  ctx.services.provide('marketplace', service);

  registerRoutes(ctx, service, orgItems, createTemplateChannels(ctx, service));
  registerWebhooks(ctx, service);

  ctx.onReady(async () => {
    const { index, errors } = await service.catalog();
    ctx.log.info({ items: index.latestAll().length, errors: errors.length }, 'marketplace catalog loaded');
    // activate the highest installed version of every code plugin (hot-swappable later)
    const rows = await ctx.db<{ kind: 'app' | 'provider'; slug: string; version: string }[]>`
      SELECT kind, slug, version FROM installations WHERE kind IN ('app', 'provider') AND enabled`;
    const best = new Map<string, string>();
    for (const r of rows) {
      const prev = best.get(r.slug);
      if (!prev || semver.gt(r.version, prev)) best.set(r.slug, r.version);
    }
    for (const [slug, version] of best) {
      const kind = rows.find((r) => r.slug === slug)!.kind;
      if (!index.get(kind, slug, version)?.codeDir) continue;
      await ctx.plugins.activate(slug, version).catch((err: unknown) => ctx.log.warn({ err, slug, version }, 'plugin activation failed'));
    }
  });
}
