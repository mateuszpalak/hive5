import type { ModuleManifestInput } from '../../sdk.ts';
import { tokenBox } from './pairing.ts';
import { watchDeviceOwners } from './owner-access.ts';
import { registerClaudeSessionRoutes } from './routes/claude-sessions.ts';
import { registerDeviceRoutes } from './routes/devices.ts';
import { registerDeviceLoadRoute } from './routes/load.ts';
import { registerDeviceUpdateRoutes, startAutomaticUpdates } from './routes/updates.ts';
import { registerEnvironmentRoutes } from './routes/environments.ts';
import { registerHostRunner } from './routes/host-runner.ts';
import { registerPairingRoutes } from './routes/pairing.ts';
import { registerInstallCommandRoute, registerPairingTokenRoutes } from './routes/pairing-tokens.ts';
import { startPreviews } from './preview/start.ts';
import { registerPreviewRoutes } from './routes/previews.ts';
import { registerProviderLoginRoutes } from './routes/provider-login.ts';
import { registerRunnerSocket } from './routes/socket.ts';
import { createRunnersRuntime } from './runtime.ts';
import { createRunnersService } from './service.ts';
import { runnersSettings, type RunnersContext } from './settings.ts';
import { createDeviceWorkspace } from './workspace-port.ts';

export const manifest = { id: 'runners', optional: false, requires: [], settings: runnersSettings } satisfies ModuleManifestInput;

export async function register(ctx: RunnersContext): Promise<void> {
  const rt = createRunnersRuntime(ctx);
  const service = createRunnersService(rt);
  ctx.services.provide('runners', service);
  ctx.services.provide('deviceWorkspace', createDeviceWorkspace(rt));
  ctx.onReady(async () => {
    ctx.services.optional('dashboard')?.register({
      id: 'runners',
      decisions: null,
      async overview(q) {
        const devices = await service.visibleDevices(q.userId, q.orgId);
        return { counters: { devices: { online: devices.filter((d) => d.online).length, total: devices.length } } };
      },
    });
  });

  registerDeviceRoutes(rt);
  registerDeviceLoadRoute(rt);
  registerDeviceUpdateRoutes(rt);
  registerClaudeSessionRoutes(rt);
  registerProviderLoginRoutes(rt);
  registerEnvironmentRoutes(rt);
  registerPreviewRoutes(rt, startPreviews(ctx, rt));

  const box = tokenBox(ctx.config.sessionSecret);
  registerPairingRoutes(rt, box);
  const { pairingTokens, mintPairingToken } = registerPairingTokenRoutes(rt);
  registerHostRunner(ctx, { box, pairingTokens, mintPairingToken });
  registerInstallCommandRoute(rt, mintPairingToken);
  registerRunnerSocket(rt);
  watchDeviceOwners(rt);

  ctx.onReady(async () => {
    rt.releases.watch(() => startAutomaticUpdates(rt));
  });

  ctx.onClose(async () => {
    rt.releases.close();
    rt.hub.close();
  });
}
