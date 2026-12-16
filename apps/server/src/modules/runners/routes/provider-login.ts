import { z } from 'zod';
import {
  deviceProviderLoginCompleteBodySchema,
  deviceProviderLoginStartBodySchema,
  normalizeDeviceLoginCode,
  type DeviceProviderLoginCompleteResponse,
  type DeviceProviderLoginStartResponse,
  type Id,
} from '@hive/contracts';
import type { FastifyRequest } from 'fastify';
import { badRequest, forbidden, sm, parseRequest } from '../../../sdk.ts';
import type { DeviceRecord } from '../repo.ts';
import type { RunnersRuntime } from '../runtime.ts';
import { idParams } from './devices.ts';

const loginParams = z.object({ id: z.string().uuid(), loginId: z.string().uuid() });

export function registerProviderLoginRoutes(rt: RunnersRuntime): void {
  const { ctx, hub, member } = rt;

  async function ownLoginDevice(req: FastifyRequest, id: Id, online = true): Promise<{ device: DeviceRecord; userId: Id; orgId: Id }> {
    const org = ctx.auth.org(req);
    const user = ctx.auth.user(req);
    const device = await rt.loadDevice(org.id, id);
    if (device.ownerId !== user.id) throw forbidden(sm('onlyDeviceOwnerSignsIn'));
    if (online && !hub.isOnline(id)) throw badRequest(sm('deviceOfflineLogin'), { reason: 'offline' });
    if (online && !hub.supportsFeature(id, 'provider_login')) throw badRequest(sm('deviceCoreOutdatedLogin'), { reason: 'outdated' });
    return { device, userId: user.id, orgId: org.id };
  }

  ctx.app.post('/devices/:id/provider-login', { ...member, config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req): Promise<DeviceProviderLoginStartResponse> => {
    const { id } = parseRequest(idParams, req.params);
    const { provider } = parseRequest(deviceProviderLoginStartBodySchema, req.body ?? {});
    const { device, userId, orgId } = await ownLoginDevice(req, id);
    const step = await hub.loginStart(device.id, userId, provider);
    if (!step.ok) {
      if (step.code === 'offline') throw badRequest(sm('deviceOfflineLogin'), { reason: step.code });
      if (step.code === 'outdated') throw badRequest(sm('deviceCoreOutdatedLogin'), { reason: step.code });
      throw badRequest(step.error, { reason: step.code });
    }
    await ctx.audit({ orgId, actor: { kind: 'user', id: userId }, action: 'runner.device.provider_login.started', target: device.id, data: { provider } });
    return { loginId: step.loginId, provider, url: step.url, expiresAt: step.expiresAt };
  });

  ctx.app.post(
    '/devices/:id/provider-login/:loginId/complete',
    { ...member, config: { rateLimit: { max: 20, timeWindow: '1 minute' } } },
    async (req): Promise<DeviceProviderLoginCompleteResponse> => {
      const { id, loginId } = parseRequest(loginParams, req.params);
      const body = parseRequest(deviceProviderLoginCompleteBodySchema, req.body ?? {});
      const code = normalizeDeviceLoginCode(body.code);
      if (!code) throw badRequest(sm('deviceLoginBadCode'), { reason: 'invalid' });
      const { device, userId, orgId } = await ownLoginDevice(req, id);
      const step = await hub.loginComplete(device.id, userId, loginId, code);
      await ctx.audit({
        orgId,
        actor: { kind: 'user', id: userId },
        action: step.ok ? 'runner.device.provider_login.completed' : 'runner.device.provider_login.failed',
        target: device.id,
        data: step.ok ? {} : { reason: step.code },
      });
      if (!step.ok) throw badRequest(step.code === 'offline' ? sm('deviceOfflineLogin') : step.error, { reason: step.code });
      return { ok: true };
    },
  );

  ctx.app.delete('/devices/:id/provider-login/:loginId', member, async (req) => {
    const { id, loginId } = parseRequest(loginParams, req.params);
    const { device, userId } = await ownLoginDevice(req, id, false);
    return { cancelled: hub.loginCancel(device.id, userId, loginId) };
  });
}
