import { useEffect, useReducer, useState } from 'react';
import { Circle, CircleCheck, Cloud, Globe, TerminalSquare } from 'lucide-react';
import { commandErrorMessage, normalizeServerUrl, platform, vpsErrorCode, vpsHostSchema, type VpsErrorCode } from '@/platform';
import { Badge, Button, cn, Field, Input, Spinner, Switch } from '@/ui';
import { firstRunMessages } from './messages';
import { clearPendingSetupToken, savePendingSetupToken } from './setup-token';
import { SshHostKeyChoice } from './SshHostKeyChoice';
import type { SshProblem } from './ssh-setup-token';
import { StepHeader } from './StepHeader';
import { normalizePublicUrl, serverInstallSteps, serverStepState, vpsSshBusy, vpsSshReducer, type VpsSshPlan, type VpsSshState } from './vps-ssh-install';

const { t } = firstRunMessages;

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));
const newInstallId = () => (typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `s${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`);

function toProblem(err: unknown): SshProblem {
  return { code: vpsErrorCode(err) ?? null, message: err instanceof Error ? err.message : String(err) };
}

/** problems where SSH itself cannot do it (D64 e1): the one command in a terminal is the way out */
const TERMINAL_FIRST: readonly (VpsErrorCode | null)[] = ['sudoPasswordRequired', 'sudoMissing', 'authFailed'];

function problemText(p: SshProblem): string {
  if (p.code === 'hostKeyMismatch' && !p.message) return t('ssh.keyChangedAfterTrust');
  if (p.code === 'sudoPasswordRequired') return t('vpsSsh.sudoPassword');
  // a login check reports a code and ssh's detail; a rejected call already has a translated message
  return p.raw && p.code ? commandErrorMessage({ kind: 'Vps', code: p.code, message: p.message }) : p.message;
}

type Reach = 'tailscale' | 'url';

/**
 * PLQ-588 (part of PLQ-581, D64): "Set up on your own server (VPS)" over SSH in the desktop app.
 * The person names the server (SSH host), how this computer will reach it (Tailscale or their own
 * HTTPS address) and whether Docker may be installed. The app confirms the host key with them,
 * installs the server with its own `server.sh` (`platform.vps.installServer`), reads the setup
 * token over SSH (never shown: it goes to the admin form for this server only), waits until the
 * server answers at its address and connects the app to it. The sign-in page then asks for the
 * first admin with the token filled in, and the next screen offers this host as a runner over SSH.
 * When SSH cannot do it (no key login, sudo with a password) `onTerminal` shows the one command.
 */
