import {
  RUNNER_DEVICE_NAME_RE,
  RUNNER_SERVER_URL_RE,
  type Device,
  type RunnerInstallCommandBody,
  type RunnerInstallCommandResponse,
  type RunnerPairingTokenInfo,
  type TailscaleDevice,
} from '@hive/contracts';
import { vpsHostSchema, type TailscalePeer, type VpsErrorCode, type VpsInstallEvent, type VpsInstallStep, type VpsProbe } from '@/shell';

/**
 * PLQ-534 (part of "Add VPS", PLQ-507): the state machine of Settings → Devices → "Add server
 * (VPS)". Pure, so the flow is tested without a dialog:
 *
 *   pick ─┬─ desktop: probing → confirmKey (the user picks the fingerprint they compared; never
 *         │           automatic) → trusting → probing (login check) → minting → installing →
 *         │           waiting → done
 *         └─ browser, or a fallback from any problem: minting → command (copy-paste) → waiting → done
 *
 * Any failure goes to `problem`, which offers the copy-paste command: the same one while its
 * one-time token cannot have been used yet, a new one otherwise.
 */

export interface Problem {
  /** the `platform.vps` error code; null for a server or other error */
  code: VpsErrorCode | null;
  message: string;
  /** `message` is the native detail of a login check, not yet a sentence for people */
  raw?: boolean;
}

export type AddVpsState =
  | { kind: 'pick' }
  | { kind: 'probing'; host: string; afterTrust: boolean }
  | { kind: 'confirmKey'; host: string; probe: VpsProbe }
  | { kind: 'trusting'; host: string; probe: VpsProbe; fingerprint: string }
  /** `host` null: only the command is wanted (browser, or the fallback) */
  | { kind: 'minting'; host: string | null }
  | { kind: 'installing'; host: string; installId: string; install: RunnerInstallCommandResponse; step: VpsInstallStep | null; lines: string[]; cancelling: boolean }
  | { kind: 'command'; install: RunnerInstallCommandResponse; reason: Problem | null }
  | { kind: 'problem'; problem: Problem; host: string | null; install: RunnerInstallCommandResponse | null }
  /** the installer finished (or the person ran the command): wait for the device */
  | { kind: 'waiting'; install: RunnerInstallCommandResponse };

export type AddVpsEvent =
  | { type: 'connect'; host: string }
  | { type: 'probed'; probe: VpsProbe }
  | { type: 'confirmKey'; fingerprint: string }
  | { type: 'trusted' }
  | { type: 'wantCommand' }
  | { type: 'minted'; install: RunnerInstallCommandResponse; installId: string }
  | { type: 'installEvent'; event: VpsInstallEvent }
  | { type: 'cancel' }
  | { type: 'installed' }
  | { type: 'commandRun' }
  | { type: 'failed'; problem: Problem }
  | { type: 'back' };

/** log lines kept for the tail under the progress */
export const LOG_LINES = 40;

/**
 * Failures that happen before the installer could use the one-time token (nothing ran on the VPS,
 * or only the sudo / curl checks): the same copy-paste command still works.
 */
const TOKEN_UNTOUCHED: ReadonlySet<VpsErrorCode> = new Set<VpsErrorCode>([
  'sshMissing',
  'keyscanMissing',
  'invalidHost',
  'invalidArgs',
  'hostUnreachable',
  'hostKeyUnknown',
  'hostKeyMismatch',
  'authFailed',
  'sudoPasswordRequired',
  'sudoMissing',
  'curlMissing',
  // PLQ-584: runner.sh or hive5-core could not be downloaded; runner.sh pairs only after both
  'installerUnavailable',
  'alreadyRunning',
]);

/** the command of `install` can still be shown: its token was not used and has not expired */
export function commandReusable(install: RunnerInstallCommandResponse | null, problem: Problem | null, now = Date.now()): install is RunnerInstallCommandResponse {
  if (!install) return false;
  if (Date.parse(install.pairingToken.expiresAt) - now < 60_000) return false;
  return problem === null || (problem.code !== null && TOKEN_UNTOUCHED.has(problem.code));
}

