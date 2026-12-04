import type { VpsErrorCode, VpsProbe } from '@/platform';

/**
 * PLQ-585 (part of PLQ-581, D64): the state machine of "Read the setup token over SSH" on the
 * first-admin form (desktop only, `platform.vps`). Pure, so the flow is tested without a dialog:
 *
 *   form → probing → confirmKey (the person picks the fingerprint they compared; never automatic)
 *        → trusting → probing (login check) → reading → the token goes into the form
 *
 * A host whose key this app or `~/.ssh/known_hosts` already trusts skips the confirmation. Any
 * failure goes to `problem`; the fallback is the setup link the installer printed, or pasting.
 */

export interface SshProblem {
  /** the `platform.vps` error code; null for another error */
  code: VpsErrorCode | null;
  message: string;
  /** `message` is ssh's detail from a login check, not yet a sentence for people */
  raw?: boolean;
}

export type SshTokenState =
  | { kind: 'form' }
  | { kind: 'probing'; host: string; dir: string; afterTrust: boolean }
  | { kind: 'confirmKey'; host: string; dir: string; probe: VpsProbe }
  | { kind: 'trusting'; host: string; dir: string; probe: VpsProbe; fingerprint: string }
  | { kind: 'reading'; host: string; dir: string }
  | { kind: 'problem'; host: string; dir: string; problem: SshProblem };

export type SshTokenEvent =
  | { type: 'connect'; host: string; dir: string }
  | { type: 'probed'; probe: VpsProbe }
  | { type: 'confirmKey'; fingerprint: string }
  | { type: 'trusted' }
  | { type: 'failed'; problem: SshProblem }
  | { type: 'back' };

export function sshTokenReducer(state: SshTokenState, event: SshTokenEvent): SshTokenState {
  switch (event.type) {
    case 'connect':
      return state.kind === 'form' || state.kind === 'problem' ? { kind: 'probing', host: event.host, dir: event.dir, afterTrust: false } : state;
    case 'probed': {
      if (state.kind !== 'probing') return state;
      const { probe } = event;
      const { host, dir } = state;
      if (!probe.trusted && !probe.trustedByUserFile) {
        // after trusting a key the host must offer it: anything else is a changed key
        return state.afterTrust ? { kind: 'problem', host, dir, problem: { code: 'hostKeyMismatch', message: '', raw: true } } : { kind: 'confirmKey', host, dir, probe };
      }
      if (probe.login.state === 'ok') return { kind: 'reading', host, dir };
      const problem: SshProblem = probe.login.state === 'failed' ? { code: probe.login.code, message: probe.login.message, raw: true } : { code: 'hostKeyUnknown', message: '', raw: true };
      return { kind: 'problem', host, dir, problem };
    }
    case 'confirmKey':
      if (state.kind !== 'confirmKey' || !state.probe.keys.some((k) => k.fingerprint === event.fingerprint)) return state;
      return { kind: 'trusting', host: state.host, dir: state.dir, probe: state.probe, fingerprint: event.fingerprint };
    case 'trusted':
      return state.kind === 'trusting' ? { kind: 'probing', host: state.host, dir: state.dir, afterTrust: true } : state;
    case 'failed':
      return state.kind === 'form' ? state : { kind: 'problem', host: state.host, dir: state.dir, problem: event.problem };
    case 'back':
      return { kind: 'form' };
  }
}

/** a step is running: the dialog cannot be dismissed by accident */
export function sshTokenBusy(state: SshTokenState): boolean {
  return state.kind === 'probing' || state.kind === 'trusting' || state.kind === 'reading';
}

/**
 * The SSH host to suggest for the server the app is connected to: its host name or address,
 * without scheme and port (SSH has its own). Nothing for this computer or an unparsable address.
 */
export function sshHostFromServerUrl(serverUrl: string): string {
  let host: string;
  try {
    host = new URL(serverUrl).hostname;
  } catch {
    return '';
  }
  if (!host || host === 'localhost' || host === '127.0.0.1' || host === '[::1]') return '';
  return host;
}
