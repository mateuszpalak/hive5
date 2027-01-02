import { requestDeviceUpdateBodySchema } from '@hive/contracts';
import { conflict, forbidden, parseRequest, sm } from '../../../sdk.ts';
import type { RunnersRuntime } from '../runtime.ts';
import { idParams } from './devices.ts';

export function registerDeviceUpdateRoutes(rt: RunnersRuntime): void {
  const { ctx, hub, member, view, loadDevice } = rt;

  ctx.app.post('/devices/:id/update', { ...member, config: { rateLimit: { max: 30, timeWindow: '1 minute' } } }, async (req, reply) => {
    const org = ctx.auth.org(req);
    const user = ctx.auth.user(req);
    const { id } = parseRequest(idParams, req.params);
    const { cancel } = parseRequest(requestDeviceUpdateBodySchema, req.body ?? {});
    const device = await loadDevice(org.id, id);
    if (device.ownerId !== user.id) throw forbidden(sm('deviceUpdateOwnerOnly'));
    if (!hub.isOnline(id)) throw conflict(sm('deviceOfflineStartHive5App'));
    if (!hub.requestUpdate(id, cancel)) throw conflict(sm('deviceUpdateNotSupported'));
    await ctx.audit({
      orgId: org.id,
      actor: { kind: 'user', id: user.id },
      action: cancel ? 'runner.device.update_cancelled' : 'runner.device.update_requested',
      target: id,
      data: { from: device.runnerVersion ?? null, to: rt.releases.newest() },
    });
    reply.status(202);
    return { device: view(device) };
  });
}

export function startAutomaticUpdates(rt: RunnersRuntime): void {
  void rt.updates.startAllAutomatic((ids) => rt.repo.withAutomaticUpdates(ids)).catch((err: unknown) => rt.ctx.log.warn({ err }, 'starting automatic runner updates failed'));
}
