import { roleAtLeast, type DeviceLoadResponse } from '@hive/contracts';
import type { RunnersRuntime } from '../runtime.ts';

export function registerDeviceLoadRoute(rt: RunnersRuntime): void {
  const { ctx, repo, hub, member, metrics } = rt;

  ctx.app.get('/devices/load', member, async (req): Promise<DeviceLoadResponse> => {
    const org = ctx.auth.org(req);
    const user = ctx.auth.user(req);
    const devices = await repo.listVisible(org.id, user.id, roleAtLeast(org.role, 'admin'));
    const machines = devices
      .filter((d) => hub.isOnline(d.id))
      .map((d) => {
        const sample = metrics.get(d.id);
        return { deviceId: d.id, name: d.name, os: d.os, reportsMetrics: hub.supportsFeature(d.id, 'host_metrics'), metrics: sample?.metrics ?? null, measuredAt: sample?.measuredAt ?? null };
      });
    return { machines };
  });
}
