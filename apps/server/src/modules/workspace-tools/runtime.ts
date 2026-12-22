import {
  EXTERNAL_WORKSPACE_FEATURES,
  EXTERNAL_WORKSPACE_RUNNER_FEATURES,
  EXTERNAL_WORKSPACE_SOURCES,
  type DeviceIntegrationSettings,
  type DeviceLocalSessions,
  type DeviceWorkspaceService,
  type DeviceWorkspaceSettings,
  type ExternalWorkspaceSource,
  type Id,
  type RunnerFeature,
  type StoredDevice,
} from '@hive/contracts';
import type { FastifyRequest, preHandlerAsyncHookHandler } from 'fastify';
import { badRequest, HttpError, notFound, sm } from '../../sdk.ts';
import { LIVE_SOURCES, LiveViews } from './live.ts';
import type { WorkspaceToolsContext } from './settings.ts';

export const MODULE_ID = 'workspace-tools';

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

export const moduleOff = () => new HttpError(404, 'module_off', sm('moduleOff', { module: MODULE_ID }), { module: MODULE_ID });

type Guard = preHandlerAsyncHookHandler;

export interface WorkspaceRuntime {
  ctx: WorkspaceToolsContext;
  devices: DeviceWorkspaceService;
  live: LiveViews;
  member: { preHandler: Guard[] };
  moduleOn: (orgId: Id) => Promise<boolean>;
  workspaceOn: (source: ExternalWorkspaceSource, orgId: Id, userId: Id) => Promise<boolean>;
  assertWorkspaceOn: (source: ExternalWorkspaceSource, orgId: Id, userId: Id) => Promise<void>;
  loadDevice: (orgId: Id, id: Id) => Promise<StoredDevice>;
  pushSettings: (d: StoredDevice, force?: boolean) => Promise<void>;
}

export function createWorkspaceRuntime(ctx: WorkspaceToolsContext, devices: DeviceWorkspaceService): WorkspaceRuntime {
  const leaseOverride = ctx.settings.liveLeaseMs;
  const live = new LiveViews({
    devices,
    ...(leaseOverride !== null ? { leaseMs: leaseOverride } : {}),
    emit: (type, payload, userId) => ctx.bus.emit(type, payload, { audience: { users: [userId] } }),
    audit: ({ orgId, userId, action, target, data }) => ctx.audit({ orgId, actor: { kind: 'user', id: userId }, action, target, data }),
  });

  async function moduleOn(orgId: Id): Promise<boolean> {
    return (await ctx.services.optional('modules')?.isEnabled(orgId, MODULE_ID)) ?? true;
  }

  async function workspaceOn(source: ExternalWorkspaceSource, orgId: Id, userId: Id): Promise<boolean> {
    if (!(await moduleOn(orgId))) return false;
    return (await ctx.services.optional('features')?.isEnabled(EXTERNAL_WORKSPACE_FEATURES[source], { orgId, userId })) ?? false;
  }

  async function assertWorkspaceOn(source: ExternalWorkspaceSource, orgId: Id, userId: Id): Promise<void> {
    if (!(await moduleOn(orgId))) throw moduleOff();
    if (!(await workspaceOn(source, orgId, userId))) throw badRequest(WORKSPACE_OFF_MESSAGE[source]);
  }

  async function effectiveIntegrations(d: StoredDevice): Promise<Required<DeviceIntegrationSettings>> {
    const out = {} as Required<DeviceIntegrationSettings>;
    for (const source of EXTERNAL_WORKSPACE_SOURCES) {
      out[source] = (await workspaceOn(source, d.orgId, d.ownerId)) ? (d.integrations?.[source] ?? WORKSPACE_OFF) : WORKSPACE_OFF;
    }
    return out;
  }

  const settingsSent = new Map<Id, string>();
  async function pushSettings(d: StoredDevice, force = false): Promise<void> {
    const integrations = await effectiveIntegrations(d);
    const key = JSON.stringify(integrations);
    if (!force && settingsSent.get(d.id) === key) return;
    if (devices.sendSettings(d.id, integrations)) settingsSent.set(d.id, key);
    for (const source of LIVE_SOURCES) if (!integrations[source].import) await live.closeDevice(d.id, 'removed', source);
  }

  async function loadDevice(orgId: Id, id: Id): Promise<StoredDevice> {
    const d = await devices.device(id);
    if (!d || d.orgId !== orgId || d.revokedAt) throw notFound(sm('deviceNotFound'));
    return d;
  }

  const onlyWhenOn: Guard = async (req: FastifyRequest) => {
    if (!(await moduleOn(ctx.auth.org(req).id))) throw moduleOff();
  };

  return {
    ctx,
    devices,
    live,
    member: { preHandler: [ctx.auth.requireOrgRole('member'), onlyWhenOn] },
    moduleOn,
    workspaceOn,
    assertWorkspaceOn,
    loadDevice,
    pushSettings,
  };
}

export const supportsAll = (devices: Pick<DeviceWorkspaceService, 'supportsFeature'>, deviceId: Id, features: readonly RunnerFeature[]): boolean =>
  features.every((feature) => devices.supportsFeature(deviceId, feature));

export function localView(devices: DeviceWorkspaceService, d: StoredDevice, source: ExternalWorkspaceSource): DeviceLocalSessions {
  const state = devices.localSessions(d.id, source);
  const online = devices.isOnline(d.id);
  return {
    source,
    deviceId: d.id,
    deviceName: d.name,
    online: devices.isOnline(d.id),
    available: state?.available ?? false,
    error: state?.error ?? null,
    sessions: state?.sessions ?? [],
    updatedAt: state?.updatedAt ?? null,
    live: supportsAll(devices, d.id, EXTERNAL_WORKSPACE_RUNNER_FEATURES[source].live),
    version: state?.version ?? null,
    outdated: online && source !== 'herdr' && !supportsAll(devices, d.id, EXTERNAL_WORKSPACE_RUNNER_FEATURES[source].list),
  };
}

export function listenForSettings(rt: WorkspaceRuntime): void {
  const { ctx, devices } = rt;
  ctx.bus.on('user.settings.changed', async ({ userId }) => {
    for (const d of await devices.ownedBy(userId)) await rt.pushSettings(d);
  });
  ctx.bus.on('features.changed', async ({ orgId, featureId }) => {
    if (!WORKSPACE_FEATURE_IDS.includes(featureId)) return;
    for (const d of await devices.ofOrg(orgId)) await rt.pushSettings(d);
  });
  ctx.bus.on('modules.changed', async ({ orgId, moduleId }) => {
    if (moduleId !== MODULE_ID) return;
    for (const d of await devices.ofOrg(orgId)) await rt.pushSettings(d);
  });
}

export function watchDevices(rt: WorkspaceRuntime): () => void {
  return rt.devices.watch(async (deviceId, signal) => {
    const d = await rt.devices.device(deviceId);
    if (d) await rt.pushSettings(d, signal === 'hello');
  });
}
