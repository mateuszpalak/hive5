import { z } from 'zod';
import {
  DEFAULT_DEVICE_SANDBOX,
  contractIssues,
  deviceReviewResultSchemas,
  runnerJobSandbox,
  CLAUDE_SESSION_ID_RE,
  DEVICE_TOKEN_PREFIX,
  importClaudeSessionBodySchema,
  deviceProviderLoginCompleteBodySchema,
  deviceProviderLoginStartBodySchema,
  normalizeDeviceLoginCode,
  type DeviceProviderLoginCompleteResponse,
  type DeviceProviderLoginStartResponse,
  localLiveAttachRequestSchema,
  localSessionScreenQuerySchema,
  localSessionsQuerySchema,
  localLiveInputRequestSchema,
  localLiveResizeRequestSchema,
  pairingApproveBodySchema,
  pairingPollBodySchema,
  pairingStartBodySchema,
  PAIRING_USER_CODE_RE,
  createRunnerPairingTokenBodySchema,
  redeemRunnerPairingTokenBodySchema,
  RUNNER_PAIRING_TOKEN_PREFIX,
  parseRunnerTarget,
  EXTERNAL_WORKSPACE_FEATURES,
  EXTERNAL_WORKSPACE_SOURCES,
  registerDeviceBodySchema,
  roleAtLeast,
  shareDeviceBodySchema,
  preferredDeviceBodySchema,
  type PreferredDeviceResponse,
  updateDeviceBodySchema,
  type ClaudeCliSessionsResponse,
  type ClaudeCliTranscript,
  type Device,
  type DeviceIntegrationSettings,
  type DeviceWorkspaceSettings,
  type ExternalWorkspaceSource,
  type DeviceLocalSessions,
  type Id,
  type ImportClaudeSessionResponse,
  type LocalLiveAttachResponse,
  type LocalSessionScreenResponse,
  type LocalSessionsResponse,
  type PairingPollResponse,
  type PairingStartResponse,
  type RegisterDeviceResponse,
  type RunnerPairingTokenCreated,
  type RunnerPairingTokenInfo,
  type RunnerPairingTokensResponse,
  type RunnerJudgeOutcome,
  type RunnersService,
  buildRunnerInstallCommand,
  runnerInstallArgsSchema,
  runnerInstallCommandBodySchema,
  RUNNER_INSTALL_SCRIPT_URL,
  type RunnerInstallCommandResponse,
} from '@hive/contracts';
import type { FastifyRequest } from 'fastify';
import type { ModuleContext, ModuleManifestInput } from '../../sdk.ts';
import { badRequest, forbidden, hmac, notFound, randomToken, sm, unauthorized } from '../../sdk.ts';
import { RUNNER_CLOSE, RunnerHub } from './hub.ts';
import { LIVE_SOURCES, LiveViews, type LiveSource } from './live.ts';
import { generateUserCode, PAIRING_POLL_INTERVAL_S, PAIRING_TTL_MS, pairingTokenStatus, PairingsRepo, PairingTokensRepo, TokenBox, type PairingRow, type PairingTokenRow } from './pairing.ts';
import { DevicesRepo, type DeviceRecord } from './repo.ts';
import { registerOrcaHandoffs } from './orca-handoff.ts';
import { registerTailscale } from './tailscale-routes.ts';
import { registerHostRunner } from './host-runner.ts';

export const manifest = { id: 'runners', optional: false, requires: [] } satisfies ModuleManifestInput;

const REVIEW_GIT_TIMEOUT_MS = 120_000;

export type RunnersServiceImpl = RunnersService & Required<Pick<RunnersService, 'devicesOf' | 'visibleDevices' | 'runRunnerDevices' | 'preferredDeviceOf' | 'providerLogins'>>;