export function VpsSshInstall({ onBack, onConnected, onTerminal, pollMs }: { onBack: () => void; onConnected: () => void; onTerminal: () => void; pollMs: number }) {
  const { t } = firstRunMessages.useT();
  const [state, dispatch] = useReducer(vpsSshReducer, { kind: 'form' });
  const [host, setHost] = useState('');
  const [reach, setReach] = useState<Reach>('tailscale');
  const [publicUrl, setPublicUrl] = useState('');
  const [installDocker, setInstallDocker] = useState(false);
  const [touched, setTouched] = useState(false);
  const [inTailnet, setInTailnet] = useState<boolean | null>(null);

  const hostOk = vpsHostSchema.safeParse(host.trim()).success;
  const url = reach === 'url' ? normalizePublicUrl(publicUrl) : null;
  const urlOk = reach === 'tailscale' || url !== null;

  // is this computer in a tailnet? (only a hint: the server's own check is the one that counts)
  useEffect(() => {
    let live = true;
    platform.vps.tailscaleStatus().then(
      (s) => live && setInTailnet(s.loggedIn),
      () => live && setInTailnet(null),
    );
    return () => {
      live = false;
    };
  }, []);

  useEffect(() => {
    if (state.kind !== 'probing') return;
    let live = true;
    platform.vps.probe(state.plan.host).then(
      (probe) => live && dispatch({ type: 'probed', probe, installId: newInstallId() }),
      (err: unknown) => live && dispatch({ type: 'failed', problem: toProblem(err) }),
    );
    return () => {
      live = false;
    };
  }, [state]);

  useEffect(() => {
    if (state.kind !== 'trusting') return;
    let live = true;
    platform.vps.trustHost(state.plan.host, state.fingerprint).then(
      () => live && dispatch({ type: 'trusted' }),
      (err: unknown) => live && dispatch({ type: 'failed', problem: toProblem(err) }),
    );
    return () => {
      live = false;
    };
  }, [state]);

  // the install: subscribe to progress first, then run; once per install id
  const installId = state.kind === 'installing' ? state.installId : null;
  const installPlan = state.kind === 'installing' ? state.plan : null;
  useEffect(() => {
    if (!installId || !installPlan) return;
    let off: (() => void) | null = null;
    let live = true;
    void (async () => {
      const unlisten = await platform.vps.onInstallEvent((event) => dispatch({ type: 'installEvent', event }));
      if (!live) return unlisten();
      off = unlisten;
      try {
        const done = await platform.vps.installServer(installPlan.host, installId, {
          ...(installPlan.publicUrl ? { publicUrl: installPlan.publicUrl } : {}),
          installDocker: installPlan.installDocker,
        });
        if (live) dispatch({ type: 'installed', serverUrl: done.serverUrl });
      } catch (err) {
        if (live) dispatch({ type: 'failed', problem: toProblem(err) });
      }
    })();
    return () => {
      live = false;
      off?.();
    };
    // the plan object is fixed for one install id
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [installId]);

  // the setup token over SSH (PLQ-585); none when the server already has its admin, or on any
  // failure (the admin form can still read it over SSH or take the setup link)
  const readHost = state.kind === 'reading' ? state.plan.host : null;
  useEffect(() => {
    if (!readHost) return;
    let live = true;
    platform.vps.readSetupToken(readHost).then(
      (token) => live && dispatch({ type: 'tokenRead', token }),
      () => live && dispatch({ type: 'tokenRead', token: null }),
    );
    return () => {
      live = false;
    };
  }, [readHost]);

  // wait until the server answers at its address from this computer, then connect to it
  const waitUrl = state.kind === 'waiting' ? state.serverUrl : null;
  useEffect(() => {
    if (state.kind !== 'waiting' || !waitUrl) return;
    const { token, plan } = state;
    let live = true;
    void (async () => {
      let normalized: string;
      try {
        normalized = normalizeServerUrl(waitUrl);
      } catch (err) {
        if (live) dispatch({ type: 'failed', problem: toProblem(err) });
        return;
      }
      while (live) {
        try {
          await platform.probeServer(normalized);
          break;
        } catch {
          await sleep(pollMs);
          if (live) dispatch({ type: 'attempt' });
        }
      }
      if (!live) return;
      if (token) savePendingSetupToken(normalized, token, 'ssh', plan.host);
      else clearPendingSetupToken();
      try {
        await platform.setServerUrl(normalized);
        if (live) onConnected();
      } catch (err) {
        if (live) dispatch({ type: 'failed', problem: toProblem(err) });
      }
    })();
    return () => {
      live = false;
    };
    // runs once per address; `attempt` updates must not restart it
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [waitUrl]);

  const submit = (e: React.FormEvent) => {
    e.preventDefault();
    setTouched(true);
    if (!hostOk || !urlOk) return;
    const plan: VpsSshPlan = { host: host.trim(), publicUrl: url, installDocker };
    dispatch({ type: 'connect', plan });
  };

  const cancelInstall = () => {
    if (state.kind !== 'installing') return;
    dispatch({ type: 'cancel' });
    void platform.vps.cancelInstall(state.installId).catch(() => undefined);
  };

  const busy = vpsSshBusy(state);
  const header = <StepHeader title={t('vps.title')} onBack={onBack} disabled={busy || state.kind === 'waiting'} />;

  if (state.kind === 'form') {
    return (
      <form onSubmit={submit} className="space-y-5" noValidate>
        {header}
        <p className="text-sm text-muted">{t('vpsSsh.intro')}</p>
        <Field label={t('vpsSsh.host')} help={t('vpsSsh.hostHelp')} error={touched && !hostOk ? t('vpsSsh.hostInvalid') : undefined}>
          {(p) => (
            <Input
              {...p}
              value={host}
              onChange={(e) => setHost(e.target.value)}
              placeholder="root@203.0.113.10"
              autoComplete="off"
              spellCheck={false}
              autoCapitalize="off"
              className="font-mono"
              data-testid="vps-ssh-host"
            />
          )}
        </Field>
        <fieldset className="space-y-2">
          <legend className="mb-2 text-sm font-medium">{t('vpsSsh.reach')}</legend>
          <div role="radiogroup" aria-label={t('vpsSsh.reach')} className="grid gap-2 sm:grid-cols-2">
            <ReachOption icon={<Cloud />} selected={reach === 'tailscale'} title={t('vpsSsh.reachTailscale')} body={t('vpsSsh.reachTailscaleBody')} onSelect={() => setReach('tailscale')} />
            <ReachOption icon={<Globe />} selected={reach === 'url'} title={t('vpsSsh.reachUrl')} body={t('vpsSsh.reachUrlBody')} onSelect={() => setReach('url')} />
          </div>
          {reach === 'tailscale' && inTailnet === false && <p className="text-xs text-muted">{t('vpsSsh.notInTailnet')}</p>}
        </fieldset>
        {reach === 'url' && (
          <Field label={t('vpsSsh.url')} help={t('vpsSsh.urlHelp')} error={touched && !urlOk ? t('vpsSsh.urlInvalid') : undefined}>
            {(p) => (
              <Input
                {...p}
                value={publicUrl}
                onChange={(e) => setPublicUrl(e.target.value)}
                placeholder="https://hive.example.com"
                inputMode="url"
                autoComplete="off"
                spellCheck={false}
                autoCapitalize="off"
                data-testid="vps-ssh-url"
              />
            )}
          </Field>
        )}
        <div className="flex items-start gap-3">
          <div className="min-w-0 flex-1">
            <p className="text-sm font-medium">{t('vpsSsh.docker')}</p>
            <p className="text-xs text-muted">{t('vpsSsh.dockerHelp')}</p>
          </div>
          <Switch checked={installDocker} onChange={setInstallDocker} label={t('vpsSsh.docker')} />
        </div>
        <p className="text-xs text-muted">{t('vpsSsh.requirements')}</p>
        <div className="space-y-2">
          <Button type="submit" variant="primary" size="lg" className="w-full" disabled={touched && (!hostOk || !urlOk)}>
            {t('vpsSsh.install')}
          </Button>
          <Button variant="ghost" className="w-full" icon={<TerminalSquare className="size-4" />} onClick={onTerminal}>
            {t('vpsSsh.manual')}
          </Button>
        </div>
      </form>
    );
  }

  let body: React.ReactNode;
  if (state.kind === 'confirmKey') {
    body = (
      <div className="space-y-3">
        <SshHostKeyChoice probe={state.probe} onTrust={(fingerprint) => dispatch({ type: 'confirmKey', fingerprint })} />
        <Button variant="ghost" onClick={() => dispatch({ type: 'back' })}>
          {t('back')}
        </Button>
      </div>
    );
  } else if (state.kind === 'installing') {
    body = <InstallView state={state} onCancel={cancelInstall} />;
  } else if (state.kind === 'waiting') {
    body = (
      <div className="space-y-3 text-sm">
        <p aria-live="polite" className="flex items-start gap-2 text-muted">
          <Spinner className="mt-0.5 size-4 shrink-0 text-accent" />
          <span className="min-w-0 break-words">
            {t('vpsSsh.waiting', { url: state.serverUrl })} {state.attempt > 1 && <span className="tabular-nums">({t('vps.attempt', { count: state.attempt })})</span>}
          </span>
        </p>
        <p className="text-xs text-muted">{state.plan.publicUrl ? t('vpsSsh.waitingUrl') : t('vpsSsh.waitingTailscale')}</p>
        <Button variant="outline" className="w-full" onClick={() => dispatch({ type: 'cancel' })}>
          {t('cancel')}
        </Button>
      </div>
    );
  } else if (state.kind === 'problem') {
    const terminalFirst = TERMINAL_FIRST.includes(state.problem.code);
    const plan = state.plan;
    body = (
      <div className="space-y-4 text-sm">
        <div className="space-y-2" role="alert">
          <Badge tone="danger">{t('vpsSsh.problem')}</Badge>
          <p className="break-words">{problemText(state.problem)}</p>
          {!terminalFirst && state.problem.code !== 'cancelled' && <p className="text-muted">{t('vpsSsh.fallback')}</p>}
        </div>
        <div className="flex flex-wrap gap-2">
          <Button variant={terminalFirst ? 'primary' : 'outline'} icon={<TerminalSquare className="size-4" />} onClick={onTerminal}>
            {t('vpsSsh.terminal')}
          </Button>
          <Button variant={terminalFirst ? 'outline' : 'primary'} onClick={() => dispatch({ type: 'connect', plan })}>
            {t('vpsSsh.retry')}
          </Button>
          <Button variant="ghost" onClick={() => dispatch({ type: 'back' })}>
            {t('vpsSsh.edit')}
          </Button>
        </div>
      </div>
    );
  } else {
    const text =
      state.kind === 'probing'
        ? t(state.afterTrust ? 'vpsSsh.loggingIn' : 'vpsSsh.scanning', { host: state.plan.host })
        : state.kind === 'trusting'
          ? t('vpsSsh.trusting')
          : t('vpsSsh.reading', { host: state.plan.host });
    body = (
      <p className="flex items-center gap-2 text-sm text-muted" role="status">
        <Spinner className="size-4" />
        {text}
      </p>
    );
  }

  return (
    <div className="space-y-5">
      {header}
      {body}
    </div>
  );
}

function ReachOption({ icon, selected, title, body, onSelect }: { icon: React.ReactNode; selected: boolean; title: string; body: string; onSelect: () => void }) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={selected}
      onClick={onSelect}
      className={cn(
        'flex min-h-control-lg w-full items-start gap-3 rounded-xl border bg-surface p-3 text-left transition-colors focus-visible:ring-2 focus-visible:ring-accent focus-visible:outline-none',
        selected ? 'border-accent' : 'border-border hover:bg-surface-2',
      )}
    >
      <span className={cn('mt-0.5 shrink-0 [&>svg]:size-5', selected ? 'text-accent' : 'text-muted')}>{icon}</span>
      <span className="min-w-0 flex-1">
        <span className="block text-sm font-medium text-fg">{title}</span>
        <span className="mt-0.5 block text-xs text-muted">{body}</span>
      </span>
    </button>
  );
}

