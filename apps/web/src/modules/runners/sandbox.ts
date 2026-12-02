import {
  DEFAULT_DEVICE_SANDBOX,
  isSensitiveSandboxPath,
  MAX_DEVICE_SANDBOX_PATHS,
  normalizeSandboxPath,
  sandboxPathProblem,
  type Device,
  type DeviceSandboxPath,
  type SandboxPathProblem,
} from '@hive/contracts';

/**
 * PLQ-554 (D53): what the device page says about a device's sandbox.
 * - `bwrap` / `seatbelt`: on and working (the device's hello says so)
 * - `on`: on, but the device is offline (what it supports is not known)
 * - `off`: the owner switched it off
 * - `unavailable`: on, but the device cannot apply it (`reason` from the device)
 * - `windows`: a Windows device (no Hive5 sandbox; WSL2 is recommended)
 * - `old_runner`: online, but the runner predates PLQ-554 (runs there have no sandbox)
 */
export type DeviceSandboxState = 'bwrap' | 'seatbelt' | 'on' | 'off' | 'unavailable' | 'windows' | 'old_runner';

export function isWindowsDevice(device: Pick<Device, 'os'>): boolean {
  return /windows|win32|^win/i.test(device.os ?? '');
}

export function deviceSandboxState(device: Pick<Device, 'os' | 'online' | 'sandbox' | 'sandboxStatus'>): { state: DeviceSandboxState; reason: string | null } {
  const settings = device.sandbox ?? DEFAULT_DEVICE_SANDBOX;
  if (!settings.enabled) return { state: 'off', reason: null };
  const status = device.sandboxStatus ?? null;
  if (status?.kind === 'bwrap' || status?.kind === 'seatbelt') return { state: status.kind, reason: null };
  if (isWindowsDevice(device)) return { state: 'windows', reason: null };
  if (status?.kind === 'none') return { state: 'unavailable', reason: status.reason ?? null };
  if (device.online) return { state: 'old_runner', reason: null };
  return { state: 'on', reason: null };
}

/** problem of a new path against the ones already listed */
export type NewPathProblem = SandboxPathProblem | 'duplicate' | 'limit';

export function newPathProblem(raw: string, access: DeviceSandboxPath['access'], existing: readonly DeviceSandboxPath[]): NewPathProblem | null {
  const problem = sandboxPathProblem(raw);
  if (problem) return problem;
  const path = normalizeSandboxPath(raw);
  if (existing.some((p) => p.path === path && p.access === access)) return 'duplicate';
  if (existing.length >= MAX_DEVICE_SANDBOX_PATHS) return 'limit';
  return null;
}

export { isSensitiveSandboxPath, normalizeSandboxPath };
