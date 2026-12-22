import { randomUUID } from 'node:crypto';
import { tailscaleAuthKeyBodySchema, tailscaleConnectBodySchema, type TailscaleAuthKeyCreated, type TailscaleDevicesResponse, type TailscaleStatus } from '@hive/contracts';
import type { FastifyRequest } from 'fastify';
import { HttpError, sm, type ModuleContext, parseRequest, moduleOff } from '../../sdk.ts';
import { scopesAllowAuthKeys, type TailscaleCredential } from './client.ts';
import { MODULE_ID, type TailscaleIntegration } from './integration.ts';

const BASE = '/api/runners/tailscale';
const limit = (max: number) => ({ config: { rateLimit: { max, timeWindow: '1 minute' } } });

export function registerTailscaleRoutes(ctx: ModuleContext, ts: TailscaleIntegration): void {
  const { auth, rootApp } = ctx;
  const onFor = async (req: FastifyRequest): Promise<void> => {
    if (!(await ts.isOn(auth.org(req).id))) throw moduleOff(MODULE_ID);
  };
  const admin = { preHandler: [auth.requireOrgRole('admin'), onFor] };

  rootApp.get(BASE, admin, async (req): Promise<TailscaleStatus> => {
    const orgId = auth.org(req).id;
    if (!(await ts.installed(orgId))) return { connected: false, installed: false };
    return ts.statusOf(await ts.repo.get(orgId));
  });

  rootApp.put(BASE, { ...admin, ...limit(10) }, async (req): Promise<TailscaleStatus> => {
    const org = auth.org(req);
    const user = auth.user(req);
    const body = parseRequest(tailscaleConnectBodySchema, req.body ?? {});
    await ts.assertInstalled(org.id);
    const cred: TailscaleCredential = body.kind === 'oauth' ? { kind: 'oauth', clientId: body.clientId, clientSecret: body.clientSecret } : { kind: 'api_key', apiKey: body.apiKey };
    const probeKey = `${org.id}:probe-${randomUUID()}`;
    const verified = await ts.upstream(org.id, 'connect', () => ts.client.verify(probeKey, cred, body.tailnet));
    ts.client.forget(org.id);
    const scopes = verified.scopes ?? [];
    if (body.authKeys && verified.scopes !== null && !scopesAllowAuthKeys(verified.scopes)) {
      throw new HttpError(422, 'tailscale_scope_missing', sm('tailscaleAuthKeysScopeMissing'));
    }
    const row = await ts.repo.upsert({ orgId: org.id, authKind: body.kind, tailnet: body.tailnet, secretEnc: ts.seal(cred), scopes, authKeys: body.authKeys, userId: user.id });
    await ctx.audit({
      orgId: org.id,
      actor: { kind: 'user', id: user.id },
      action: 'runner.tailscale.connected',
      data: { authKind: body.kind, tailnet: body.tailnet, authKeys: body.authKeys, scopes, devices: verified.devices.devices.length },
      ip: req.ip ?? null,
    });
    return ts.statusOf(row);
  });

  rootApp.delete(BASE, admin, async (req, reply) => {
    const org = auth.org(req);
    const user = auth.user(req);
    const removed = await ts.repo.remove(org.id);
    ts.client.forget(org.id);
    if (removed) await ctx.audit({ orgId: org.id, actor: { kind: 'user', id: user.id }, action: 'runner.tailscale.disconnected', ip: req.ip ?? null });
    return reply.status(204).send();
  });

  rootApp.get(`${BASE}/devices`, { ...admin, ...limit(30) }, async (req): Promise<TailscaleDevicesResponse> => {
    const org = auth.org(req);
    const { row, cred } = await ts.connection(org.id);
    return ts.upstream(org.id, 'devices', () => ts.client.listDevices(ts.cacheKey(row), cred, row.tailnet));
  });

  rootApp.post(`${BASE}/auth-keys`, { ...admin, ...limit(10) }, async (req, reply): Promise<TailscaleAuthKeyCreated> => {
    const org = auth.org(req);
    const user = auth.user(req);
    const body = parseRequest(tailscaleAuthKeyBodySchema, req.body ?? {});
    const created = await ts.createAuthKey({ orgId: org.id, userId: user.id, ip: req.ip ?? null, tags: body.tags, expiryMinutes: body.expiryMinutes });
    reply.status(201).header('cache-control', 'no-store');
    return created;
  });
}