export function addVpsReducer(state: AddVpsState, event: AddVpsEvent): AddVpsState {
  switch (event.type) {
    case 'connect':
      return state.kind === 'pick' || state.kind === 'problem' ? { kind: 'probing', host: event.host, afterTrust: false } : state;
    case 'probed': {
      if (state.kind !== 'probing') return state;
      const { probe } = event;
      // a key this app or ~/.ssh/known_hosts trusts already was confirmed before; otherwise the
      // person compares and picks one (never trusted automatically)
      if (!probe.trusted && !probe.trustedByUserFile) {
        return state.afterTrust ? { kind: 'problem', problem: { code: 'hostKeyMismatch', message: '', raw: true }, host: state.host, install: null } : { kind: 'confirmKey', host: state.host, probe };
      }
      if (probe.login.state === 'ok') return { kind: 'minting', host: state.host };
      const problem: Problem = probe.login.state === 'failed' ? { code: probe.login.code, message: probe.login.message, raw: true } : { code: 'hostKeyUnknown', message: '', raw: true };
      return { kind: 'problem', problem, host: state.host, install: null };
    }
    case 'confirmKey':
      if (state.kind !== 'confirmKey' || !state.probe.keys.some((k) => k.fingerprint === event.fingerprint)) return state;
      return { kind: 'trusting', host: state.host, probe: state.probe, fingerprint: event.fingerprint };
    case 'trusted':
      return state.kind === 'trusting' ? { kind: 'probing', host: state.host, afterTrust: true } : state;
    case 'wantCommand': {
      if (state.kind === 'pick') return { kind: 'minting', host: null };
      if (state.kind === 'problem') return commandReusable(state.install, state.problem) ? { kind: 'command', install: state.install, reason: state.problem } : { kind: 'minting', host: null };
      // a new command (the old one expired or was used)
      if (state.kind === 'command') return { kind: 'minting', host: null };
      return state;
    }
    case 'minted':
      if (state.kind !== 'minting') return state;
      return state.host === null
        ? { kind: 'command', install: event.install, reason: null }
        : { kind: 'installing', host: state.host, installId: event.installId, install: event.install, step: null, lines: [], cancelling: false };
    case 'installEvent': {
      if (state.kind !== 'installing' || event.event.installId !== state.installId) return state;
      const e = event.event;
      if (e.type === 'step') return { ...state, step: e.step };
      return { ...state, lines: [...state.lines, e.text].slice(-LOG_LINES) };
    }
    case 'cancel':
      return state.kind === 'installing' ? { ...state, cancelling: true } : state;
    case 'installed':
      return state.kind === 'installing' ? { kind: 'waiting', install: state.install } : state;
    case 'commandRun':
      return state.kind === 'command' ? { kind: 'waiting', install: state.install } : state;
    case 'failed': {
      const host = state.kind === 'probing' || state.kind === 'confirmKey' || state.kind === 'trusting' || state.kind === 'installing' ? state.host : state.kind === 'minting' ? state.host : null;
      const install = state.kind === 'installing' ? state.install : null;
      return { kind: 'problem', problem: event.problem, host, install };
    }
    case 'back':
      return state.kind === 'installing' || state.kind === 'minting' || state.kind === 'probing' || state.kind === 'trusting' ? state : { kind: 'pick' };
    default:
      return state;
  }
}

/** the steps of a runner install (`server` and `publish` belong to the server install, PLQ-588) */
export type RunnerInstallStep = Exclude<VpsInstallStep, 'server' | 'publish'>;

/** the steps shown while installing (Tailscale only when a key goes along) */
export function installSteps(withTailscale: boolean): RunnerInstallStep[] {
  return withTailscale ? ['connect', 'check', 'download', 'tailscale', 'runner', 'done'] : ['connect', 'check', 'download', 'runner', 'done'];
}

/** done / current / pending of one step, given the step the installer reported last */
export function stepState(steps: readonly VpsInstallStep[], step: VpsInstallStep, current: VpsInstallStep | null): 'done' | 'current' | 'pending' {
  if (current === null) return 'pending';
  const i = steps.indexOf(step);
  const c = steps.indexOf(current);
  if (current === 'done') return 'done';
  return i < c ? 'done' : i === c ? 'current' : 'pending';
}

// ---- picking the machine -----------------------------------------------------------------------

/** a machine to install on: from this computer's tailnet or the org's Tailscale integration */
export interface VpsCandidate {
  key: string;
  name: string;
  /** what goes into the SSH address (MagicDNS name or tailnet address) */
  host: string;
  os: string | null;
  online: boolean | null;
  tags: string[];
}

const trimDot = (s: string) => s.replace(/\.$/, '');

