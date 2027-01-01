import { z } from 'zod';
import {
  DEVICE_TOKEN_PREFIX,
  EXTERNAL_WORKSPACE_SOURCES,
  preferredDeviceBodySchema,
  registerDeviceBodySchema,
  roleAtLeast,
  setDeviceMaxRunsBodySchema,
  shareDeviceBodySchema,
  updateDeviceBodySchema,
  type Device,
  type DeviceIntegrationSettings,
  type Id,
  type PreferredDeviceResponse,
  type RegisterDeviceResponse,
} from '@hive/contracts';
import { badRequest, conflict, forbidden, randomToken, sm, parseRequest } from '../../../sdk.ts';
import type { RunnersRuntime } from '../runtime.ts';

export const idParams = z.object({ id: z.string().uuid() });

export function registerDeviceRoutes(rt: RunnersRuntime): void {
  const { ctx, repo, hub, member, view, announce, loadDevice } = rt;

  ctx.app.get('/devices', member, async (req) => {
    const org = ctx.auth.org(req);
    const user = ctx.auth.user(req);
    const devices = await repo.listVisible(org.id, user.id, roleAtLeast(org.role, 'admin'));
    return { devices: devices.map(view) };
  });

  ctx.app.post('/devices', { ...member, config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (req, reply): Promise<RegisterDeviceResponse> => {
    const org = ctx.auth.org(req);
    const user = ctx.auth.user(req);
    const body = parseRequest(registerDeviceBodySchema, req.body);
    const token = randomToken(32, DEVICE_TOKEN_PREFIX);
    const device = await repo.insert({ orgId: org.id, ownerId: user.id, name: body.name, os: body.os, tokenHash: rt.hashToken(token) });
    await ctx.audit({ orgId: org.id, actor: { kind: 'user', id: user.id }, action: 'runner.device.registered', target: device.id, data: { name: device.name } });
    await announce(device.id);
    reply.status(201);
    return { device: view(device), token };
  });

  ctx.app.patch('/devices/:id', member, async (req) => {
    const org = ctx.auth.org(req);
    const user = ctx.auth.user(req);
    const { id } = parseRequest(idParams, req.params);
    const d = await loadDevice(org.id, id);
    if (d.ownerId !== user.id) throw forbidden(sm('deviceSettingsChangedOwner'));
    return { device: await updateDevice(rt, org.id, user.id, id, parseRequest(updateDeviceBodySchema, req.body)) };
  });

  ctx.app.put('/devices/:id/max-runs', member, async (req) => {
    const org = ctx.auth.org(req);
    const user = ctx.auth.user(req);
    const { id } = parseRequest(idParams, req.params);
    const d = await loadDevice(org.id, id);
    if (d.ownerId !== user.id) throw forbidden(sm('deviceSettingsChangedOwner'));
    const { maxConcurrentRuns } = parseRequest(setDeviceMaxRunsBodySchema, req.body);
    if (!hub.isOnline(id)) throw conflict(sm('deviceOfflineStartHive5App'));
    if (!hub.supportsFeature(id, 'max_runs_config')) throw conflict(sm('deviceCoreOutdatedMaxRuns'));
    const applied = await hub.setMaxRuns(id, maxConcurrentRuns).catch((err: unknown) => {
      ctx.log.warn({ err, deviceId: id }, 'the device did not apply the runs at once limit');
      throw conflict(sm('deviceMaxRunsNotConfirmed'));
    });
    await ctx.audit({ orgId: org.id, actor: { kind: 'user', id: user.id }, action: 'runner.device.max_runs', target: id, data: { maxConcurrentRuns: applied } });
    await announce(id);
    return { device: view((await repo.get(id))!) };
  });

  ctx.app.post('/devices/:id/shares', member, async (req) => {
    const org = ctx.auth.org(req);
    const user = ctx.auth.user(req);
    const { id } = parseRequest(idParams, req.params);
    const d = await loadDevice(org.id, id);
    if (d.ownerId !== user.id) throw forbidden(sm('onlyDeviceOwnerShare'));
    parseRequest(shareDeviceBodySchema, req.body);
    throw badRequest(sm('deviceSharingEnded'));
  });

  ctx.app.get('/preferred-device', member, async (req): Promise<PreferredDeviceResponse> => {
    const org = ctx.auth.org(req);
    const user = ctx.auth.user(req);
    return { deviceId: await repo.preferred(org.id, user.id) };
  });

  ctx.app.put('/preferred-device', member, async (req): Promise<PreferredDeviceResponse> => {
    const org = ctx.auth.org(req);
    const user = ctx.auth.user(req);
    const { deviceId } = parseRequest(preferredDeviceBodySchema, req.body);
    if (deviceId) {
      const d = await repo.get(deviceId);
      if (!d || d.orgId !== org.id || d.revokedAt || d.ownerId !== user.id) throw badRequest(sm('preferredDeviceNotYours'));
    }
    await repo.setPreferred(org.id, user.id, deviceId);
    await ctx.audit({ orgId: org.id, actor: { kind: 'user', id: user.id }, action: 'runner.device.preferred', target: deviceId ?? user.id, data: { deviceId } });
    return { deviceId };
  });

  ctx.app.delete('/devices/:id/shares/:userId', member, async (req) => {
    const org = ctx.auth.org(req);
    const user = ctx.auth.user(req);
    const { id, userId } = parseRequest(z.object({ id: z.string().uuid(), userId: z.string().uuid() }), req.params);
    const d = await loadDevice(org.id, id);
    if (d.ownerId !== user.id && userId !== user.id) throw forbidden(sm('shareRemovedDeviceOwner'));
    await repo.unshare(id, userId);
    await announce(id);
    return { device: view((await repo.get(id))!) };
  });

  ctx.app.delete('/devices/:id', member, async (req, reply) => {
    const org = ctx.auth.org(req);
    const user = ctx.auth.user(req);
    const { id } = parseRequest(idParams, req.params);
    const d = await loadDevice(org.id, id);
    if (d.ownerId !== user.id && !roleAtLeast(org.role, 'admin')) throw forbidden(sm('deviceRemovedOwnerAdmin'));
    await repo.revoke(id);
    hub.disconnect(id);
    await ctx.audit({ orgId: org.id, actor: { kind: 'user', id: user.id }, action: 'runner.device.revoked', target: id, data: { name: d.name } });
    const revoked = await repo.get(id);
    if (revoked) await ctx.bus.emit('runner.device.changed', { device: { ...revoked, online: false } }, { audience: { users: await rt.audienceOf(revoked) } });
    return reply.status(204).send();
  });
}

async function updateDevice(rt: RunnersRuntime, orgId: Id, userId: Id, id: Id, body: z.infer<typeof updateDeviceBodySchema>): Promise<Device> {
  const { ctx, repo } = rt;
  if (body.name) await repo.rename(id, body.name);
  const integrations: DeviceIntegrationSettings = { ...(body.herdr ? { herdr: body.herdr } : {}), ...body.integrations };
  const changed = EXTERNAL_WORKSPACE_SOURCES.filter((source) => integrations[source] !== undefined);
  for (const source of changed) await rt.assertWorkspaceOn(source, orgId, userId);
  for (const source of changed) {
    const settings = integrations[source]!;
    await repo.setIntegration(id, source, settings);
    await ctx.audit({ orgId, actor: { kind: 'user', id: userId }, action: `runner.device.${source}`, target: id, data: { export: settings.export, import: settings.import } });
  }
  if (changed.length > 0) await rt.signalWorkspace(id, 'changed');
  if (body.sandbox) {
    await repo.setSandbox(id, body.sandbox);
    await ctx.audit({
      orgId,
      actor: { kind: 'user', id: userId },
      action: 'runner.device.sandbox',
      target: id,
      data: { enabled: body.sandbox.enabled, paths: body.sandbox.paths.map((p) => `${p.access}:${p.path}`) },
    });
  }
  if (body.automaticUpdates !== undefined) {
    await repo.setAutomaticUpdates(id, body.automaticUpdates);
    await ctx.audit({ orgId, actor: { kind: 'user', id: userId }, action: 'runner.device.automatic_updates', target: id, data: { automaticUpdates: body.automaticUpdates } });
    rt.updates.startAutomatic((await repo.get(id))!);
  }
  if (body.myDevice !== undefined) {
    await repo.setMyDevice(id, body.myDevice);
    await ctx.audit({ orgId, actor: { kind: 'user', id: userId }, action: 'runner.device.my_device', target: id, data: { myDevice: body.myDevice } });
  }
  await rt.announce(id);
  return rt.view((await repo.get(id))!);
}
