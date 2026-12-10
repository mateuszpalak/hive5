import { useEffect, useRef, type Dispatch, type ReactNode } from 'react';
import { Circle, CircleCheck } from 'lucide-react';
import type { RunnerInstallCommandResponse } from '@hive/contracts';
import { commandErrorMessage, platform, vpsErrorCode } from '@/shell';
import { Badge, Button, cn, Spinner } from '@/ui';
import { installSteps, stepState, type AddVpsEvent, type AddVpsState, type Problem } from './add-vps';
import { vpsMessages } from './vps.messages';

const { t, rich } = vpsMessages;

export function toProblem(err: unknown): Problem {
  return { code: vpsErrorCode(err) ?? null, message: err instanceof Error ? err.message : String(err) };
}

export function problemText(p: Problem): string {
  if (p.code === 'hostKeyMismatch' && !p.message) return t('problem.hostKeyChanged');
  return p.raw && p.code ? commandErrorMessage({ kind: 'Vps', code: p.code, message: p.message }) : p.message;
}

export const newInstallId = () => (typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `i${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`);

export interface SshInstallOptions {
  mint: (ssh: boolean) => Promise<RunnerInstallCommandResponse>;
  installDeps?: boolean;
}

export function useSshInstall(state: AddVpsState, dispatch: Dispatch<AddVpsEvent>, { mint, installDeps = false }: SshInstallOptions): () => void {
  const mintRef = useRef(mint);
  useEffect(() => {
    mintRef.current = mint;
  });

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

export function StatusLine({ text }: { text: string }) {
  return (
    <p className="flex items-center gap-2 text-sm text-muted" role="status">
      <Spinner className="size-4" />
      {text}
    </p>
  );
}

export interface SshStepOptions {
  dispatch: Dispatch<AddVpsEvent>;
  cancelInstall: () => void;
  canRetry: boolean;
  size?: 'sm';
  retryIcon?: ReactNode;
  commandMintingText?: string;
}

export function sshStepView(state: AddVpsState, { dispatch, cancelInstall, canRetry, size, retryIcon, commandMintingText }: SshStepOptions): { body: ReactNode; actions: ReactNode } | null {
  const back = (
    <Button size={size} variant="ghost" onClick={() => dispatch({ type: 'back' })}>
      {t('back')}
    </Button>
  );
  switch (state.kind) {
    case 'probing':
      return { body: <StatusLine text={t(state.afterTrust ? 'probe.login' : 'probe.scanning', { host: state.host })} />, actions: null };
    case 'trusting':
      return { body: <StatusLine text={t('key.trusting')} />, actions: null };
    case 'minting':
      return { body: <StatusLine text={state.host === null && commandMintingText ? commandMintingText : t('mint.working')} />, actions: null };
    case 'confirmKey':
      return { body: <HostKeyChoice state={state} dispatch={dispatch} />, actions: back };
    case 'installing':
      return {
        body: <InstallProgress state={state} />,
        actions: (
          <Button size={size} variant="outline" loading={state.cancelling} onClick={cancelInstall}>
            {t('install.cancel')}
          </Button>
        ),
      };
    case 'problem': {
      const host = state.host;
      return {
        body: <ProblemBox problem={state.problem} />,
        actions: (
          <>
            {back}
            {host && canRetry && (
              <Button size={size} variant="outline" icon={retryIcon} onClick={() => dispatch({ type: 'connect', host })}>
                {t('retry')}
              </Button>
            )}
            <Button size={size} variant="primary" onClick={() => dispatch({ type: 'wantCommand' })}>
              {t('problem.showCommand')}
            </Button>
          </>
        ),
      };
    }
    default:
      return null;
  }
}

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
