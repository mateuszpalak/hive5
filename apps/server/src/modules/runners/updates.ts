import type { DeviceUpdate, DeviceUpdateReport, Id } from '@hive/contracts';
import type { DeviceRecord } from './repo.ts';
import type { RunnerHub } from './hub.ts';
import { newerVersion, type CoreReleases } from './releases.ts';

const NO_REPORT = { state: 'idle', release: null, error: null } as const;

export class DeviceUpdates {
  readonly #hub: RunnerHub;
  readonly #releases: CoreReleases;
  readonly #reports = new Map<Id, DeviceUpdateReport>();
  constructor(hub: RunnerHub, releases: CoreReleases) {
    this.#hub = hub;
    this.#releases = releases;
  }

  reported(deviceId: Id, { state, release, error }: DeviceUpdateReport): void {
    this.#reports.set(deviceId, { state, release, error });
  }

  view(device: DeviceRecord): DeviceUpdate {
    const supported = this.#hub.isOnline(device.id) ? this.#hub.supportsFeature(device.id, 'self_update') : null;
    const report = supported === false ? undefined : this.#reports.get(device.id);
    return {
      ...(report ?? NO_REPORT),
      newVersion: newerVersion(this.#releases.newest(), device.runnerVersion),
      supported,
      automatic: device.automaticUpdates,
    };
  }

  startAutomatic(device: DeviceRecord): boolean {
    const update = this.view(device);
    if (!update.automatic || !update.supported || !update.newVersion || update.state === 'waiting' || update.state === 'updating') return false;
    if (update.state === 'failed' && !(update.release && newerVersion(update.newVersion, update.release.split('-')[0]))) return false;
    return this.#hub.requestUpdate(device.id, false);
  }

  async startAllAutomatic(load: (ids: Id[]) => Promise<DeviceRecord[]>): Promise<void> {
    for (const device of await load(this.#hub.onlineIds())) this.startAutomatic(device);
  }
}
