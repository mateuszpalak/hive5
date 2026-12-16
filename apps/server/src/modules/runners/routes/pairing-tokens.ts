import {
  DEVICE_TOKEN_PREFIX,
  RUNNER_INSTALL_SCRIPT_URL,
  RUNNER_PAIRING_TOKEN_PREFIX,
  buildRunnerInstallCommand,
  createRunnerPairingTokenBodySchema,
  redeemRunnerPairingTokenBodySchema,
  roleAtLeast,
  runnerInstallArgsSchema,
  runnerInstallCommandBodySchema,
  type Id,
  type RegisterDeviceResponse,
  type RunnerInstallCommandResponse,
  type RunnerPairingTokenCreated,
  type RunnerPairingTokenInfo,
  type RunnerPairingTokensResponse,
} from '@hive/contracts';
import { badRequest, HttpError, hmac, notFound, randomToken, sm, unauthorized, parseRequest } from '../../../sdk.ts';
import { pairingTokenStatus, PairingTokensRepo, type PairingTokenRow } from '../pairing.ts';
import { DevicesRepo } from '../repo.ts';
import type { RunnersRuntime } from '../runtime.ts';
import { idParams } from './devices.ts';

export type MintPairingToken = (input: {
  orgId: Id;
  userId: Id;
  ip: string | null;
  name: string | null;
  ttlMinutes: number;
  useAsMyDevice: boolean;
  via?: 'install_command' | 'host_claim';
}) => Promise<RunnerPairingTokenCreated>;

const pairingTokenView = (r: PairingTokenRow): RunnerPairingTokenInfo => ({
  id: r.id,
  scope: 'runner',
  name: r.name,
  useAsMyDevice: r.myDevice,
  createdBy: r.createdBy,
  createdAt: r.createdAt,
  expiresAt: r.expiresAt,
  usedAt: r.usedAt,
  deviceId: r.deviceId,
  status: pairingTokenStatus(r),
});

