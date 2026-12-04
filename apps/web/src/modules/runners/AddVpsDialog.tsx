import { useEffect, useMemo, useReducer, useState } from 'react';
import { Circle, CircleCheck, Copy, Server } from 'lucide-react';
import { commandErrorMessage, formatTime, platform, vpsErrorCode } from '@/shell';
import { Badge, Button, cn, Dialog, Disclosure, Field, Input, Spinner, Switch, toast } from '@/ui';
import { addVpsReducer, deviceNameFrom, installCommandBody, installSteps, pairedDevice, sshAddressFor, stepState, validatePick, vpsCandidates, type PickForm, type Problem } from './add-vps';
import { useDevices, useMembers } from './api';
import { mintInstallCommand, useCanAddVps, useLocalTailscale, usePairingTokens, useTailscaleDevices, useTailscaleIntegration } from './vps-api';
import { vpsMessages } from './vps.messages';

const { t, rich } = vpsMessages;

/** Settings → Devices header button (PLQ-534): admins get the dialog, members are told to ask one. */
/** `initialOpen`: opened from a link (PLQ-577: "Add server (VPS)" in the "Add a device" card, `?addVps=1`). */
export function AddVpsButton({ initialOpen = false }: { initialOpen?: boolean } = {}) {
  const { admin, supported } = useCanAddVps();
  const [open, setOpen] = useState(initialOpen);
  if (supported === false) return null;
  return (
    <>
      <Button size="sm" variant="outline" icon={<Server className="size-4" />} onClick={() => setOpen(true)}>
        {t('add')}
      </Button>
      {open && (admin ? <AddVpsDialog onClose={() => setOpen(false)} /> : <AskAdminDialog onClose={() => setOpen(false)} />)}
    </>
  );
}

function AskAdminDialog({ onClose }: { onClose: () => void }) {
  const members = useMembers();
  const admins = (members.data?.members ?? []).filter((m) => m.role === 'admin' || m.role === 'owner').map((m) => m.user.name);
  return (
    <Dialog
      open
      onClose={onClose}
      size="sm"
      title={t('admin.title')}
      footer={
        <Button variant="primary" onClick={onClose}>
          {t('close')}
        </Button>
      }
    >
      <div className="space-y-2 text-sm">
        <p>{t('admin.body')}</p>
        {admins.length > 0 && <p className="text-muted">{t('admin.who', { names: admins.join(', ') })}</p>}
      </div>
    </Dialog>
  );
}

function toProblem(err: unknown): Problem {
  return { code: vpsErrorCode(err) ?? null, message: err instanceof Error ? err.message : String(err) };
}

function problemText(p: Problem): string {
  if (p.code === 'hostKeyMismatch' && !p.message) return t('problem.hostKeyChanged');
  // a login check reports a code and ssh's detail; a rejected call already has a translated message
  return p.raw && p.code ? commandErrorMessage({ kind: 'Vps', code: p.code, message: p.message }) : p.message;
}

const newInstallId = () => (typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `i${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`);

/**
 * "Add server (VPS)" (PLQ-534, PLQ-507). Desktop: SSH install with an explicit host key check and
 * live progress (`platform.vps`, PLQ-533). Browser, or when SSH cannot do it: the one-time
 * copy-paste command. Both wait until the paired device shows up.
 */
