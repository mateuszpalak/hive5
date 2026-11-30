import type { Device, PairingPollResponse, PairingStartResponse } from '@hive/contracts';
import { runnersMessages } from './messages';

/**
 * Pairing this desktop with the logged-in account (docs/HIVE5-CORE.md §10.2):
 *   1. the app requests a pairing          POST /api/runners/pairings        → user code
 *   2. the user confirms it in the app     POST /api/runners/pairings/approve
 *   3. the app collects the device token   POST /api/runners/pairings/:id/poll (once)
 *   4. the token goes to the OS keychain and the local daemon (runner.configure)
 * The same approve endpoint serves headless runners (`hive5-core pair`), whose code the user opens
 * from the link or types in Settings → Devices.
 */

export interface PairingApi {
  start(input: { name: string; os: string; runnerVersion?: string }): Promise<PairingStartResponse>;
  approve(input: { userCode: string; name?: string; useAsMyDevice?: boolean }): Promise<{ device: Device }>;
  poll(pairingId: string, pollToken: string): Promise<PairingPollResponse>;
}

export interface PairThisDeviceInput {
  name: string;
  os: string;
  runnerVersion?: string;
  /** shown to the user; resolve with the (possibly edited) device name, or null to cancel */
  confirm(pairing: PairingStartResponse): Promise<string | null>;
  /** store the token (keychain) and start the local runner */
  activate(input: { device: Device; token: string }): Promise<void>;
  sleep?: (ms: number) => Promise<void>;
  /** give up polling after this many attempts (default 20) */
  maxPolls?: number;
}

export class PairingCancelled extends Error {
  override name = 'PairingCancelled';
  constructor() {
    super(runnersMessages.t('pair.cancelled'));
  }
}

export async function pairThisDevice(api: PairingApi, input: PairThisDeviceInput): Promise<Device> {
  const sleep = input.sleep ?? ((ms: number) => new Promise<void>((r) => setTimeout(r, ms)));
  const pairing = await api.start({ name: input.name, os: input.os, ...(input.runnerVersion ? { runnerVersion: input.runnerVersion } : {}) });
  const name = await input.confirm(pairing);
  if (name === null) throw new PairingCancelled();
  const trimmed = name.trim();
  // the app asked for this pairing itself, on this machine: it is the user's own device
  await api.approve({ userCode: pairing.userCode, ...(trimmed && trimmed !== input.name ? { name: trimmed } : {}), useAsMyDevice: true });
  const max = input.maxPolls ?? 20;
  for (let i = 0; i < max; i++) {
    const res = await api.poll(pairing.pairingId, pairing.pollToken);
    if (res.status === 'approved') {
      await input.activate({ device: res.device, token: res.token });
      return res.device;
    }
    if (res.status === 'denied') throw new Error(runnersMessages.t('pair.denied'));
    if (res.status === 'expired') throw new Error(runnersMessages.t('pair.expired'));
    await sleep(Math.min(pairing.intervalSeconds, 2) * 1000);
  }
  throw new Error(runnersMessages.t('pair.unconfirmed'));
}

/** "macos" (Rust std::env::consts::OS) → "macOS" */
export function osLabel(os: string): string {
  switch (os.toLowerCase()) {
    case 'macos':
    case 'darwin':
      return 'macOS';
    case 'windows':
      return 'Windows';
    case 'linux':
      return 'Linux';
    default:
      return os;
  }
}

/** user code from the settings URL (`/settings?tab=devices&pair=KQ7M-4XPD`) */
export function pairCodeFromUrl(search: string): string | null {
  const code = new URLSearchParams(search).get('pair')?.trim().toUpperCase() ?? '';
  return /^[A-Z0-9]{4}-[A-Z0-9]{4}$/.test(code) ? code : null;
}

/** "kq7m4xpd" / "KQ7M 4XPD" → "KQ7M-4XPD" while typing */
export function formatUserCode(raw: string): string {
  const s = raw
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .slice(0, 8);
  return s.length > 4 ? `${s.slice(0, 4)}-${s.slice(4)}` : s;
}
