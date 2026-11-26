import { z } from 'zod';
import {
  DEVICE_TOKEN_PREFIX,
  parseRunnerTarget,
  registerDeviceBodySchema,
  roleAtLeast,
  shareDeviceBodySchema,
  type Device,
  type Id,
  type RegisterDeviceResponse,
  type RunnersService,
} from '@hive/contracts';
import type { ModuleContext } from '../../sdk.ts';
import { badRequest, forbidden, hmac, notFound, randomToken } from '../../sdk.ts';
import { RUNNER_CLOSE, RunnerHub } from './hub.ts';
import { DevicesRepo, type DeviceRecord } from './repo.ts';

/**
 * Runners module (PLAN §4a): device registry (name, OS, owner, device token, online status,
 * sharing), the `/ws/runner` endpoint device runners connect to, and the `runners` service the
 * agents module uses to execute runs on `device:<id>` / `my-device`.
 *
 *   POST   /api/runners/devices                    register → { device, token } (token shown once)
 *   GET    /api/runners/devices                    own + shared (admins: all of the org)
 *   PATCH  /api/runners/devices/:id                rename (owner)
 *   POST   /api/runners/devices/:id/shares         share with a member (owner)
 *   DELETE /api/runners/devices/:id/shares/:userId stop sharing (owner)
 *   DELETE /api/runners/devices/:id                revoke (owner or admin) — closes the connection
 *   WS     /ws/runner                              Authorization: Bearer hive_dev_…
 */