function InstallView({ state, onCancel }: { state: Extract<VpsSshState, { kind: 'installing' }>; onCancel: () => void }) {
  const { t } = firstRunMessages.useT();
  const steps = serverInstallSteps(state.plan.publicUrl === null);
  return (
    <div className="space-y-3 text-sm">
      <p className="font-medium">{t('vpsSsh.installing', { host: state.plan.host })}</p>
      <ol className="space-y-1.5" aria-label={t('vpsSsh.installing', { host: state.plan.host })}>
        {steps.map((s) => {
          const st = serverStepState(steps, s, state.step);
          return (
            <li key={s} className="flex items-center gap-2" data-step={s} data-state={st}>
              {st === 'done' ? <CircleCheck aria-hidden className="size-4 text-success" /> : st === 'current' ? <Spinner className="size-4" /> : <Circle aria-hidden className="size-4 text-subtle" />}
              <span className={cn(st === 'pending' && 'text-muted')}>{t(`vpsSsh.step.${s}`)}</span>
              <span className="sr-only">{t(st === 'done' ? 'vpsSsh.step.stateDone' : st === 'current' ? 'vpsSsh.step.stateCurrent' : 'vpsSsh.step.statePending')}</span>
            </li>
          );
        })}
      </ol>
      <p className="text-xs text-muted">{t('vpsSsh.firstTime')}</p>
      {state.lines.length > 0 && (
        <div className="space-y-1">
          <p className="text-xs font-medium text-muted">{t('vpsSsh.log')}</p>
          <pre className="max-h-48 overflow-auto rounded-lg border border-border bg-surface-2 p-2 font-mono text-xs break-all whitespace-pre-wrap" aria-live="polite" data-testid="vps-ssh-log">
            {state.lines.slice(-12).join('\n')}
          </pre>
        </div>
      )}
      <Button variant="outline" className="w-full" loading={state.cancelling} onClick={onCancel}>
        {t('vpsSsh.cancel')}
      </Button>
    </div>
  );
}
