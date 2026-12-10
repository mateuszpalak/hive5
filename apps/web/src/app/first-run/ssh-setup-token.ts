import type { VpsErrorCode, VpsProbe } from '@/platform';

export interface SshProblem {
  code: VpsErrorCode | null;
  message: string;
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

export function sshTokenBusy(state: SshTokenState): boolean {
  return state.kind === 'probing' || state.kind === 'trusting' || state.kind === 'reading';
}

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