export function AddVpsDialog({ onClose, desktop = platform.vps.available }: { onClose: () => void; desktop?: boolean }) {
  const [state, dispatch] = useReducer(addVpsReducer, { kind: 'pick' });
  const [form, setForm] = useState<PickForm>({ host: '', name: '', serverUrl: '', joinTailnet: false });
  const [picked, setPicked] = useState<string | null>(null);
  const [touched, setTouched] = useState(false);

  const integration = useTailscaleIntegration();
  const status = integration.data;
  const serverDevices = useTailscaleDevices(status);
  const local = useLocalTailscale();
  const allowTailnet = status?.connected === true && status.secretReadable && status.capabilities.includes('auth_keys');
  const candidates = useMemo(() => vpsCandidates(desktop ? local.data?.peers : null, serverDevices.data?.devices), [desktop, local.data, serverDevices.data]);

  const watching = state.kind === 'waiting' || state.kind === 'command';
  const devices = useDevices();
  const tokens = usePairingTokens(watching);
  const install = state.kind === 'waiting' || state.kind === 'command' || state.kind === 'installing' ? state.install : null;
  const token = install ? tokens.data?.find((x) => x.id === install.pairingToken.id) : null;
  const device = watching ? pairedDevice(token, devices.data) : null;
  // the token names its device before the device list may have heard of it
  const missingDevice = Boolean(watching && token?.deviceId && !device);
  const refetchDevices = devices.refetch;
  useEffect(() => {
    if (missingDevice) void refetchDevices();
  }, [missingDevice, token?.deviceId, refetchDevices]);

  const errors = validatePick(form, desktop);
  const formOk = Object.keys(errors).length === 0;
  const defaultServer = platform.serverUrl() || window.location.origin;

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
  }, [state]);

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
  }, [state]);

  // the one-time install command (token + optional auth key), shown or used once
  useEffect(() => {
    if (state.kind !== 'minting') return;
    let live = true;
    mintInstallCommand(installCommandBody(form, allowTailnet)).then(
      (res) => live && dispatch({ type: 'minted', install: res, installId: newInstallId() }),
      (err: unknown) => live && dispatch({ type: 'failed', problem: { code: null, message: err instanceof Error ? err.message : String(err) } }),
    );
    return () => {
      live = false;
    };
    // the form is read once, when minting starts
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state]);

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
        await platform.vps.installRunner(installHost, installId, installArgs);
        if (live) dispatch({ type: 'installed' });
      } catch (err) {
        if (live) dispatch({ type: 'failed', problem: toProblem(err) });
      }
    })();
    return () => {
      live = false;
      off?.();
    };
  }, [installId, installHost, installArgs]);

  const cancelInstall = () => {
    if (state.kind !== 'installing') return;
    dispatch({ type: 'cancel' });
    void platform.vps.cancelInstall(state.installId).catch(() => undefined);
  };

  const pick = (key: string, host: string, name: string) => {
    setPicked(key);
    setForm((f) => ({ ...f, host: sshAddressFor(f.host, host), name: f.name || deviceNameFrom(name), joinTailnet: false }));
  };

  const start = (commandOnly: boolean) => {
    setTouched(true);
    if (!formOk) return;
    dispatch(commandOnly || !desktop ? { type: 'wantCommand' } : { type: 'connect', host: form.host.trim() });
  };

  const busy = state.kind === 'installing' || state.kind === 'probing' || state.kind === 'trusting' || state.kind === 'minting';
  const finished = device?.online === true;

  let body: React.ReactNode;
  let footer: React.ReactNode;
  if (finished && device) {
    body = <DoneView name={device.name} os={device.os} />;
    footer = (
      <Button variant="primary" onClick={onClose}>
        {t('done')}
      </Button>
    );
  } else if (state.kind === 'pick') {
    body = (
      <div className="space-y-4 text-sm">
        <p className="text-muted">{desktop ? t('pick.introDesktop') : t('pick.introBrowser')}</p>
        {candidates.length > 0 && (
          <div className="space-y-1.5">
            <p className="font-medium">{t('pick.tailnet')}</p>
            <p className="text-xs text-muted">{t('pick.tailnetHint')}</p>
            <ul className="max-h-48 divide-y divide-border overflow-y-auto rounded-lg border border-border" aria-label={t('pick.tailnet')}>
              {candidates.map((c) => (
                <li key={c.key}>
                  <button
                    type="button"
                    aria-pressed={picked === c.key}
                    onClick={() => pick(c.key, c.host, c.name)}
                    className={cn(
                      'flex min-h-control-md w-full flex-wrap items-center gap-2 px-3 py-2 text-left hover:bg-surface-2 focus-visible:ring-2 focus-visible:ring-accent/40 focus-visible:outline-none',
                      picked === c.key && 'bg-accent-soft',
                    )}
                  >
                    <span className="min-w-0 flex-1">
                      <span className="block truncate font-medium">{c.name}</span>
                      <span className="block truncate font-mono text-xs text-muted">{c.host}</span>
                    </span>
                    {c.os && <Badge>{c.os}</Badge>}
                    {c.online !== null && <Badge tone={c.online ? 'success' : 'neutral'}>{c.online ? t('pick.online') : t('pick.offline')}</Badge>}
                  </button>
                </li>
              ))}
            </ul>
          </div>
        )}
        {desktop && local.data && !(local.data.running && local.data.loggedIn) && candidates.length === 0 && <p className="text-xs text-muted">{t('pick.localTailscaleOff')}</p>}
        {desktop && (
          <Field label={t('pick.host')} help={t('pick.hostHelp')} error={touched && errors.host ? t('pick.hostInvalid') : undefined}>
            {(p) => (
              <Input
                {...p}
                value={form.host}
                onChange={(e) => {
                  setPicked(null);
                  setForm((f) => ({ ...f, host: e.target.value }));
                }}
                placeholder="root@vps.example.com"
                autoComplete="off"
                spellCheck={false}
                className="font-mono"
                data-autofocus
              />
            )}
          </Field>
        )}
        <Field label={t('pick.name')} help={t('pick.nameHelp')} error={errors.name ? t('pick.nameInvalid') : undefined}>
          {(p) => <Input {...p} value={form.name} onChange={(e) => setForm((f) => ({ ...f, name: e.target.value }))} maxLength={80} autoComplete="off" />}
        </Field>
        {allowTailnet && (
          <div className="flex items-start justify-between gap-3">
            <div className="min-w-0">
              <p className="font-medium">{t('pick.join')}</p>
              <p className="text-xs text-muted">{t('pick.joinHelp')}</p>
            </div>
            <Switch checked={form.joinTailnet} onChange={(v) => setForm((f) => ({ ...f, joinTailnet: v }))} label={t('pick.join')} />
          </div>
        )}
        <Disclosure title={t('pick.advanced')}>
          <Field label={t('pick.serverUrl')} help={t('pick.serverUrlHelp', { url: defaultServer })} error={errors.serverUrl ? t('pick.serverUrlInvalid') : undefined}>
            {(p) => (
              <Input
                {...p}
                value={form.serverUrl}
                onChange={(e) => setForm((f) => ({ ...f, serverUrl: e.target.value }))}
                placeholder={defaultServer}
                autoComplete="off"
                spellCheck={false}
                className="font-mono"
              />
            )}
          </Field>
        </Disclosure>
      </div>
    );
    footer = (
      <>
        <Button variant="ghost" onClick={onClose}>
          {t('cancel')}
        </Button>
        {desktop && (
          <Button variant="outline" onClick={() => start(true)} disabled={touched && (errors.name !== undefined || errors.serverUrl !== undefined)}>
            {t('pick.commandInstead')}
          </Button>
        )}
        <Button variant="primary" onClick={() => start(false)} disabled={touched && !formOk}>
          {desktop ? t('pick.connect') : t('pick.createCommand')}
        </Button>
      </>
    );
  } else if (state.kind === 'probing' || state.kind === 'trusting' || state.kind === 'minting') {
    const text =
      state.kind === 'probing'
        ? state.afterTrust
          ? t('probe.login', { host: state.host })
          : t('probe.scanning', { host: state.host })
        : state.kind === 'trusting'
          ? t('key.trusting')
          : t('mint.working');
    body = (
      <p className="flex items-center gap-2 text-sm text-muted" role="status">
        <Spinner className="size-4" />
        {text}
      </p>
    );
    footer = null;
  } else if (state.kind === 'confirmKey') {
    body = (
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
    footer = (
      <Button variant="ghost" onClick={() => dispatch({ type: 'back' })}>
        {t('back')}
      </Button>
    );
  } else if (state.kind === 'installing') {
    const steps = installSteps(Boolean(state.install.args.tailscaleAuthKey));
    body = (
      <div className="space-y-3 text-sm">
        <p className="font-medium">{t('install.title')}</p>
        <ol className="space-y-1.5" aria-label={t('install.title')}>
          {steps.map((s) => {
            const st = stepState(steps, s, state.step);
            return (
              <li key={s} className="flex items-center gap-2" data-step={s} data-state={st}>
                {st === 'done' ? (
                  <CircleCheck aria-hidden className="size-4 text-success" />
                ) : st === 'current' ? (
                  <Spinner className="size-4" />
                ) : (
                  <Circle aria-hidden className="size-4 text-subtle" />
                )}
                <span className={cn(st === 'pending' && 'text-muted')}>{t(`step.${s}`)}</span>
                <span className="sr-only">{t(st === 'done' ? 'step.stateDone' : st === 'current' ? 'step.stateCurrent' : 'step.statePending')}</span>
              </li>
            );
          })}
        </ol>
        {state.lines.length > 0 && <LogTail lines={state.lines} />}
      </div>
    );
    footer = (
      <Button variant="outline" loading={state.cancelling} onClick={cancelInstall}>
        {t('install.cancel')}
      </Button>
    );
  } else if (state.kind === 'problem') {
    body = (
      <div className="space-y-3 text-sm">
        <div className="space-y-1 rounded-lg border border-danger/30 bg-danger/5 p-3" role="alert">
          <p className="font-medium text-danger">{t('problem.title')}</p>
          <p className="break-words text-fg">{problemText(state.problem)}</p>
        </div>
        {state.problem.code !== 'cancelled' && <p className="text-muted">{t('problem.fallback')}</p>}
      </div>
    );
    footer = (
      <>
        <Button variant="ghost" onClick={() => dispatch({ type: 'back' })}>
          {t('back')}
        </Button>
        {state.host && desktop && (
          <Button variant="outline" onClick={() => state.host && dispatch({ type: 'connect', host: state.host })}>
            {t('retry')}
          </Button>
        )}
        <Button variant="primary" onClick={() => dispatch({ type: 'wantCommand' })}>
          {t('problem.showCommand')}
        </Button>
      </>
    );
  } else if (state.kind === 'command') {
    const cmd = state.install;
    body = (
      <div className="space-y-3 text-sm">
        {state.reason && <p className="text-muted">{problemText(state.reason)}</p>}
        <p className="font-medium">{t('command.title')}</p>
        <p className="text-muted">{t('command.body')}</p>
        <CommandBox command={cmd.command} />
        <p className="text-xs text-muted">
          {t('command.once', { time: formatTime(cmd.pairingToken.expiresAt) })} {cmd.tailscaleAuthKey || cmd.args.tailscaleAuthKey ? t('command.authKey') : ''}
        </p>
        <WaitingLine text={device ? t('wait.offline', { name: device.name }) : t('wait.command')} />
      </div>
    );
    footer = (
      <>
        <Button variant="ghost" onClick={() => dispatch({ type: 'wantCommand' })}>
          {t('command.new')}
        </Button>
        <Button variant="primary" onClick={onClose}>
          {t('close')}
        </Button>
      </>
    );
  } else {
    body = <WaitingLine text={device ? t('wait.offline', { name: device.name }) : t('wait.installed')} />;
    footer = (
      <Button variant="primary" onClick={onClose}>
        {t('close')}
      </Button>
    );
  }

  return (
    <Dialog open onClose={onClose} persistent={busy} size="md" title={t('title')} footer={footer}>
      {body}
    </Dialog>
  );
}

