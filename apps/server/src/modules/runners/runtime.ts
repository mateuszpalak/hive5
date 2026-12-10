import {
  EXTERNAL_WORKSPACE_FEATURES,
  EXTERNAL_WORKSPACE_SOURCES,
  type Device,
  type DeviceIntegrationSettings,
  type DeviceLocalSessions,
  type DeviceWorkspaceSettings,
  type ExternalWorkspaceSource,
  type Id,
} from '@hive/contracts';
import type { ModuleContext } from '../../sdk.ts';
import type { RunnersContext } from './settings.ts';
import { badRequest, hmac, notFound, sm } from '../../sdk.ts';
import { RunnerHub } from './hub.ts';
import { LIVE_SOURCES, LiveViews } from './live.ts';
import { DevicesRepo, type DeviceRecord } from './repo.ts';

const WORKSPACE_OFF: DeviceWorkspaceSettings = { export: false, import: false };
const WORKSPACE_OFF_MESSAGE: Record<ExternalWorkspaceSource, ReturnType<typeof sm>> = {
  herdr: sm('herdrIntegrationOff'),
  orca: sm('orcaIntegrationOff'),
  rex: sm('rexIntegrationOff'),
};
export const IMPORT_OFF_MESSAGE: Record<ExternalWorkspaceSource, ReturnType<typeof sm>> = {
  herdr: sm('showingHerdrSessionsTurnedOffDevice'),
  orca: sm('showingOrcaSessionsTurnedOffDevice'),
  rex: sm('showingRexSessionsTurnedOffDevice'),
};
const WORKSPACE_FEATURE_IDS: readonly string[] = Object.values(EXTERNAL_WORKSPACE_FEATURES);

export interface RunnersRuntime {
  ctx: ModuleContext;
  repo: DevicesRepo;
  hub: RunnerHub;
  live: LiveViews;
  member: { preHandler: ReturnType<ModuleContext['auth']['requireOrgRole']> };
  hashToken: (token: string) => string;
  view: (d: DeviceRecord) => Device;
  audienceOf: (d: DeviceRecord) => Promise<Id[]>;
  announce: (deviceId: Id) => Promise<void>;
  workspaceOn: (source: ExternalWorkspaceSource, orgId: Id, userId: Id) => Promise<boolean>;
  assertWorkspaceOn: (source: ExternalWorkspaceSource, orgId: Id, userId: Id) => Promise<void>;
  pushSettings: (d: DeviceRecord, force?: boolean) => Promise<void>;
  loadDevice: (orgId: Id, id: Id) => Promise<DeviceRecord>;
}

export function createRunnersRuntime(ctx: RunnersContext): RunnersRuntime {
  const repo = new DevicesRepo(ctx.db);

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

  const hub = createHub(ctx, repo, announce);

  const leaseOverride = ctx.settings.liveLeaseMs;
  const live = new LiveViews({
    hub,
    ...(leaseOverride !== null ? { leaseMs: leaseOverride } : {}),
    emit: (type, payload, userId) => ctx.bus.emit(type, payload, { audience: { users: [userId] } }),
    audit: ({ orgId, userId, action, target, data }) => ctx.audit({ orgId, actor: { kind: 'user', id: userId }, action, target, data }),
  });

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

  async function loadDevice(orgId: Id, id: Id): Promise<DeviceRecord> {
    const d = await repo.get(id);
    if (!d || d.orgId !== orgId || d.revokedAt) throw notFound(sm('deviceNotFound'));
    return d;
  }

  return {
    ctx,
    repo,
    hub,
    live,
    member: { preHandler: ctx.auth.requireOrgRole('member') },
    hashToken: (token) => hmac(ctx.config.sessionSecret, `device:${token}`),
    view,
    audienceOf,
    announce,
    workspaceOn,
    assertWorkspaceOn,
    pushSettings,
    loadDevice,
  };
}

function createHub(ctx: RunnersContext, repo: DevicesRepo, announce: (deviceId: Id) => Promise<void>): RunnerHub {
  const graceOverride = ctx.settings.resumeGraceMs;
  return new RunnerHub({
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
    orphans: () => {
      const port = ctx.services.optional('runOrphans');
      return port ? (orphan) => port.adopt(orphan) : null;
    },
  });
}

export function localView(hub: RunnerHub, d: DeviceRecord, source: ExternalWorkspaceSource): DeviceLocalSessions {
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
