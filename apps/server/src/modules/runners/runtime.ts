import type { Device, DeviceMetrics, DeviceWorkspaceSignal, ExternalWorkspaceSource, Id } from '@hive/contracts';
import type { ModuleContext } from '../../sdk.ts';
import type { RunnersContext } from './settings.ts';
import { badRequest, hmac, notFound, sm } from '../../sdk.ts';
import { RunnerHub } from './hub.ts';
import { EnvironmentsRepo } from './environments-repo.ts';
import { CORE_RELEASE_URL, createCoreReleases, type CoreReleases } from './releases.ts';
import { DeviceUpdates } from './updates.ts';
import { ALL_TOOLS_OFF, DevicesRepo, type DeviceRecord } from './repo.ts';

const WORKSPACE_OFF_MESSAGE: Record<ExternalWorkspaceSource, ReturnType<typeof sm>> = {
  herdr: sm('herdrIntegrationOff'),
  orca: sm('orcaIntegrationOff'),
  rex: sm('rexIntegrationOff'),
};

type WorkspaceListener = (deviceId: Id, signal: DeviceWorkspaceSignal) => Promise<void> | void;

export interface RunnersRuntime {
  ctx: ModuleContext;
  repo: DevicesRepo;
  hub: RunnerHub;
  environments: EnvironmentsRepo;
  metrics: Map<Id, { metrics: DeviceMetrics; measuredAt: string }>;
  releases: CoreReleases;
  updates: DeviceUpdates;
  member: { preHandler: ReturnType<ModuleContext['auth']['requireOrgRole']> };
  hashToken: (token: string) => string;
  view: (d: DeviceRecord) => Device;
  audienceOf: (d: DeviceRecord) => Promise<Id[]>;
  announce: (deviceId: Id) => Promise<void>;
  assertWorkspaceOn: (source: ExternalWorkspaceSource, orgId: Id, userId: Id) => Promise<void>;
  watchWorkspace: (listener: WorkspaceListener) => () => void;
  signalWorkspace: (deviceId: Id, signal: DeviceWorkspaceSignal) => Promise<void>;
  loadDevice: (orgId: Id, id: Id) => Promise<DeviceRecord>;
}

export function createRunnersRuntime(ctx: RunnersContext): RunnersRuntime {
  const repo = new DevicesRepo(ctx.db);

  const view = ({ automaticUpdates, ...d }: DeviceRecord): Device => {
    const online = hub.isOnline(d.id);
    return {
      ...d,
      update: updates.view({ ...d, automaticUpdates }),
      online,
      sandboxStatus: hub.sandboxStatusOf(d.id),
      providerLogin: online ? hub.supportsFeature(d.id, 'provider_login') : null,
      maxConcurrentRuns: hub.maxRunsOf(d.id),
      maxRunsSettable: online ? hub.supportsFeature(d.id, 'max_runs_config') : null,
    };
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

  const metrics = new Map<Id, { metrics: DeviceMetrics; measuredAt: string }>();
  const environments = new EnvironmentsRepo(ctx.db);
  const hub = createHub(ctx, { repo, environments, announce, metrics, updateReported: (deviceId, report) => updates.reported(deviceId, report) });

  const releases = createCoreReleases({ url: ctx.settings.releaseUrl ?? (ctx.config.desktopUpdateManifestUrl ? CORE_RELEASE_URL : ''), log: ctx.log });
  const updates = new DeviceUpdates(hub, releases);

  const workspaceListeners = new Set<WorkspaceListener>();
  function watchWorkspace(listener: WorkspaceListener): () => void {
    workspaceListeners.add(listener);
    return () => workspaceListeners.delete(listener);
  }
  async function signalWorkspace(deviceId: Id, signal: DeviceWorkspaceSignal): Promise<void> {
    if (!workspaceListeners.size && signal === 'hello') hub.sendSettings(deviceId, ALL_TOOLS_OFF);
    for (const listener of workspaceListeners) await listener(deviceId, signal);
  }

  async function assertWorkspaceOn(source: ExternalWorkspaceSource, orgId: Id, userId: Id): Promise<void> {
    const gate = ctx.services.optional('workspaceGate');
    if (!gate) throw badRequest(WORKSPACE_OFF_MESSAGE[source]);
    await gate.assertOn(source, orgId, userId);
  }

  async function loadDevice(orgId: Id, id: Id): Promise<DeviceRecord> {
    const d = await repo.get(id);
    if (!d || d.orgId !== orgId || d.revokedAt) throw notFound(sm('deviceNotFound'));
    return d;
  }

  return {
    ctx,
    repo,
    hub,
    environments,
    metrics,
    releases,
    updates,
    member: { preHandler: ctx.auth.requireOrgRole('member') },
    hashToken: (token) => hmac(ctx.config.sessionSecret, `device:${token}`),
    view,
    audienceOf,
    announce,
    assertWorkspaceOn,
    watchWorkspace,
    signalWorkspace,
    loadDevice,
  };
}

type HubParts = Pick<RunnersRuntime, 'repo' | 'environments' | 'announce' | 'metrics'> & { updateReported: DeviceUpdates['reported'] };

function createHub(ctx: RunnersContext, { repo, environments, announce, metrics, updateReported }: HubParts): RunnerHub {
  const graceOverride = ctx.settings.resumeGraceMs;
  return new RunnerHub({
    log: ctx.log,
    ...(graceOverride !== null ? { graceMs: graceOverride } : {}),
    onStatus: (deviceId, online) => {
      if (!online) metrics.delete(deviceId);
      void announce(deviceId).catch((err) => ctx.log.warn({ err, deviceId }, 'device status broadcast failed'));
    },
    onLocalSessions: (deviceId, source) => {
      void repo
        .get(deviceId)
        .then((d) => (d ? ctx.bus.emit('runner.local_sessions.changed', { deviceId, source }, { audience: { users: [d.ownerId] } }) : undefined))
        .catch((err) => ctx.log.warn({ err, deviceId }, 'local sessions broadcast failed'));
    },
    onDeviceReport: (deviceId, report) => {
      if (report.t === 'device.metrics') {
        metrics.set(deviceId, { metrics: report.metrics, measuredAt: new Date().toISOString() });
        return;
      }
      if (report.t === 'device.update') {
        updateReported(deviceId, report);
        void announce(deviceId).catch((err) => ctx.log.warn({ err, deviceId }, 'announcing the update of a device failed'));
        return;
      }
      if (report.t === 'run.environment') {
        void environments
          .report(report.runId, report.environment, report.seq ?? 0)
          .catch((err) => ctx.log.warn({ err, deviceId, runId: report.runId }, 'storing the state of a project environment failed'));
        return;
      }
      if (report.t === 'device.providers') {
        void repo.setProviderLogins(deviceId, report.providers).catch((err) => ctx.log.warn({ err, deviceId }, 'storing the device provider logins failed'));
        return;
      }
      void repo
        .get(deviceId)
        .then((d) =>
          d && !d.revokedAt
            ? ctx.bus.emit('runner.device.limits', { deviceId, ownerId: d.ownerId, provider: report.provider, limits: report.limits }, { audience: { users: [d.ownerId] } })
            : undefined,
        )
        .catch((err) => ctx.log.warn({ err, deviceId }, 'forwarding the device limits failed'));
    },
    orphans: () => {
      const port = ctx.services.optional('runOrphans');
      return port ? (orphan) => port.adopt(orphan) : null;
    },
  });
}
