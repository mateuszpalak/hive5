import { randomUUID } from 'node:crypto';
import type { Device, Id, RunnersService, RunRunnerDevice } from '@hive/contracts';
import type { EventBus } from '../src/sdk.ts';

export class FakeRunners {
  devices: RunRunnerDevice[] = [];
  readonly preferred = new Map<Id, Id>();
  readonly #orgOf = new Map<Id, Id>();

  add(ownerId: Id, orgId: Id, over: Partial<RunRunnerDevice> = {}): RunRunnerDevice {
    const d: RunRunnerDevice = { id: randomUUID(), ownerId, online: true, myDevice: true, sandboxEnabled: true, sandboxKind: 'bwrap', networkRestriction: true, ...over };
    if (!d.online) Object.assign(d, { sandboxKind: null, networkRestriction: null }, over.sandboxKind !== undefined ? { sandboxKind: over.sandboxKind } : {});
    this.devices.push(d);
    this.#orgOf.set(d.id, orgId);
    return d;
  }

  clear(ownerId?: Id): void {
    this.devices = ownerId ? this.devices.filter((d) => d.ownerId !== ownerId) : [];
  }

  async online(bus: EventBus, id: Id, report: { sandboxKind?: RunRunnerDevice['sandboxKind']; networkRestriction?: boolean } = {}): Promise<void> {
    const d = this.devices.find((x) => x.id === id)!;
    Object.assign(d, { online: true, sandboxKind: report.sandboxKind ?? 'bwrap', networkRestriction: report.networkRestriction ?? true });
    await bus.emit('runner.device.changed', { device: this.view(d) });
  }

  view(d: RunRunnerDevice): Device {
    return {
      id: d.id,
      orgId: this.#orgOf.get(d.id)!,
      ownerId: d.ownerId,
      name: `Device ${d.id.slice(0, 4)}`,
      os: 'linux',
      online: d.online,
      sharedWith: [],
      createdAt: new Date().toISOString(),
      lastSeenAt: new Date().toISOString(),
      revokedAt: null,
    };
  }

  service(): RunnersService {
    return {
      preferredDeviceOf: async (userId: Id) => this.preferred.get(userId) ?? null,
      runRunnerDevices: async (userId: Id, orgId: Id) => this.devices.filter((d) => d.ownerId === userId && this.#orgOf.get(d.id) === orgId).map((d) => ({ ...d })),
      resolveDevice: async () => null,
      deviceRunner: () => null,
      supportsFeature: () => false,
      judge: async () => ({ ok: false, reason: 'no_device' }),
      providerLogins: async () => [],
      devicesOf: async () => [],
      visibleDevices: async () => [],
      reviewGit: async () => {
        throw new Error('Devices are not available in this test');
      },
      releaseRun: () => false,
      freeSlots: () => null,
      runEnvironment: async () => null,
      offersBrowser: async () => false,
      checkInBrowser: async () => ({ ok: false, reason: 'not_enabled', detail: 'No environment in this test' }),
      commandCheckDevice: async () => null,
      runCommandChecks: async () => ({ ok: false, reason: 'unknown_name', detail: 'No environment in this test', output: null }),
      environmentTrial: async () => ({ configured: false, outcome: null }),
    };
  }
}
