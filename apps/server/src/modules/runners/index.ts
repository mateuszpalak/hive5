import type { ModuleManifestInput } from '../../sdk.ts';
import { registerOrcaHandoffs } from './orca-handoff.ts';
import { tokenBox } from './pairing.ts';
import { registerClaudeSessionRoutes } from './routes/claude-sessions.ts';
import { registerDeviceRoutes } from './routes/devices.ts';
import { registerHostRunner } from './routes/host-runner.ts';
import { registerLocalSessionRoutes } from './routes/live.ts';
import { registerPairingRoutes } from './routes/pairing.ts';
import { registerInstallCommandRoute, registerPairingTokenRoutes } from './routes/pairing-tokens.ts';
import { registerProviderLoginRoutes } from './routes/provider-login.ts';
import { registerRunnerSocket } from './routes/socket.ts';
import { createRunnersRuntime } from './runtime.ts';
import { createRunnersService } from './service.ts';
import { registerTailscale } from './tailscale-routes.ts';
import { runnersSettings, type RunnersContext } from './settings.ts';

export type { RunnersServiceImpl } from './service.ts';

export const manifest = { id: 'runners', optional: false, requires: [], settings: runnersSettings } satisfies ModuleManifestInput;

export async function register(ctx: RunnersContext): Promise<void> {
  const rt = createRunnersRuntime(ctx);
  const service = createRunnersService(rt);
  ctx.services.provide('runners', service);
  ctx.onReady(async () => {
    ctx.services.optional('dashboard')?.register({
      id: 'runners',
      async collect(q) {
        const devices = await service.visibleDevices(q.userId, q.orgId);
        return { counters: { devices: { online: devices.filter((d) => d.online).length, total: devices.length } } };
      },
    });
  });

  registerOrcaHandoffs(ctx, { hub: rt.hub, devices: rt.repo, workspaceOn: rt.workspaceOn, loadDevice: rt.loadDevice });
  registerDeviceRoutes(rt);
  registerLocalSessionRoutes(rt);
  registerClaudeSessionRoutes(rt);
  registerProviderLoginRoutes(rt);

  const box = tokenBox(ctx.config.sessionSecret);
  registerPairingRoutes(rt, box);
  const { pairingTokens, mintPairingToken } = registerPairingTokenRoutes(rt);
  registerHostRunner(ctx, { box, pairingTokens, mintPairingToken });
  registerInstallCommandRoute(rt, registerTailscale(ctx), mintPairingToken);
  registerRunnerSocket(rt);

  ctx.onClose(async () => {
    rt.live.dispose();
    rt.hub.close();
  });
}
