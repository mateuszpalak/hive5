import { useEffect, useRef, type Dispatch } from 'react';
import { Circle, CircleCheck } from 'lucide-react';
import type { RunnerInstallCommandResponse } from '@hive/contracts';
import { commandErrorMessage, platform, vpsErrorCode } from '@/shell';
import { Badge, Button, cn, Spinner } from '@/ui';
import { installSteps, stepState, type AddVpsEvent, type AddVpsState, type Problem } from './add-vps';
import { vpsMessages } from './vps.messages';

const { t, rich } = vpsMessages;

/**
 * The SSH install path of "Add server (VPS)" (PLQ-533, PLQ-534), shared with "this host as a
 * runner" on the desktop (PLQ-584): the effects that drive `addVpsReducer` through
 * probe → confirm the host key → login check → mint the one-time token → install, and the views
 * of the host key choice and the install progress. The token goes from the server's reply
 * straight to `platform.vps.installRunner` (ssh's stdin, never an argv or the screen).
 */

export function toProblem(err: unknown): Problem {
  return { code: vpsErrorCode(err) ?? null, message: err instanceof Error ? err.message : String(err) };
}

export function problemText(p: Problem): string {
  if (p.code === 'hostKeyMismatch' && !p.message) return t('problem.hostKeyChanged');
  // a login check reports a code and ssh's detail; a rejected call already has a translated message
  return p.raw && p.code ? commandErrorMessage({ kind: 'Vps', code: p.code, message: p.message }) : p.message;
}

export const newInstallId = () => (typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `i${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`);

export interface SshInstallOptions {
  /** mint the one-time install command; `ssh`: it goes to the SSH install (else it is shown) */
  mint: (ssh: boolean) => Promise<RunnerInstallCommandResponse>;
  /** runner.sh `--install-deps` (git, bubblewrap, Claude Code) */
  installDeps?: boolean;
}

/** Runs the side effects of the SSH flow for `state`; returns the cancel action of a running install. */
export function useSshInstall(state: AddVpsState, dispatch: Dispatch<AddVpsEvent>, { mint, installDeps = false }: SshInstallOptions): () => void {
  // the latest mint (it reads the form when minting starts), without restarting the effects
  const mintRef = useRef(mint);
  useEffect(() => {
    mintRef.current = mint;
  });

  // probe (host keys, then the login check after trusting one)
  useEffect(() => {
    if (state.kind !== 'probing') return;
    let live = true;
    platform.vps.probe(state.host).then(
      (probe) => live && dispatch({ type: 'probed', probe }),
      (err: unknown) => live && dispatch({ type: 'failed', problem: toProblem(err) }),
    );
    return () => {
      live = false;
    };
  }, [state, dispatch]);

  // trust exactly the key the person picked
  useEffect(() => {
    if (state.kind !== 'trusting') return;
    let live = true;
    platform.vps.trustHost(state.host, state.fingerprint).then(
      () => live && dispatch({ type: 'trusted' }),
      (err: unknown) => live && dispatch({ type: 'failed', problem: toProblem(err) }),
    );
    return () => {
      live = false;
    };
  }, [state, dispatch]);

  // the one-time install command (token + optional auth key), shown or used once
  useEffect(() => {
    if (state.kind !== 'minting') return;
    let live = true;
    mintRef.current(state.host !== null).then(
      (res) => live && dispatch({ type: 'minted', install: res, installId: newInstallId() }),
      (err: unknown) => live && dispatch({ type: 'failed', problem: { code: null, message: err instanceof Error ? err.message : String(err) } }),
    );
    return () => {
      live = false;
    };
  }, [state, dispatch]);

  // the SSH install: subscribe to progress first, then run; once per install id
  const installId = state.kind === 'installing' ? state.installId : null;
  const installHost = state.kind === 'installing' ? state.host : null;
  const installArgs = state.kind === 'installing' ? state.install.args : null;
  useEffect(() => {
    if (!installId || !installHost || !installArgs) return;
    let off: (() => void) | null = null;
    let live = true;
    void (async () => {
      const unlisten = await platform.vps.onInstallEvent((event) => dispatch({ type: 'installEvent', event }));
      if (!live) return unlisten();
      off = unlisten;
      try {
        await platform.vps.installRunner(installHost, installId, installDeps ? { ...installArgs, installDeps: true } : installArgs);
        if (live) dispatch({ type: 'installed' });
      } catch (err) {
        if (live) dispatch({ type: 'failed', problem: toProblem(err) });
      }
    })();
    return () => {
      live = false;
      off?.();
    };
  }, [installId, installHost, installArgs, installDeps, dispatch]);

  return () => {
    if (state.kind !== 'installing') return;
    dispatch({ type: 'cancel' });
    void platform.vps.cancelInstall(state.installId).catch(() => undefined);
  };
}

