import type { VpsInstallEvent, VpsInstallStep, VpsProbe } from '@/platform';
import type { SshProblem } from './ssh-setup-token';

/**
 * PLQ-588 (part of PLQ-581, D64): the state machine of "Set up on your own server (VPS)" over SSH
 * in the desktop app's first run. Pure, so the flow is tested without the UI:
 *
 *   form → probing → confirmKey (the person picks the fingerprint they compared; never automatic)
 *        → trusting → probing (login check) → installing (`server.sh` over SSH, live progress)
 *        → reading (the setup token over SSH, PLQ-585; never shown) → waiting (until the new
 *        server answers at its address from this computer) → the app connects to it
 *
 * A host whose key this app or `~/.ssh/known_hosts` already trusts skips the confirmation. Any
 * failure goes to `problem`, whose way out is the one command in a terminal (D64 e1: no sudo
 * passwords) or another try.
 */

export interface VpsSshPlan {
  /** `[user@]host[:port]` */
  host: string;
  /** the server's own https address; null: publish it on the tailnet (`tailscale serve`) */
  publicUrl: string | null;
  /** `server.sh --install-docker`, only when ticked (D64 d1) */
  installDocker: boolean;
}

export type VpsSshState =
  | { kind: 'form' }
  | { kind: 'probing'; plan: VpsSshPlan; afterTrust: boolean }
  | { kind: 'confirmKey'; plan: VpsSshPlan; probe: VpsProbe }
  | { kind: 'trusting'; plan: VpsSshPlan; probe: VpsProbe; fingerprint: string }
  | { kind: 'installing'; plan: VpsSshPlan; installId: string; step: VpsInstallStep | null; lines: string[]; cancelling: boolean }
  | { kind: 'reading'; plan: VpsSshPlan; serverUrl: string }
  /** `token`: the setup token read over SSH (memory only, for the admin form); null: none to read */
  | { kind: 'waiting'; plan: VpsSshPlan; serverUrl: string; token: string | null; attempt: number }
  | { kind: 'problem'; plan: VpsSshPlan; problem: SshProblem };

export type VpsSshEvent =
  | { type: 'connect'; plan: VpsSshPlan }
  | { type: 'probed'; probe: VpsProbe; installId: string }
  | { type: 'confirmKey'; fingerprint: string }
  | { type: 'trusted' }
  | { type: 'installEvent'; event: VpsInstallEvent }
  | { type: 'installed'; serverUrl: string }
  | { type: 'tokenRead'; token: string | null }
  | { type: 'attempt' }
  | { type: 'failed'; problem: SshProblem }
  | { type: 'cancel' }
  | { type: 'back' };

/** lines of installer output kept for the log view */
const MAX_LINES = 200;

export function vpsSshReducer(state: VpsSshState, event: VpsSshEvent): VpsSshState {
  switch (event.type) {
    case 'connect':
      return state.kind === 'form' || state.kind === 'problem' ? { kind: 'probing', plan: event.plan, afterTrust: false } : state;
    case 'probed': {
      if (state.kind !== 'probing') return state;
      const { probe } = event;
      const { plan } = state;
      if (!probe.trusted && !probe.trustedByUserFile) {
        // after trusting a key the host must offer it: anything else is a changed key
        return state.afterTrust ? { kind: 'problem', plan, problem: { code: 'hostKeyMismatch', message: '', raw: true } } : { kind: 'confirmKey', plan, probe };
      }
      if (probe.login.state === 'ok') return { kind: 'installing', plan, installId: event.installId, step: null, lines: [], cancelling: false };
      const problem: SshProblem = probe.login.state === 'failed' ? { code: probe.login.code, message: probe.login.message, raw: true } : { code: 'hostKeyUnknown', message: '', raw: true };
      return { kind: 'problem', plan, problem };
    }
    case 'confirmKey':
      if (state.kind !== 'confirmKey' || !state.probe.keys.some((k) => k.fingerprint === event.fingerprint)) return state;
      return { kind: 'trusting', plan: state.plan, probe: state.probe, fingerprint: event.fingerprint };
    case 'trusted':
      return state.kind === 'trusting' ? { kind: 'probing', plan: state.plan, afterTrust: true } : state;
    case 'installEvent': {
      if (state.kind !== 'installing' || event.event.installId !== state.installId) return state;
      if (event.event.type === 'step') return { ...state, step: event.event.step };
      // the installer's own status lines (`hive5-desktop: url:...`) are not output for people
      if (event.event.text.startsWith('hive5-desktop: ')) return state;
      return { ...state, lines: [...state.lines, event.event.text].slice(-MAX_LINES) };
    }
    case 'installed':
      return state.kind === 'installing' ? { kind: 'reading', plan: state.plan, serverUrl: event.serverUrl } : state;
    case 'tokenRead':
      return state.kind === 'reading' ? { kind: 'waiting', plan: state.plan, serverUrl: state.serverUrl, token: event.token, attempt: 1 } : state;
    case 'attempt':
      return state.kind === 'waiting' ? { ...state, attempt: state.attempt + 1 } : state;
    case 'failed':
      return state.kind === 'form' ? state : { kind: 'problem', plan: state.plan, problem: event.problem };
    case 'cancel':
      if (state.kind === 'installing') return { ...state, cancelling: true };
      // the server is installed: running the install again is safe and comes back here
      if (state.kind === 'waiting') return { kind: 'form' };
      return state;
    case 'back':
      return vpsSshBusy(state) ? state : { kind: 'form' };
  }
}

/** a step is running: going back would leave it running */
export function vpsSshBusy(state: VpsSshState): boolean {
  return state.kind === 'probing' || state.kind === 'trusting' || state.kind === 'installing' || state.kind === 'reading';
}

/** the steps of a server install (`download` and `runner` belong to a runner install) */
export type ServerInstallStep = Exclude<VpsInstallStep, 'download' | 'runner'>;

/** the steps shown while installing (Tailscale and publishing only for a tailnet address) */
export function serverInstallSteps(tailnet: boolean): ServerInstallStep[] {
  return tailnet ? ['connect', 'check', 'tailscale', 'server', 'publish', 'done'] : ['connect', 'check', 'server', 'done'];
}

/** done / current / pending of one step, given the step the installer reported last */
export function serverStepState(steps: readonly VpsInstallStep[], step: VpsInstallStep, current: VpsInstallStep | null): 'done' | 'current' | 'pending' {
  if (current === null) return 'pending';
  if (current === 'done') return 'done';
  const i = steps.indexOf(step);
  const c = steps.indexOf(current);
  return i < c ? 'done' : i === c ? 'current' : 'pending';
}

/** `https://host[:port]` without a path, as the desktop accepts for the server's own address */
export function normalizePublicUrl(raw: string): string | null {
  const value = raw.trim();
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || !url.hostname || url.username || url.password || url.search || url.hash || (url.pathname !== '/' && url.pathname !== '')) return null;
  return url.origin;
}