export async function register(ctx: ModuleContext): Promise<void> {
  const repo = new DevicesRepo(ctx.db);
  const hashToken = (token: string) => hmac(ctx.config.sessionSecret, `device:${token}`);

  const view = (d: DeviceRecord): Device => {
    const online = hub.isOnline(d.id);
    return { ...d, online, sandboxStatus: hub.sandboxStatusOf(d.id), providerLogin: online ? hub.supportsFeature(d.id, 'provider_login') : null };
  };

  async function audienceOf(d: DeviceRecord): Promise<Id[]> {
    const admins = (await ctx.identity.listMembers(d.orgId)).filter((m) => m.role !== 'member').map((m) => m.userId);
    return [...new Set([d.ownerId, ...admins])];
  }

  async function announce(deviceId: Id): Promise<void> {
    const d = await repo.get(deviceId);
    if (!d) return;
    await ctx.bus.emit('runner.device.changed', { device: view(d) }, { audience: { users: await audienceOf(d) } });
  }

  const graceOverride = ctx.config.modules.runnerResumeGraceMs;
  const hub = new RunnerHub({
    log: ctx.log,
    ...(graceOverride !== null ? { graceMs: graceOverride } : {}),
    onStatus: (deviceId) => {
      void announce(deviceId).catch((err) => ctx.log.warn({ err, deviceId }, 'device status broadcast failed'));
    },
    onLocalSessions: (deviceId, source) => {
      void repo
        .get(deviceId)
        .then((d) => (d ? ctx.bus.emit('runner.local_sessions.changed', { deviceId, source }, { audience: { users: [d.ownerId] } }) : undefined))
        .catch((err) => ctx.log.warn({ err, deviceId }, 'local sessions broadcast failed'));
    },
    onProviders: (deviceId, reports) => {
      void repo.setProviderLogins(deviceId, reports).catch((err) => ctx.log.warn({ err, deviceId }, 'storing the device provider logins failed'));
    },
  });

  const leaseOverride = ctx.config.modules.runnerLiveLeaseMs;
  const live = new LiveViews({
    hub,
    ...(leaseOverride !== null ? { leaseMs: leaseOverride } : {}),
    emit: (type, payload, userId) => ctx.bus.emit(type, payload, { audience: { users: [userId] } }),
    audit: ({ orgId, userId, action, target, data }) => ctx.audit({ orgId, actor: { kind: 'user', id: userId }, action, target, data }),
  });

  const WORKSPACE_OFF: DeviceWorkspaceSettings = { export: false, import: false };
  const WORKSPACE_OFF_MESSAGE: Record<ExternalWorkspaceSource, ReturnType<typeof sm>> = {
    herdr: sm('herdrIntegrationOff'),
    orca: sm('orcaIntegrationOff'),
    rex: sm('rexIntegrationOff'),
  };
  const IMPORT_OFF_MESSAGE: Record<ExternalWorkspaceSource, ReturnType<typeof sm>> = {
    herdr: sm('showingHerdrSessionsTurnedOffDevice'),
    orca: sm('showingOrcaSessionsTurnedOffDevice'),
    rex: sm('showingRexSessionsTurnedOffDevice'),
  };
  const WORKSPACE_FEATURE_IDS: readonly string[] = Object.values(EXTERNAL_WORKSPACE_FEATURES);
  const settingsSent = new Map<Id, string>();

  async function workspaceOn(source: ExternalWorkspaceSource, orgId: Id, userId: Id): Promise<boolean> {
    return (await ctx.services.optional('features')?.isEnabled(EXTERNAL_WORKSPACE_FEATURES[source], { orgId, userId })) ?? false;
  }

  async function effectiveIntegrations(d: DeviceRecord): Promise<Required<DeviceIntegrationSettings>> {
    const out = {} as Required<DeviceIntegrationSettings>;
    for (const source of EXTERNAL_WORKSPACE_SOURCES) {
      out[source] = (await workspaceOn(source, d.orgId, d.ownerId)) ? (d.integrations?.[source] ?? WORKSPACE_OFF) : WORKSPACE_OFF;
    }
    return out;
  }

  async function pushSettings(d: DeviceRecord, force = false): Promise<void> {
    const integrations = await effectiveIntegrations(d);
    const key = JSON.stringify(integrations);
    if (!force && settingsSent.get(d.id) === key) return;
    if (hub.sendSettings(d.id, integrations)) settingsSent.set(d.id, key);
    for (const source of LIVE_SOURCES) if (!integrations[source].import) await live.closeDevice(d.id, 'removed', source);
  }

  async function assertWorkspaceOn(source: ExternalWorkspaceSource, orgId: Id, userId: Id): Promise<void> {
    if (!(await workspaceOn(source, orgId, userId))) throw badRequest(WORKSPACE_OFF_MESSAGE[source]);
  }

  ctx.bus.on('user.settings.changed', async ({ userId }) => {
    for (const d of await repo.ownedBy(userId)) await pushSettings(d);
  });
  ctx.bus.on('features.changed', async ({ orgId, featureId }) => {
    if (!WORKSPACE_FEATURE_IDS.includes(featureId)) return;
    for (const d of await repo.ofOrg(orgId)) await pushSettings(d);
  });

  function localView(d: DeviceRecord, source: ExternalWorkspaceSource): DeviceLocalSessions {
    const state = hub.localSessions(d.id, source);
    const online = hub.isOnline(d.id);
    return {
      source,
      deviceId: d.id,
      deviceName: d.name,
      online: hub.isOnline(d.id),
      available: state?.available ?? false,
      error: state?.error ?? null,
      sessions: state?.sessions ?? [],
      updatedAt: state?.updatedAt ?? null,
      live: source === 'orca' ? hub.supportsOrcaLive(d.id) : (source === 'herdr' || (source === 'rex' && hub.supportsRex(d.id))) && hub.supportsLiveSessions(d.id),
      version: state?.version ?? null,
      outdated: online && ((source === 'orca' && !hub.supportsOrca(d.id)) || (source === 'rex' && !hub.supportsRex(d.id))),
    };
  }

  const service: RunnersServiceImpl = {
    setOrphanHandler: (handler) => hub.setOrphanHandler(handler),
    protocolOf: (deviceId) => hub.protocolOf(deviceId),
    supportsFeature: (deviceId, feature) => hub.supportsFeature(deviceId, feature),
    releaseRun: (deviceId, runId) => hub.releaseRun(deviceId, runId),
    async resolveDevice(userId, orgId, target) {
      const parsed = parseRunnerTarget(target);
      if (!parsed || parsed.kind === 'server') return null;
      const own = await repo.ownIn(orgId, userId);
      if (parsed.kind === 'device') {
        const d = own.find((x) => x.id === parsed.deviceId);
        return d ? { deviceId: d.id, online: hub.isOnline(d.id) } : null;
      }
      const mine = own.filter((d) => d.myDevice !== false);
      const pick = mine.find((d) => hub.isOnline(d.id)) ?? mine[0];
      return pick ? { deviceId: pick.id, online: hub.isOnline(pick.id) } : null;
    },
    preferredDeviceOf: (userId, orgId) => repo.preferred(orgId, userId),
    deviceRunner(deviceId) {
      const runner = hub.runnerFor(deviceId);
      return {
        ...runner,
        start: async (job, sink) => {
          const d = await repo.get(deviceId);
          return runner.start({ ...job, sandbox: runnerJobSandbox(d?.sandbox ?? DEFAULT_DEVICE_SANDBOX) }, sink);
        },
      };
    },
    async onlineDeviceOf(userId, orgId) {
      const own = (await repo.ownIn(orgId, userId)).filter((d) => d.myDevice !== false);
      return own.find((d) => hub.isOnline(d.id))?.id ?? null;
    },
    async judge(input) {
      const own = (await repo.ownIn(input.orgId, input.userId)).filter((d) => hub.isOnline(d.id));
      if (!own.length) return { ok: false, reason: 'no_device' };
      const able = own.filter((d) => hub.supportsFeature(d.id, 'judge')).sort((a, b) => Number(b.myDevice !== false) - Number(a.myDevice !== false));
      if (!able.length) return { ok: false, reason: 'outdated', code: 'outdated', error: 'Your device runs an older Hive5 app; update it' };
      let last: RunnerJudgeOutcome = { ok: false, reason: 'no_device' };
      for (const d of able) {
        const answer = await hub.judge(
          d.id,
          { provider: 'claude', ...(input.model ? { model: input.model } : {}), system: input.system, prompt: input.prompt, timeoutMs: input.timeoutMs },
          input.signal,
        );
        if (answer.ok) return { ok: true, text: answer.text, model: answer.model, deviceId: d.id };
        last = { ok: false, reason: answer.code === 'offline' ? 'no_device' : 'error', code: answer.code, error: answer.error };
        if (answer.code !== 'busy' && answer.code !== 'offline') break;
      }
      return last;
    },
    async providerLogins(userId, provider) {
      const rows = await repo.providerLoginsOf(userId);
      return rows.map((d) => {
        const r = d.providerLogins?.[provider];
        const account = r && (r.email || r.plan) ? { ...(r.email ? { email: r.email } : {}), ...(r.plan ? { plan: r.plan } : {}) } : undefined;
        return {
          deviceId: d.id,
          name: d.name,
          online: hub.isOnline(d.id),
          loggedIn: typeof r?.loggedIn === 'boolean' ? r.loggedIn : null,
          ...(account ? { account } : {}),
          ...(r?.error ? { error: r.error } : {}),
          checkedAt: r?.checkedAt ?? null,
        };
      });
    },
    async devicesOf(userId, orgId) {
      const own = await repo.ownIn(orgId, userId);
      return own.map((d) => ({ id: d.id, name: d.name, online: hub.isOnline(d.id), myDevice: d.myDevice !== false }));
    },
    async runRunnerDevices(userId, orgId) {
      const own = await repo.ownIn(orgId, userId);
      return own.map((d) => {
        const online = hub.isOnline(d.id);
        return {
          id: d.id,
          ownerId: d.ownerId,
          online,
          myDevice: d.myDevice !== false,
          sandboxEnabled: (d.sandbox ?? DEFAULT_DEVICE_SANDBOX).enabled,
          sandboxKind: online ? (hub.sandboxStatusOf(d.id)?.kind ?? null) : null,
          networkRestriction: online ? hub.supportsFeature(d.id, 'egress_proxy') : null,
        };
      });
    },
    async visibleDevices(userId, orgId) {
      const role = await ctx.auth.getOrgRole(userId, orgId);
      if (!role) return [];
      const list = await repo.listVisible(orgId, userId, roleAtLeast(role, 'admin'));
      return list.map((d) => ({ id: d.id, name: d.name, online: hub.isOnline(d.id), ownerId: d.ownerId }));
    },
    async reviewGit(deviceId, request, timeoutMs = REVIEW_GIT_TIMEOUT_MS) {
      const raw = await hub.reviewGit(deviceId, request, timeoutMs);
      const parsed = deviceReviewResultSchemas[request.op].safeParse(raw);
      if (!parsed.success) {
        ctx.log.warn({ deviceId, op: request.op, issues: contractIssues(parsed.error) }, 'dropped an invalid review.git answer from a runner');
        throw new Error('The device sent an invalid answer');
      }
      return parsed.data as never;
    },
  };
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

  const member = { preHandler: ctx.auth.requireOrgRole('member') };
  const idParams = z.object({ id: z.string().uuid() });

  async function loadDevice(orgId: Id, id: Id): Promise<DeviceRecord> {
    const d = await repo.get(id);
    if (!d || d.orgId !== orgId || d.revokedAt) throw notFound(sm('deviceNotFound'));
    return d;
  }

  registerOrcaHandoffs(ctx, { hub, devices: repo, workspaceOn, loadDevice });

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
    if (d.ownerId !== user.id) throw forbidden(sm('deviceSettingsChangedOwner'));
    const body = updateDeviceBodySchema.parse(req.body);
    if (body.name) await repo.rename(id, body.name);
    const integrations: DeviceIntegrationSettings = { ...(body.herdr ? { herdr: body.herdr } : {}), ...body.integrations };
    const changed = EXTERNAL_WORKSPACE_SOURCES.filter((source) => integrations[source] !== undefined);
    for (const source of changed) await assertWorkspaceOn(source, org.id, user.id);
    for (const source of changed) {
      const settings = integrations[source]!;
      await repo.setIntegration(id, source, settings);
      await ctx.audit({ orgId: org.id, actor: { kind: 'user', id: user.id }, action: `runner.device.${source}`, target: id, data: { export: settings.export, import: settings.import } });
    }
    if (changed.length > 0) await pushSettings((await repo.get(id))!);
    if (body.sandbox) {
      await repo.setSandbox(id, body.sandbox);
      await ctx.audit({
        orgId: org.id,
        actor: { kind: 'user', id: user.id },
        action: 'runner.device.sandbox',
        target: id,
        data: { enabled: body.sandbox.enabled, paths: body.sandbox.paths.map((p) => `${p.access}:${p.path}`) },
      });
    }
    if (body.myDevice !== undefined) {
      await repo.setMyDevice(id, body.myDevice);
      await ctx.audit({ orgId: org.id, actor: { kind: 'user', id: user.id }, action: 'runner.device.my_device', target: id, data: { myDevice: body.myDevice } });
    }
    await announce(id);
    return { device: view((await repo.get(id))!) };
  });

  ctx.app.get('/local-sessions', member, async (req): Promise<LocalSessionsResponse> => {
    const org = ctx.auth.org(req);
    const user = ctx.auth.user(req);
    const { source } = localSessionsQuerySchema.parse(req.query);
    if (!(await workspaceOn(source, org.id, user.id))) return { devices: [] };
    const own = (await repo.ownIn(org.id, user.id)).filter((d) => d.ownerId === user.id && d.integrations?.[source]?.import);
    return { devices: own.map((d) => localView(d, source)) };
  });

  ctx.app.get('/local-sessions/:id/screen', member, async (req): Promise<LocalSessionScreenResponse> => {
    const org = ctx.auth.org(req);
    const user = ctx.auth.user(req);
    const { id } = idParams.parse(req.params);
    const { sessionId, lines, source } = localSessionScreenQuerySchema.parse(req.query);
    const d = await loadDevice(org.id, id);
    if (d.ownerId !== user.id) throw forbidden(sm('onlyDeviceOwnerSeesLocalSessions'));
    await assertWorkspaceOn(source, org.id, user.id);
    if (!d.integrations?.[source]?.import) throw badRequest(IMPORT_OFF_MESSAGE[source]);
    if (!hub.localSessions(id, source)?.sessions.some((s) => s.id === sessionId)) throw notFound(sm('noSuchSessionMayEnded'));
    try {
      return { text: await hub.readLocal(id, sessionId, lines) };
    } catch (err) {
      throw badRequest((err as Error).message);
    }
  });

  const liveParams = z.object({ id: z.string().uuid(), attachId: z.string().min(1).max(100) });

  const liveSource = (sessionId: string): LiveSource => (sessionId.startsWith('rex:') ? 'rex' : sessionId.startsWith('orca:') ? 'orca' : 'herdr');

  async function ownLiveDevice(req: FastifyRequest, id: Id, source: LiveSource): Promise<{ device: DeviceRecord; userId: Id; orgId: Id }> {
    const org = ctx.auth.org(req);
    const user = ctx.auth.user(req);
    const device = await loadDevice(org.id, id);
    if (device.ownerId !== user.id) throw forbidden(sm('onlyDeviceOwnerSeesLocalSessions'));
    await assertWorkspaceOn(source, org.id, user.id);
    if (!device.integrations?.[source]?.import) throw badRequest(IMPORT_OFF_MESSAGE[source]);
    return { device, userId: user.id, orgId: org.id };
  }

  const viewSource = (attachId: string): LiveSource => live.sourceOf(attachId) ?? 'herdr';

  ctx.app.post('/local-sessions/:id/live', { ...member, config: { rateLimit: { max: 30, timeWindow: '1 minute' } } }, async (req): Promise<LocalLiveAttachResponse> => {
    const { id } = idParams.parse(req.params);
    const body = localLiveAttachRequestSchema.parse(req.body ?? {});
    const source = liveSource(body.sessionId);
    const { userId, orgId } = await ownLiveDevice(req, id, source);
    if (!hub.isOnline(id)) throw badRequest(sm('deviceOfflineStartHive5App'));
    if (!hub.supportsLiveSessions(id) || (source === 'rex' && !hub.supportsRex(id))) throw badRequest(sm('deviceCoreOutdatedLive'));
    if (source === 'orca' && !hub.supportsOrcaLive(id)) throw badRequest(sm('orcaLiveNotSupported'));
    const session = hub.localSessions(id, source)?.sessions.find((s) => s.id === body.sessionId);
    if (!session) throw notFound(sm('noSuchSessionMayEnded'));
    const keepSize = source === 'orca' ? true : body.keepSize;
    return live.open({ userId, orgId, deviceId: id, sessionId: session.id, agent: session.agent, mode: body.mode, cols: body.cols, rows: body.rows, keepSize, source });
  });

  ctx.app.post('/local-sessions/:id/live/:attachId/input', { ...member, config: { rateLimit: { max: 1500, timeWindow: '1 minute' } } }, async (req) => {
    const { id, attachId } = liveParams.parse(req.params);
    const { data } = localLiveInputRequestSchema.parse(req.body);
    const { userId } = await ownLiveDevice(req, id, viewSource(attachId));
    live.input(userId, id, attachId, data);
    return { ok: true };
  });

  ctx.app.post('/local-sessions/:id/live/:attachId/resize', { ...member, config: { rateLimit: { max: 120, timeWindow: '1 minute' } } }, async (req) => {
    const { id, attachId } = liveParams.parse(req.params);
    const { cols, rows } = localLiveResizeRequestSchema.parse(req.body);
    const { userId } = await ownLiveDevice(req, id, viewSource(attachId));
    live.resize(userId, id, attachId, cols, rows);
    return { ok: true };
  });

  ctx.app.post('/local-sessions/:id/live/:attachId/keepalive', { ...member, config: { rateLimit: { max: 60, timeWindow: '1 minute' } } }, async (req) => {
    const { id, attachId } = liveParams.parse(req.params);
    const { userId } = await ownLiveDevice(req, id, viewSource(attachId));
    live.keepalive(userId, id, attachId);
    return { ok: true };
  });

  ctx.app.delete('/local-sessions/:id/live/:attachId', member, async (req) => {
    const { id, attachId } = liveParams.parse(req.params);
    const user = ctx.auth.user(req);
    await loadDevice(ctx.auth.org(req).id, id);
    await live.close(user.id, id, attachId);
    return { ok: true };
  });

  async function ownOnlineDevice(req: FastifyRequest): Promise<{ device: DeviceRecord; userId: Id; orgId: Id }> {
    const org = ctx.auth.org(req);
    const user = ctx.auth.user(req);
    const { id } = idParams.parse(req.params);
    const device = await loadDevice(org.id, id);
    if (device.ownerId !== user.id) throw forbidden(sm('onlyDeviceOwnerSeesClaudeCode'));
    if (!hub.isOnline(id)) throw badRequest(sm('deviceOfflineStartHive5App'));
    if (!hub.supportsClaudeSessions(id)) throw badRequest(sm('deviceCoreOutdated'));
    return { device, userId: user.id, orgId: org.id };
  }

  ctx.app.get('/devices/:id/claude-sessions', { ...member, config: { rateLimit: { max: 30, timeWindow: '1 minute' } } }, async (req): Promise<ClaudeCliSessionsResponse> => {
    const { device } = await ownOnlineDevice(req);
    try {
      return { deviceId: device.id, sessions: await hub.claudeSessions(device.id) };
    } catch (err) {
      throw badRequest((err as Error).message);
    }
  });

  ctx.app.post(
    '/devices/:id/claude-sessions/:sessionId/import',
    { ...member, config: { rateLimit: { max: 10, timeWindow: '1 minute' } } },
    async (req, reply): Promise<ImportClaudeSessionResponse> => {
      const { device, userId, orgId } = await ownOnlineDevice(req);
      const { sessionId } = z.object({ sessionId: z.string().regex(CLAUDE_SESSION_ID_RE, 'Invalid conversation identifier') }).parse(req.params);
      const { agentId } = importClaudeSessionBodySchema.parse(req.body ?? {});
      let transcript: ClaudeCliTranscript;
      try {
        transcript = await hub.claudeTranscript(device.id, sessionId);
      } catch (err) {
        throw badRequest((err as Error).message);
      }
      if (!transcript.messages.length) throw badRequest(sm('claudeCodeConversationNoMessagesImport'));
      const out = await ctx.services.chat.importClaudeConversation({ orgId, userId, agentId, deviceId: device.id, transcript });
      reply.code(201);
      return { ...out, truncated: transcript.truncated };
    },
  );

  const loginParams = z.object({ id: z.string().uuid(), loginId: z.string().uuid() });
  async function ownLoginDevice(req: FastifyRequest, id: Id, online = true): Promise<{ device: DeviceRecord; userId: Id; orgId: Id }> {
    const org = ctx.auth.org(req);
    const user = ctx.auth.user(req);
    const device = await loadDevice(org.id, id);
    if (device.ownerId !== user.id) throw forbidden(sm('onlyDeviceOwnerSignsIn'));
    if (online && !hub.isOnline(id)) throw badRequest(sm('deviceOfflineLogin'), { reason: 'offline' });
    if (online && !hub.supportsFeature(id, 'provider_login')) throw badRequest(sm('deviceCoreOutdatedLogin'), { reason: 'outdated' });
    return { device, userId: user.id, orgId: org.id };
  }

  ctx.app.post('/devices/:id/provider-login', { ...member, config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req): Promise<DeviceProviderLoginStartResponse> => {
    const { id } = idParams.parse(req.params);
    const { provider } = deviceProviderLoginStartBodySchema.parse(req.body ?? {});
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
      const { id, loginId } = loginParams.parse(req.params);
      const body = deviceProviderLoginCompleteBodySchema.parse(req.body ?? {});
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
    const { id, loginId } = loginParams.parse(req.params);
    const { device, userId } = await ownLoginDevice(req, id, false);
    return { cancelled: hub.loginCancel(device.id, userId, loginId) };
  });

  ctx.app.post('/devices/:id/shares', member, async (req) => {
    const org = ctx.auth.org(req);
    const user = ctx.auth.user(req);
    const { id } = idParams.parse(req.params);
    const d = await loadDevice(org.id, id);
    if (d.ownerId !== user.id) throw forbidden(sm('onlyDeviceOwnerShare'));
    shareDeviceBodySchema.parse(req.body);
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
    const { deviceId } = preferredDeviceBodySchema.parse(req.body);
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
    const { id, userId } = z.object({ id: z.string().uuid(), userId: z.string().uuid() }).parse(req.params);
    const d = await loadDevice(org.id, id);
    if (d.ownerId !== user.id && userId !== user.id) throw forbidden(sm('shareRemovedDeviceOwner'));
    await repo.unshare(id, userId);
    await announce(id);
    return { device: view((await repo.get(id))!) };
  });

  ctx.app.delete('/devices/:id', member, async (req, reply) => {
    const org = ctx.auth.org(req);
    const user = ctx.auth.user(req);
    const { id } = idParams.parse(req.params);
    const d = await loadDevice(org.id, id);
    if (d.ownerId !== user.id && !roleAtLeast(org.role, 'admin')) throw forbidden(sm('deviceRemovedOwnerAdmin'));
    await repo.revoke(id);
    hub.disconnect(id);
    await ctx.audit({ orgId: org.id, actor: { kind: 'user', id: user.id }, action: 'runner.device.revoked', target: id, data: { name: d.name } });
    const revoked = await repo.get(id);
    if (revoked) await ctx.bus.emit('runner.device.changed', { device: { ...revoked, online: false } }, { audience: { users: await audienceOf(revoked) } });
    return reply.status(204).send();
  });

  const pairings = new PairingsRepo(ctx.db);
  const box = new TokenBox(ctx.config.sessionSecret);
  const pollHash = (token: string) => hmac(ctx.config.sessionSecret, `pairing:${token}`);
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

  ctx.app.post('/pairings', { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req, reply): Promise<PairingStartResponse> => {
    const body = pairingStartBodySchema.parse(req.body);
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
        if ((err as { code?: string }).code !== '23505') throw err;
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

  ctx.app.get('/pairings/:userCode', member, async (req) => {
    const { userCode } = codeParams.parse(req.params);
    const p = await pairings.byCode(userCode);
    if (!p) throw notFound(sm('pairingRequestNotFoundCheckCode'));
    return { pairing: pairingView(p) };
  });

  ctx.app.post('/pairings/approve', { ...member, config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (req) => {
    const org = ctx.auth.org(req);
    const user = ctx.auth.user(req);
    const body = pairingApproveBodySchema.parse(req.body);
    const p = await pairings.byCode(body.userCode);
    if (!p) throw notFound(sm('pairingRequestNotFoundCheckCode'));
    if (p.status !== 'pending') throw badRequest(p.status === 'expired' ? sm('pairingCodeExpired') : sm('pairingRequestAlreadyDecided'));
    const token = randomToken(32, DEVICE_TOKEN_PREFIX);
    const created = await ctx.db.begin(async (tx) => {
      const txRepo = new DevicesRepo(tx);
      const d = await txRepo.insert({ orgId: org.id, ownerId: user.id, name: body.name ?? p.name, os: p.os, tokenHash: hashToken(token), myDevice: body.useAsMyDevice === true });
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
    await announce(device.id);
    await ctx.bus.emit('runner.pairing.decided', { pairingId: p.id, status: 'approved', device: view(device) }, { audience: { users: [user.id] } });
    return { device: view(device) };
  });

  ctx.app.post('/pairings/deny', { ...member, config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req) => {
    const user = ctx.auth.user(req);
    const org = ctx.auth.org(req);
    const { userCode } = codeParams.parse(req.body);
    const p = await pairings.byCode(userCode);
    if (!p) throw notFound(sm('pairingRequestNotFoundCheckCode'));
    if (!(await pairings.deny(p.id, user.id))) throw badRequest(sm('pairingRequestAlreadyDecided'));
    await ctx.audit({ orgId: org.id, actor: { kind: 'user', id: user.id }, action: 'runner.pairing.denied', target: p.id, data: { name: p.name, requesterIp: p.requesterIp } });
    await ctx.bus.emit('runner.pairing.decided', { pairingId: p.id, status: 'denied', device: null }, { audience: { users: [user.id] } });
    return { ok: true };
  });

  ctx.app.post('/pairings/:pairingId/poll', { config: { rateLimit: { max: 60, timeWindow: '1 minute' } } }, async (req): Promise<PairingPollResponse> => {
    const { pairingId } = z.object({ pairingId: z.string().uuid() }).parse(req.params);
    const { pollToken } = pairingPollBodySchema.parse(req.body);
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

  const pairingTokens = new PairingTokensRepo(ctx.db);
  const admin = { preHandler: ctx.auth.requireOrgRole('admin') };
  const pairingTokenHash = (token: string) => hmac(ctx.config.sessionSecret, `runner-pairing-token:${token}`);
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

  async function mintPairingToken(input: {
    orgId: Id;
    userId: Id;
    ip: string | null;
    name: string | null;
    ttlMinutes: number;
    useAsMyDevice: boolean;
    via?: 'install_command' | 'host_claim';
  }): Promise<RunnerPairingTokenCreated> {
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
  }

  ctx.app.post('/pairing-tokens', { ...admin, config: { rateLimit: { max: 20, timeWindow: '1 minute' } } }, async (req, reply): Promise<RunnerPairingTokenCreated> => {
    const org = ctx.auth.org(req);
    const user = ctx.auth.user(req);
    const body = createRunnerPairingTokenBodySchema.parse(req.body ?? {});
    const created = await mintPairingToken({ orgId: org.id, userId: user.id, ip: req.ip ?? null, name: body.name ?? null, ttlMinutes: body.ttlMinutes, useAsMyDevice: body.useAsMyDevice });
    reply.status(201);
    return created;
  });

  registerHostRunner(ctx, { box, pairingTokens, mintPairingToken });

  const tailscale = registerTailscale(ctx);

  ctx.app.post('/install-command', { ...admin, config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req, reply): Promise<RunnerInstallCommandResponse> => {
    const org = ctx.auth.org(req);
    const user = ctx.auth.user(req);
    const ip = req.ip ?? null;
    const body = runnerInstallCommandBodySchema.parse(req.body ?? {});
    const serverUrl = runnerInstallArgsSchema.shape.serverUrl.safeParse(body.serverUrl ?? ctx.config.baseUrl);
    if (!serverUrl.success) throw badRequest(sm('runnerInstallServerUrlInvalid'));
    const authKey = body.tailscale ? await tailscale.createAuthKey({ orgId: org.id, userId: user.id, ip, tags: body.tailscale.tags, expiryMinutes: body.tailscale.expiryMinutes }) : null;
    let pairing: RunnerPairingTokenCreated;
    try {
      pairing = await mintPairingToken({ orgId: org.id, userId: user.id, ip, name: body.name ?? null, ttlMinutes: body.ttlMinutes, useAsMyDevice: body.useAsMyDevice, via: 'install_command' });
    } catch (err) {
      if (authKey) await tailscale.discardAuthKey(org.id, authKey.id);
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

  ctx.app.get('/pairing-tokens', admin, async (req): Promise<RunnerPairingTokensResponse> => {
    const org = ctx.auth.org(req);
    return { tokens: (await pairingTokens.recent(org.id)).map(pairingTokenView) };
  });

  ctx.app.delete('/pairing-tokens/:id', admin, async (req, reply) => {
    const org = ctx.auth.org(req);
    const user = ctx.auth.user(req);
    const { id } = idParams.parse(req.params);
    if (!(await pairingTokens.revoke(id, org.id))) throw notFound(sm('runnerPairingTokenNotFound'));
    await ctx.audit({ orgId: org.id, actor: { kind: 'user', id: user.id }, action: 'runner.pairing_token.revoked', target: id, ip: req.ip ?? null });
    return reply.status(204).send();
  });

  ctx.app.post('/pairing-tokens/redeem', { config: { rateLimit: { max: 10, timeWindow: '1 minute' } } }, async (req, reply): Promise<RegisterDeviceResponse> => {
    const header = req.headers.authorization ?? '';
    const presented = /^Bearer\s+/i.test(header) ? header.replace(/^Bearer\s+/i, '').trim() : '';
    const body = redeemRunnerPairingTokenBodySchema.parse(req.body ?? {});
    if (!presented.startsWith(RUNNER_PAIRING_TOKEN_PREFIX) || presented.length > 200) throw unauthorized(sm('runnerPairingTokenInvalid'));
    const ip = req.ip ?? null;
    const deviceToken = randomToken(32, DEVICE_TOKEN_PREFIX);
    const created = await ctx.db.begin(async (tx) => {
      const used = await new PairingTokensRepo(tx).consume(pairingTokenHash(presented), ip);
      if (!used) return null;
      const role = await ctx.identity.getOrgRole(used.createdBy, used.orgId);
      if (!role || !roleAtLeast(role, 'admin')) return null;
      const txRepo = new DevicesRepo(tx);
      const d = await txRepo.insert({ orgId: used.orgId, ownerId: used.createdBy, name: used.name ?? body.name, os: body.os, tokenHash: hashToken(deviceToken), myDevice: used.myDevice });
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
    await announce(device.id);
    reply.status(201);
    return { device: view(device), token: deviceToken };
  });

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
    if (!(await ctx.identity.getOrgRole(device.ownerId, device.orgId))) {
      socket.close(RUNNER_CLOSE.revoked, 'owner left the organization');
      return;
    }
    socket.off('message', buffer);
    hub.attach(device.id, socket, (hello) => {
      void repo
        .touch(device.id, { runnerVersion: hello.runnerVersion, os: hello.os })
        .then(async () => {
          const fresh = await repo.get(device.id);
          if (fresh) await pushSettings(fresh, true);
          await announce(device.id);
        })
        .catch((err) => ctx.log.warn({ err }, 'device hello failed'));
    });
    await repo.touch(device.id, {});
    for (const raw of early) socket.emit('message', Buffer.from(raw));
  });

  ctx.onClose(async () => {
    live.dispose();
    hub.close();
  });
}
