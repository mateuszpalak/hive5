import type { ModuleContext, ModuleManifestInput } from '../../sdk.ts';
import { createTailscaleIntegration, MODULE_ID } from './integration.ts';
import { syncWithMarketplace } from './marketplace.ts';
import { registerTailscaleRoutes } from './routes.ts';

export const manifest = { id: MODULE_ID, optional: true, requires: [] } satisfies ModuleManifestInput;

export async function register(ctx: ModuleContext): Promise<void> {
  const ts = createTailscaleIntegration(ctx);
  ctx.services.provide('tailscale', { createAuthKey: (input) => ts.createAuthKey(input), discardAuthKey: (orgId, keyId) => ts.discardAuthKey(orgId, keyId) });
  registerTailscaleRoutes(ctx, ts);
  syncWithMarketplace(ctx, ts);
}
