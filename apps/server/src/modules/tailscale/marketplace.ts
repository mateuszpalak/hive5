import { TAILSCALE_APP_SLUG } from '@hive/contracts';
import type { ModuleContext } from '../../sdk.ts';
import type { TailscaleIntegration } from './integration.ts';

export function syncWithMarketplace(ctx: ModuleContext, ts: TailscaleIntegration): void {
  ctx.bus.on('marketplace.uninstalled', async ({ orgId, kind, slug }) => {
    if (kind !== 'app' || slug !== TAILSCALE_APP_SLUG) return;
    const removed = await ts.repo.remove(orgId);
    ts.client.forget(orgId);
    if (removed) await ctx.audit({ orgId, actor: { kind: 'system' }, action: 'runner.tailscale.disconnected', data: { reason: 'marketplace.uninstall' } });
  });

  ctx.onReady(async () => {
    const marketplace = ctx.services.optional('marketplace');
    if (!marketplace) return;
    for (const { orgId, connectedBy } of await ts.repo.connectedOrgs()) {
      try {
        if (await marketplace.getInstalledItem({ orgId, kind: 'app', slug: TAILSCALE_APP_SLUG })) continue;
        const actingUserId = connectedBy ?? (await ctx.identity.listMembers(orgId)).find((m) => m.role === 'owner')?.userId;
        if (!actingUserId) {
          ctx.log.warn({ orgId }, 'tailscale: no one to install the Tailscale item as; an admin installs it from the Marketplace');
          continue;
        }
        await marketplace.install({ orgId, kind: 'app', slug: TAILSCALE_APP_SLUG, actingUserId });
        ctx.log.info({ orgId }, 'tailscale: installed the Tailscale item for an org that was already connected');
      } catch (err) {
        ctx.log.warn({ err, orgId }, 'tailscale: could not install the Tailscale item for a connected org');
      }
    }
  });
}