/** Compare and pick the host key (never trusted automatically). */
export function HostKeyChoice({ state, dispatch }: { state: Extract<AddVpsState, { kind: 'confirmKey' }>; dispatch: Dispatch<AddVpsEvent> }) {
  return (
    <div className="space-y-3 text-sm">
      <p className="font-medium">{t('key.title')}</p>
      <p className="text-muted">{rich('key.body', { command: <code className="font-mono text-xs">ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub</code> })}</p>
      {state.probe.keyChanged && (
        <div className="space-y-1 rounded-lg border border-danger/30 bg-danger/5 p-3" role="alert">
          <Badge tone="danger">{t('key.changed')}</Badge>
          <p className="text-xs text-muted">{t('key.changedBody')}</p>
        </div>
      )}
      <ul className="divide-y divide-border rounded-lg border border-border">
        {state.probe.keys.map((k) => (
          <li key={k.fingerprint} className="flex flex-wrap items-center gap-2 px-3 py-2">
            <span className="min-w-0 flex-1">
              <span className="block text-xs text-muted">{k.keyType}</span>
              <code className="block font-mono text-xs break-all">{k.fingerprint}</code>
            </span>
            <Button size="sm" variant="outline" onClick={() => dispatch({ type: 'confirmKey', fingerprint: k.fingerprint })}>
              {t('key.trust')}
            </Button>
          </li>
        ))}
      </ul>
    </div>
  );
}

/** The install steps with live state and the tail of the installer's output. */
export function InstallProgress({ state }: { state: Extract<AddVpsState, { kind: 'installing' }> }) {
  const steps = installSteps(Boolean(state.install.args.tailscaleAuthKey));
  return (
    <div className="space-y-3 text-sm">
      <p className="font-medium">{t('install.title')}</p>
      <ol className="space-y-1.5" aria-label={t('install.title')}>
        {steps.map((s) => {
          const st = stepState(steps, s, state.step);
          return (
            <li key={s} className="flex items-center gap-2" data-step={s} data-state={st}>
              {st === 'done' ? <CircleCheck aria-hidden className="size-4 text-success" /> : st === 'current' ? <Spinner className="size-4" /> : <Circle aria-hidden className="size-4 text-subtle" />}
              <span className={cn(st === 'pending' && 'text-muted')}>{t(`step.${s}`)}</span>
              <span className="sr-only">{t(st === 'done' ? 'step.stateDone' : st === 'current' ? 'step.stateCurrent' : 'step.statePending')}</span>
            </li>
          );
        })}
      </ol>
      {state.lines.length > 0 && <LogTail lines={state.lines} />}
    </div>
  );
}

function LogTail({ lines }: { lines: string[] }) {
  return (
    <div className="space-y-1">
      <p className="text-xs font-medium text-muted">{t('install.log')}</p>
      <pre className="max-h-48 overflow-auto rounded-lg border border-border bg-surface-2 p-2 font-mono text-xs break-all whitespace-pre-wrap" aria-live="polite">
        {lines.slice(-12).join('\n')}
      </pre>
    </div>
  );
}

/**
 * Why the install stopped, and whether the command can still be run by hand (PLQ-584: not while
 * hive5.run does not serve the installer, the command downloads the same files).
 */
export function ProblemBox({ problem }: { problem: Problem }) {
  return (
    <div className="space-y-3 text-sm">
      <div className="space-y-1 rounded-lg border border-danger/30 bg-danger/5 p-3" role="alert">
        <p className="font-medium text-danger">{t('problem.title')}</p>
        <p className="break-words text-fg">{problemText(problem)}</p>
      </div>
      {problem.code === 'installerUnavailable' ? <p className="text-muted">{t('problem.unavailable')}</p> : problem.code !== 'cancelled' && <p className="text-muted">{t('problem.fallback')}</p>}
    </div>
  );
}

/**
 * The SSH address of the host behind `serverUrl` (PLQ-584: "this host as a runner" is the
 * server's own host): its host name without the web port (SSH uses its own, 22 by default). Empty
 * for a loopback address: that server runs on this computer, which pairs itself instead.
 */
export function sshHostFromServerUrl(serverUrl: string | null | undefined): string {
  if (!serverUrl) return '';
  let host: string;
  try {
    host = new URL(serverUrl).hostname;
  } catch {
    return '';
  }
  const bare = host.replace(/^\[|\]$/g, '').toLowerCase();
  if (bare === 'localhost' || bare.endsWith('.localhost') || bare === '::1' || /^127\./.test(bare) || bare === '0.0.0.0') return '';
  return host;
}