/** machines of the tailnet, local client first, without duplicates (by SSH host) */
export function vpsCandidates(local: readonly TailscalePeer[] | null | undefined, server: readonly TailscaleDevice[] | null | undefined): VpsCandidate[] {
  const out: VpsCandidate[] = [];
  const seen = new Set<string>();
  const add = (c: VpsCandidate) => {
    const k = c.host.toLowerCase();
    if (!c.host || seen.has(k)) return;
    seen.add(k);
    out.push(c);
  };
  for (const p of local ?? []) {
    add({ key: `local:${p.dnsName ?? p.name}`, name: p.name, host: p.dnsName ? trimDot(p.dnsName) : (p.ips[0] ?? ''), os: p.os || null, online: p.online, tags: p.tags });
  }
  for (const d of server ?? []) {
    add({ key: `server:${d.id}`, name: d.name, host: d.magicDnsName ? trimDot(d.magicDnsName) : (d.addresses[0] ?? ''), os: d.os, online: d.online, tags: d.tags });
  }
  // Linux machines first (the runner installs only there), then online ones, then by name
  const rank = (c: VpsCandidate) => (c.os?.toLowerCase() === 'linux' ? 0 : 1) * 2 + (c.online === false ? 1 : 0);
  return out.sort((a, b) => rank(a) - rank(b) || a.name.localeCompare(b.name));
}

/** the SSH address for a picked machine, keeping a `user@` the person already typed */
export function sshAddressFor(current: string, host: string): string {
  const at = current.indexOf('@');
  return at > 0 ? `${current.slice(0, at + 1)}${host}` : host;
}

/** a device name runner.sh accepts, made from a machine name ('' when nothing is left) */
export function deviceNameFrom(name: string): string {
  const cleaned = name
    .replace(/[^A-Za-z0-9._ -]+/g, '-')
    .replace(/^[ ]+/, '')
    .slice(0, 80)
    .trim();
  return RUNNER_DEVICE_NAME_RE.test(cleaned) ? cleaned : '';
}

export interface PickForm {
  host: string;
  name: string;
  serverUrl: string;
  joinTailnet: boolean;
}

export interface PickErrors {
  host?: 'invalid';
  name?: 'invalid';
  serverUrl?: 'invalid';
}

/** field errors of the first step; `needHost` on the desktop path */
export function validatePick(form: PickForm, needHost: boolean): PickErrors {
  const errors: PickErrors = {};
  if (needHost && !vpsHostSchema.safeParse(form.host.trim()).success) errors.host = 'invalid';
  const name = form.name.trim();
  if (name && !RUNNER_DEVICE_NAME_RE.test(name)) errors.name = 'invalid';
  const url = form.serverUrl.trim().replace(/\/+$/, '');
  if (url && !RUNNER_SERVER_URL_RE.test(url)) errors.serverUrl = 'invalid';
  return errors;
}

/**
 * `POST /api/runners/install-command` body from the form. PLQ-580 (D60 c1): the admin adds the
 * server as their own device, so it takes their `my-device` runs (`useAsMyDevice`); without it the
 * device got only runs assigned to it by id and the person saw "You have no device".
 */
export function installCommandBody(form: PickForm, allowTailnet: boolean): RunnerInstallCommandBody {
  const name = form.name.trim();
  const serverUrl = form.serverUrl.trim().replace(/\/+$/, '');
  return {
    useAsMyDevice: true,
    ...(name ? { name } : {}),
    ...(serverUrl ? { serverUrl } : {}),
    ...(allowTailnet && form.joinTailnet ? { tailscale: {} } : {}),
  };
}

/** the device the install's one-time token created, once the server says so */
export function pairedDevice(token: RunnerPairingTokenInfo | null | undefined, devices: readonly Device[] | null | undefined): Device | null {
  if (!token?.deviceId) return null;
  return (devices ?? []).find((d) => d.id === token.deviceId) ?? null;
}

/**
 * PLQ-580: why the one-time token of `install` can no longer pair a device, or null while it can
 * (or it already paired one: then the device is the next thing to wait for). From the server's
 * view of the token when there is one, else from its expiry.
 */
export function tokenProblem(install: RunnerInstallCommandResponse, token: RunnerPairingTokenInfo | null | undefined, now = Date.now()): 'expired' | 'used' | 'revoked' | null {
  if (token?.deviceId) return null;
  if (token?.status === 'used' || token?.status === 'revoked' || token?.status === 'expired') return token.status;
  return Date.parse(install.pairingToken.expiresAt) <= now ? 'expired' : null;
}