export function registerPairingTokenRoutes(rt: RunnersRuntime): { pairingTokens: PairingTokensRepo; mintPairingToken: MintPairingToken } {
  const { ctx } = rt;
  const pairingTokens = new PairingTokensRepo(ctx.db);
  const admin = { preHandler: ctx.auth.requireOrgRole('admin') };
  const pairingTokenHash = (token: string) => hmac(ctx.config.sessionSecret, `runner-pairing-token:${token}`);

  const mintPairingToken: MintPairingToken = async (input) => {
    const token = randomToken(32, RUNNER_PAIRING_TOKEN_PREFIX);
    const row = await pairingTokens.create({
      orgId: input.orgId,
      createdBy: input.userId,
      tokenHash: pairingTokenHash(token),
      name: input.name,
      myDevice: input.useAsMyDevice,
      expiresAt: new Date(Date.now() + input.ttlMinutes * 60_000),
    });
    await ctx.audit({
      orgId: input.orgId,
      actor: { kind: 'user', id: input.userId },
      action: 'runner.pairing_token.created',
      target: row.id,
      data: { name: row.name, ttlMinutes: input.ttlMinutes, myDevice: row.myDevice, ...(input.via ? { via: input.via } : {}) },
      ip: input.ip,
    });
    void pairingTokens.cleanup().catch(() => {});
    return { ...pairingTokenView(row), token };
  };

  ctx.app.post('/pairing-tokens', { ...admin, config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (req, reply): Promise<RunnerPairingTokenCreated> => {
    const org = ctx.auth.org(req);
    const user = ctx.auth.user(req);
    const body = parseRequest(createRunnerPairingTokenBodySchema, req.body ?? {});
    const created = await mintPairingToken({ orgId: org.id, userId: user.id, ip: req.ip ?? null, name: body.name ?? null, ttlMinutes: body.ttlMinutes, useAsMyDevice: body.useAsMyDevice });
    reply.status(201);
    return created;
  });

  ctx.app.get('/pairing-tokens', admin, async (req): Promise<RunnerPairingTokensResponse> => {
    const org = ctx.auth.org(req);
    return { tokens: (await pairingTokens.recent(org.id)).map(pairingTokenView) };
  });

  ctx.app.delete('/pairing-tokens/:id', admin, async (req, reply) => {
    const org = ctx.auth.org(req);
    const user = ctx.auth.user(req);
    const { id } = parseRequest(idParams, req.params);
    if (!(await pairingTokens.revoke(id, org.id))) throw notFound(sm('runnerPairingTokenNotFound'));
    await ctx.audit({ orgId: org.id, actor: { kind: 'user', id: user.id }, action: 'runner.pairing_token.revoked', target: id, ip: req.ip ?? null });
    return reply.status(204).send();
  });

  registerRedeemRoute(rt, pairingTokenHash);
  return { pairingTokens, mintPairingToken };
}

function registerRedeemRoute(rt: RunnersRuntime, pairingTokenHash: (token: string) => string): void {
  const { ctx, repo } = rt;
  ctx.app.post('/pairing-tokens/redeem', { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req, reply): Promise<RegisterDeviceResponse> => {
    const header = req.headers.authorization ?? '';
    const presented = /^Bearer\s+/i.test(header) ? header.replace(/^Bearer\s+/i, '').trim() : '';
    const body = parseRequest(redeemRunnerPairingTokenBodySchema, req.body ?? {});
    if (!presented.startsWith(RUNNER_PAIRING_TOKEN_PREFIX) || presented.length > 200) throw unauthorized(sm('runnerPairingTokenInvalid'));
    const ip = req.ip ?? null;
    const deviceToken = randomToken(32, DEVICE_TOKEN_PREFIX);
    const created = await ctx.db.begin(async (tx) => {
      const used = await new PairingTokensRepo(tx).consume(pairingTokenHash(presented), ip);
      if (!used) return null;
      const role = await ctx.identity.getOrgRole(used.createdBy, used.orgId);
      if (!role || !roleAtLeast(role, 'admin')) return null;
      const txRepo = new DevicesRepo(tx);
      const d = await txRepo.insert({ orgId: used.orgId, ownerId: used.createdBy, name: used.name ?? body.name, os: body.os, tokenHash: rt.hashToken(deviceToken), myDevice: used.myDevice });
      if (body.runnerVersion) await txRepo.touchVersion(d.id, body.runnerVersion);
      await new PairingTokensRepo(tx).setDevice(used.id, d.id);
      return { device: d, token: used };
    });
    if (!created) {
      ctx.log.info({ ip }, 'runner pairing token refused');
      throw unauthorized(sm('runnerPairingTokenInvalid'));
    }
    const device = (await repo.get(created.device.id)) ?? created.device;
    await ctx.audit({
      orgId: device.orgId,
      actor: { kind: 'user', id: created.token.createdBy },
      action: 'runner.device.paired',
      target: device.id,
      data: { name: device.name, via: 'pairing_token', pairingTokenId: created.token.id, requesterIp: ip, myDevice: created.token.myDevice },
      ip,
    });
    await rt.announce(device.id);
    reply.status(201);
    return { device: rt.view(device), token: deviceToken };
  });
}

export function registerInstallCommandRoute(rt: RunnersRuntime, mintPairingToken: MintPairingToken): void {
  const { ctx } = rt;
  const admin = { preHandler: ctx.auth.requireOrgRole('admin') };
  ctx.app.post('/install-command', { ...admin, config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req, reply): Promise<RunnerInstallCommandResponse> => {
    const org = ctx.auth.org(req);
    const user = ctx.auth.user(req);
    const ip = req.ip ?? null;
    const body = parseRequest(runnerInstallCommandBodySchema, req.body ?? {});
    const serverUrl = runnerInstallArgsSchema.shape.serverUrl.safeParse(body.serverUrl ?? ctx.config.baseUrl);
    if (!serverUrl.success) throw badRequest(sm('runnerInstallServerUrlInvalid'));
    const tailscale = body.tailscale ? ctx.services.optional('tailscale') : null;
    if (body.tailscale && !tailscale) throw new HttpError(409, 'tailscale_not_installed', sm('tailscaleNotInstalled'));
    const authKey = body.tailscale && tailscale ? await tailscale.createAuthKey({ orgId: org.id, userId: user.id, ip, tags: body.tailscale.tags, expiryMinutes: body.tailscale.expiryMinutes }) : null;
    let pairing: RunnerPairingTokenCreated;
    try {
      pairing = await mintPairingToken({ orgId: org.id, userId: user.id, ip, name: body.name ?? null, ttlMinutes: body.ttlMinutes, useAsMyDevice: body.useAsMyDevice, via: 'install_command' });
    } catch (err) {
      if (authKey && tailscale) await tailscale.discardAuthKey(org.id, authKey.id);
      throw err;
    }
    const args = runnerInstallArgsSchema.parse({
      serverUrl: serverUrl.data,
      pairingToken: pairing.token,
      ...(authKey ? { tailscaleAuthKey: authKey.key } : {}),
      ...(body.name ? { name: body.name } : {}),
    });
    const { token: _token, ...pairingToken } = pairing;
    const tailscaleAuthKey = authKey ? (({ key: _key, ...info }) => info)(authKey) : null;
    reply.status(201).header('cache-control', 'no-store');
    return { command: buildRunnerInstallCommand(args), args, scriptUrl: RUNNER_INSTALL_SCRIPT_URL, pairingToken, tailscaleAuthKey };
  });
}