function LogTail({ lines }: { lines: string[] }) {
  return (
    <div className="space-y-1">
      <p className="text-xs font-medium text-muted">{t('install.log')}</p>
      <pre className="max-h-48 overflow-auto rounded-lg border border-border bg-surface-2 p-2 font-mono text-xs whitespace-pre-wrap break-all" aria-live="polite">
        {lines.slice(-12).join('\n')}
      </pre>
    </div>
  );
}

function CommandBox({ command }: { command: string }) {
  return (
    <div className="flex items-start gap-2">
      <code className="min-w-0 flex-1 rounded-lg border border-border bg-surface-2 p-2 font-mono text-xs break-all" data-testid="install-command">
        {command}
      </code>
      <Button
        size="icon-sm"
        variant="ghost"
        aria-label={t('copy')}
        onClick={() =>
          void navigator.clipboard
            .writeText(command)
            .then(() => toast.success(t('copied')))
            .catch(() => toast.error(t('copyFailed')))
        }
      >
        <Copy className="size-4" />
      </Button>
    </div>
  );
}

function WaitingLine({ text }: { text: string }) {
  return (
    <p className="flex items-center gap-2 text-sm text-muted" role="status">
      <Spinner className="size-4" />
      {text}
    </p>
  );
}

function DoneView({ name, os }: { name: string; os: string }) {
  return (
    <div className="space-y-3 text-sm">
      <p className="flex flex-wrap items-center gap-2">
        <span className="font-medium">{t('done.title')}:</span>
        <span>{name}</span>
        <Badge tone="success">{t('done.online')}</Badge>
        {os && <Badge>{os}</Badge>}
      </p>
      <p className="font-medium">{t('done.next')}</p>
      <ul className="list-disc space-y-1 pl-5 text-muted">
        <li>{rich('done.claude', { command: <code className="font-mono text-xs">sudo -iu hive5 claude</code> })}</li>
        <li>{rich('done.repos', { flag: <code className="font-mono text-xs">--project &lt;projectId&gt;=/path</code> })}</li>
        <li>{t('done.share')}</li>
      </ul>
    </div>
  );
}
