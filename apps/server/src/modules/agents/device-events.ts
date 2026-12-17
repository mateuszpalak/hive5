import type { ProvidersService } from '@hive/contracts';
import type { ModuleContext } from '../../sdk.ts';
import type { RunManager } from './runner.ts';

export function listenDevices(ctx: ModuleContext, providers: Pick<ProvidersService, 'recordLimits'>, runs: Pick<RunManager, 'onDeviceOnline'>): void {
  ctx.bus.on('runner.device.changed', async ({ device }) => {
    if (device.online && !device.revokedAt) await runs.onDeviceOnline(device);
  });
  ctx.bus.on('runner.device.limits', async ({ deviceId, ownerId, provider, limits }) => {
    await providers.recordLimits(ownerId, provider, limits, { deviceId });
  });
}
