import { z } from 'zod';
import {
  DEVICE_TOKEN_PREFIX,
  PAIRING_USER_CODE_RE,
  pairingApproveBodySchema,
  pairingPollBodySchema,
  pairingStartBodySchema,
  type PairingPollResponse,
  type PairingStartResponse,
} from '@hive/contracts';
import { badRequest, hmac, isUniqueViolation, notFound, randomToken, sm, type SecretBox, parseRequest } from '../../../sdk.ts';
import { generateUserCode, PAIRING_POLL_INTERVAL_S, PAIRING_TTL_MS, PairingsRepo, type PairingRow } from '../pairing.ts';
import { DevicesRepo } from '../repo.ts';
import type { RunnersRuntime } from '../runtime.ts';

const codeParams = z.object({ userCode: z.string().trim().toUpperCase().regex(PAIRING_USER_CODE_RE, 'Invalid pairing code') });

const pairingView = (p: PairingRow) => ({
  id: p.id,
  userCode: p.userCode,
  name: p.name,
  os: p.os,
  runnerVersion: p.runnerVersion,
  status: p.status,
  expiresAt: p.expiresAt,
  createdAt: p.createdAt,
  requesterIp: p.requesterIp,
  requesterAgent: p.requesterAgent,
  deviceId: p.deviceId,
});

export function registerPairingRoutes(rt: RunnersRuntime, box: SecretBox): void {
  const { ctx, repo, member, view } = rt;
  const pairings = new PairingsRepo(ctx.db);
  const pollHash = (token: string) => hmac(ctx.config.sessionSecret, `pairing:${token}`);

  ctx.app.post('/pairings', { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req, reply): Promise<PairingStartResponse> => {
    const body = parseRequest(pairingStartBodySchema, req.body);
    const pollToken = randomToken(32, 'hive_pair_');
    let row: PairingRow | null = null;
    for (let i = 0; i < 5 && !row; i++) {
      try {
        row = await pairings.create({
          userCode: generateUserCode(),
          pollTokenHash: pollHash(pollToken),
          name: body.name,
          os: body.os,
          runnerVersion: body.runnerVersion ?? null,
          expiresAt: new Date(Date.now() + PAIRING_TTL_MS),
          requesterIp: req.ip ?? null,
          requesterAgent: typeof req.headers['user-agent'] === 'string' ? req.headers['user-agent'] : null,
        });
      } catch (err) {
        if (!isUniqueViolation(err)) throw err;
      }
    }
    if (!row) throw new Error('could not allocate a pairing code');
    void pairings.cleanup().catch(() => {});
    reply.status(201);
    return {
      pairingId: row.id,
      userCode: row.userCode,
      verificationUrl: `${ctx.config.baseUrl.replace(/\/+$/, '')}/settings?tab=devices&pair=${encodeURIComponent(row.userCode)}`,
      pollToken,
      intervalSeconds: PAIRING_POLL_INTERVAL_S,
      expiresAt: row.expiresAt,
    };
  });

  ctx.app.get('/pairings/:userCode', { ...member, config: { rateLimit: { max: 30, timeWindow: '1 minute' } } }, async (req) => {
    const { userCode } = parseRequest(codeParams, req.params);
    const p = await pairings.byCode(userCode);
    if (!p) throw notFound(sm('pairingRequestNotFoundCheckCode'));
    return { pairing: pairingView(p) };
  });

  registerPairingDecisionRoutes(rt, box, pairings);

  ctx.app.post('/pairings/:pairingId/poll', { config: { rateLimit: { max: 60, timeWindow: '1 minute' } } }, async (req): Promise<PairingPollResponse> => {
    const { pairingId } = parseRequest(z.object({ pairingId: z.string().uuid() }), req.params);
    const { pollToken } = parseRequest(pairingPollBodySchema, req.body);
    const p = await pairings.get(pairingId);
    if (!p || p.pollTokenHash !== pollHash(pollToken)) throw notFound(sm('pairingNotFound'));
    switch (p.status) {
      case 'pending':
        return { status: 'pending', expiresAt: p.expiresAt };
      case 'denied':
        return { status: 'denied' };
      case 'approved': {
        const delivered = await pairings.deliver(p.id);
        const device = delivered?.deviceId ? await repo.get(delivered.deviceId) : null;
        if (!delivered?.tokenEnc || !device || device.revokedAt) return { status: 'expired' };
        return { status: 'approved', device: view(device), token: box.open(delivered.tokenEnc) };
      }
      default:
        return { status: 'expired' };
    }
  });
}

function registerPairingDecisionRoutes(rt: RunnersRuntime, box: SecretBox, pairings: PairingsRepo): void {
  const { ctx, repo, member, view } = rt;

  ctx.app.post('/pairings/approve', { ...member, config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (req) => {
    const org = ctx.auth.org(req);
    const user = ctx.auth.user(req);
    const body = parseRequest(pairingApproveBodySchema, req.body);
    const p = await pairings.byCode(body.userCode);
    if (!p) throw notFound(sm('pairingRequestNotFoundCheckCode'));
    if (p.status !== 'pending') throw badRequest(p.status === 'expired' ? sm('pairingCodeExpired') : sm('pairingRequestAlreadyDecided'));
    const token = randomToken(32, DEVICE_TOKEN_PREFIX);
    const created = await ctx.db.begin(async (tx) => {
      const txRepo = new DevicesRepo(tx);
      const d = await txRepo.insert({ orgId: org.id, ownerId: user.id, name: body.name ?? p.name, os: p.os, tokenHash: rt.hashToken(token), myDevice: body.useAsMyDevice === true });
      if (p.runnerVersion) await txRepo.touchVersion(d.id, p.runnerVersion);
      const ok = await new PairingsRepo(tx).approve(p.id, { userId: user.id, orgId: org.id, deviceId: d.id, tokenEnc: box.seal(token) });
      if (!ok) throw badRequest(sm('pairingRequestAlreadyDecided'));
      return d;
    });
    const device = (await repo.get(created.id)) ?? created;
    await ctx.audit({
      orgId: org.id,
      actor: { kind: 'user', id: user.id },
      action: 'runner.device.paired',
      target: device.id,
      data: { name: device.name, requesterIp: p.requesterIp, myDevice: body.useAsMyDevice === true },
    });
    await rt.announce(device.id);
    await ctx.bus.emit('runner.pairing.decided', { pairingId: p.id, status: 'approved', device: view(device) }, { audience: { users: [user.id] } });
    return { device: view(device) };
  });

  ctx.app.post('/pairings/deny', { ...member, config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req) => {
    const user = ctx.auth.user(req);
    const org = ctx.auth.org(req);
    const { userCode } = parseRequest(codeParams, req.body);
    const p = await pairings.byCode(userCode);
    if (!p) throw notFound(sm('pairingRequestNotFoundCheckCode'));
    if (!(await pairings.deny(p.id, user.id))) throw badRequest(sm('pairingRequestAlreadyDecided'));
    await ctx.audit({ orgId: org.id, actor: { kind: 'user', id: user.id }, action: 'runner.pairing.denied', target: p.id, data: { name: p.name, requesterIp: p.requesterIp } });
    await ctx.bus.emit('runner.pairing.decided', { pairingId: p.id, status: 'denied', device: null }, { audience: { users: [user.id] } });
    return { ok: true };
  });
}
