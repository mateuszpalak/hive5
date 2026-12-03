import { randomUUID } from 'node:crypto';
import type { Device, Id, RunnersService, RunRunnerDevice } from '@hive/contracts';
import type { EventBus } from '../src/sdk.ts';

/**
 * PLQ-574 (D60): a stand-in for the runners module in workflow and automation tests: the devices
 * `resolveRunRunner` sees (`runRunnerDevices`), with helpers for the three cases the tests need:
 * a sandboxed device with the network restriction, an unsandboxed one, and an offline one. No
 * device runs anything (the agents service is a fake too); `online()` emits the same
 * `runner.device.changed` event the real hub does.
 */
export class FakeRunners {
  devices: RunRunnerDevice[] = [];
  /** PLQ-573 (d1): the preferred device per person */
  readonly preferred = new Map<Id, Id>();
  readonly #orgOf = new Map<Id, Id>();

  /** a device of `ownerId`: online, bubblewrap and the egress proxy unless overridden */
  add(ownerId: Id, orgId: Id, over: Partial<RunRunnerDevice> = {}): RunRunnerDevice {
    const d: RunRunnerDevice = { id: randomUUID(), ownerId, online: true, myDevice: true, sandboxEnabled: true, sandboxKind: 'bwrap', networkRestriction: true, ...over };
    // offline devices report neither a sandbox nor features
    if (!d.online) Object.assign(d, { sandboxKind: null, networkRestriction: null }, over.sandboxKind !== undefined ? { sandboxKind: over.sandboxKind } : {});
    this.devices.push(d);
    this.#orgOf.set(d.id, orgId);
    return d;
  }

  /** drop every device of `ownerId` (or all) */
  clear(ownerId?: Id): void {
    this.devices = ownerId ? this.devices.filter((d) => d.ownerId !== ownerId) : [];
  }

  /** the device connects: it reports its sandbox and features, and the bus hears about it */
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
      onlineDeviceOf: async () => null,
      setOrphanHandler: () => {},
      protocolOf: () => null,
      supportsFeature: () => false,
    };
  }
}