export async function register(ctx: ModuleContext): Promise<void> {
  const repo = new DevicesRepo(ctx.db);
  const hashToken = (token: string) => hmac(ctx.config.sessionSecret, `device:${token}`);

  const view = (d: DeviceRecord): Device => ({ ...d, online: hub.isOnline(d.id) });

  async function audienceOf(d: DeviceRecord): Promise<Id[]> {
    const admins = (await ctx.identity.listMembers(d.orgId)).filter((m) => m.role !== 'member').map((m) => m.userId);
    return [...new Set([d.ownerId, ...d.sharedWith, ...admins])];
  }

  async function announce(deviceId: Id): Promise<void> {
    const d = await repo.get(deviceId);
    if (!d) return;
    await ctx.bus.emit('runner.device.changed', { device: view(d) }, { audience: { users: await audienceOf(d) } });
  }

  const hub = new RunnerHub({
    log: ctx.log,
    onStatus: (deviceId) => {
      void announce(deviceId).catch((err) => ctx.log.warn({ err, deviceId }, 'device status broadcast failed'));
    },
  });

  const service: RunnersService = {
    async resolveDevice(userId, orgId, target) {
      const parsed = parseRunnerTarget(target);
      if (!parsed || parsed.kind === 'server') return null;
      const usable = await repo.usableBy(orgId, userId);
      if (parsed.kind === 'device') {
        const d = usable.find((x) => x.id === parsed.deviceId);
        return d ? { deviceId: d.id, online: hub.isOnline(d.id) } : null;
      }
      // my-device: an online device of the user (own first), else their most recently seen one
      const own = usable.filter((d) => d.ownerId === userId);
      const online = own.find((d) => hub.isOnline(d.id));
      const pick = online ?? own[0];
      return pick ? { deviceId: pick.id, online: hub.isOnline(pick.id) } : null;
    },
    deviceRunner(deviceId) {
      return hub.runnerFor(deviceId);
    },
    async onlineDeviceOf(userId, orgId) {
      const own = (await repo.usableBy(orgId, userId)).filter((d) => d.ownerId === userId);
      return own.find((d) => hub.isOnline(d.id))?.id ?? null;
    },
  };
  ctx.services.provide('runners', service);

  // ---- REST --------------------------------------------------------------------------------------

  const member = { preHandler: ctx.auth.requireOrgRole('member') };
  const idParams = z.object({ id: z.string().uuid() });

  async function loadDevice(orgId: Id, id: Id): Promise<DeviceRecord> {
    const d = await repo.get(id);
    if (!d || d.orgId !== orgId || d.revokedAt) throw notFound('Nie znaleziono urządzenia');
    return d;
  }

  ctx.app.get('/devices', member, async (req) => {
    const org = ctx.auth.org(req);
    const user = ctx.auth.user(req);
    const devices = await repo.listVisible(org.id, user.id, roleAtLeast(org.role, 'admin'));
    return { devices: devices.map(view) };
  });

  ctx.app.post('/devices', { ...member, config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (req, reply): Promise<RegisterDeviceResponse> => {
    const org = ctx.auth.org(req);
    const user = ctx.auth.user(req);
    const body = registerDeviceBodySchema.parse(req.body);
    const token = randomToken(32, DEVICE_TOKEN_PREFIX);
    const device = await repo.insert({ orgId: org.id, ownerId: user.id, name: body.name, os: body.os, tokenHash: hashToken(token) });
    await ctx.audit({ orgId: org.id, actor: { kind: 'user', id: user.id }, action: 'runner.device.registered', target: device.id, data: { name: device.name } });
    await announce(device.id);
    reply.status(201);
    return { device: view(device), token };
  });

  ctx.app.patch('/devices/:id', member, async (req) => {
    const org = ctx.auth.org(req);
    const user = ctx.auth.user(req);
    const { id } = idParams.parse(req.params);
    const d = await loadDevice(org.id, id);
    if (d.ownerId !== user.id) throw forbidden('Nazwę zmienia właściciel urządzenia');
    const { name } = z.object({ name: z.string().trim().min(1).max(80) }).parse(req.body);
    await repo.rename(id, name);
    await announce(id);
    return { device: view((await repo.get(id))!) };
  });

  ctx.app.post('/devices/:id/shares', member, async (req) => {
    const org = ctx.auth.org(req);
    const user = ctx.auth.user(req);
    const { id } = idParams.parse(req.params);
    const d = await loadDevice(org.id, id);
    if (d.ownerId !== user.id) throw forbidden('Udostępniać może właściciel urządzenia');
    const { userId } = shareDeviceBodySchema.parse(req.body);
    if (userId === user.id) throw badRequest('To Twoje urządzenie');
    if (!(await ctx.identity.getOrgRole(userId, org.id))) throw badRequest('Ta osoba nie należy do organizacji');
    await repo.share(id, userId, user.id);
    await ctx.audit({ orgId: org.id, actor: { kind: 'user', id: user.id }, action: 'runner.device.shared', target: id, data: { userId } });
    await announce(id);
    return { device: view((await repo.get(id))!) };
  });

  ctx.app.delete('/devices/:id/shares/:userId', member, async (req) => {
    const org = ctx.auth.org(req);
    const user = ctx.auth.user(req);
    const { id, userId } = z.object({ id: z.string().uuid(), userId: z.string().uuid() }).parse(req.params);
    const d = await loadDevice(org.id, id);
    if (d.ownerId !== user.id && userId !== user.id) throw forbidden('Udostępnienie usuwa właściciel urządzenia');
    await repo.unshare(id, userId);
    await announce(id);
    return { device: view((await repo.get(id))!) };
  });

  ctx.app.delete('/devices/:id', member, async (req, reply) => {
    const org = ctx.auth.org(req);
    const user = ctx.auth.user(req);
    const { id } = idParams.parse(req.params);
    const d = await loadDevice(org.id, id);
    if (d.ownerId !== user.id && !roleAtLeast(org.role, 'admin')) throw forbidden('Urządzenie usuwa właściciel albo administrator');
    await repo.revoke(id);
    hub.disconnect(id);
    await ctx.audit({ orgId: org.id, actor: { kind: 'user', id: user.id }, action: 'runner.device.revoked', target: id, data: { name: d.name } });
    const revoked = await repo.get(id);
    if (revoked) await ctx.bus.emit('runner.device.changed', { device: { ...revoked, online: false } }, { audience: { users: await audienceOf(revoked) } });
    return reply.status(204).send();
  });

  // ---- /ws/runner ----------------------------------------------------------------------------------

  ctx.rootApp.get('/ws/runner', { websocket: true, config: { rateLimit: { max: 30, timeWindow: '1 minute' } } }, async (socket, req) => {
    const early: string[] = [];
    const buffer = (raw: Buffer) => early.push(raw.toString());
    socket.on('message', buffer);
    const header = req.headers.authorization ?? '';
    const token = header.startsWith('Bearer ') ? header.slice(7).trim() : '';
    const device = token.startsWith(DEVICE_TOKEN_PREFIX) && token.length < 200 ? await repo.byTokenHash(hashToken(token)) : null;
    if (!device) {
      socket.close(RUNNER_CLOSE.unauthorized, 'unauthorized');
      return;
    }
    // the owner must still belong to the org
    if (!(await ctx.identity.getOrgRole(device.ownerId, device.orgId))) {
      socket.close(RUNNER_CLOSE.revoked, 'owner left the organization');
      return;
    }
    socket.off('message', buffer);
    hub.attach(device.id, socket, (hello) => {
      void repo
        .touch(device.id, { runnerVersion: hello.runnerVersion, os: hello.os })
        .then(() => announce(device.id))
        .catch((err) => ctx.log.warn({ err }, 'device hello failed'));
    });
    await repo.touch(device.id, {});
    for (const raw of early) socket.emit('message', Buffer.from(raw));
  });

  ctx.onClose(async () => hub.close());
}
