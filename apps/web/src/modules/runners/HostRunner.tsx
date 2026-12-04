import { useEffect, useReducer, useState } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, Copy, RefreshCw } from 'lucide-react';
import { buildRunnerInstallPromptCommand, buildRunnerPairCommand, type Device, type ProviderAccountStatus, type RunnerInstallCommandResponse } from '@hive/contracts';
import { api, formatTime, platform, useSession, vpsHostSchema, type HostRunnerSlotProps } from '@/shell';
import { Badge, Button, cn, Field, Input, Spinner, toast } from '@/ui';
import { addVpsReducer, pairedDevice, tokenProblem, type AddVpsState } from './add-vps';
import { useDevices } from './api';
import { hostRunnerMessages } from './host-runner.messages';
import { pairCodeMessages } from './pair-code.messages';
import { PairByCodeSteps } from './PairByCode';
import { HostKeyChoice, InstallProgress, ProblemBox, problemText, sshHostFromServerUrl, useSshInstall } from './ssh-install';
import { mintInstallCommand, usePairingTokens } from './vps-api';
import { vpsMessages as vps } from './vps.messages';

const { t, rich } = hostRunnerMessages;

export const HOST_LOGIN_COMMAND = 'sudo -iu hive5 claude';
export const HOST_RESTART_COMMAND = 'sudo systemctl restart hive5-runner';

/**
 * PLQ-580: the copy-paste command for this host. It carries no secret: it asks for the one-time
 * token on the terminal and hands it to runner.sh on stdin (`buildRunnerInstallPromptCommand`).
 */
export function hostRunnerCommand(install: Pick<RunnerInstallCommandResponse, 'args' | 'scriptUrl'>): string {
  const { serverUrl, name } = install.args;
  return buildRunnerInstallPromptCommand({ serverUrl, ...(name ? { name } : {}) }, ['--install-deps'], install.scriptUrl);
}

/**
 * PLQ-586 (D64 c1): the default copy-paste command for this host: no secret at all. runner.sh pairs
 * by device code and prints an "Approve in Hive5" link; the admin approves it as their own device.
 */
export function hostPairCommand(serverUrl: string): string {
  return buildRunnerPairCommand({ serverUrl }, ['--install-deps']);
}

/** the command minted on this page stays while the card is closed and opened again (one token, not one per open) */
const installKey = (orgId: string, userId: string) => ['runners', 'host-install', orgId, userId] as const;

/**
 * D60 (h3), PLQ-577, PLQ-580, PLQ-584: register this server's host as the signed-in admin's own
 * runner. The same one-time pairing token and state machine as "Add server (VPS)"
 * (`addVpsReducer`): the token pairs the host as the admin's device (`useAsMyDevice`), no code to
 * confirm. Then the provider login as the runner user, until the device reports it
 * (`device.providers`, D60).
 *
 * Desktop (PLQ-584, D64 b1): the SSH install of "Add server (VPS)" (`useSshInstall`), with the host
 * filled in from the server address. The person confirms the host key; the token goes over ssh's
 * stdin to `runner.sh --token-stdin --install-deps` and is never shown. Browser, or when SSH or
 * passwordless sudo is not there (D64 e1: no sudo passwords): the copy-paste command.
 *
 * PLQ-586 (D64 c1): the copy-paste command carries no secret by default: runner.sh pairs by device
 * code and the admin approves it here (`PairByCodeSteps`) as their own device. The one-time token
 * command (PLQ-580) stays on request ("Use a one-time token instead") and after an SSH problem.
 */
export function HostRunnerSteps({ className, desktop = platform.vps.available }: HostRunnerSlotProps & { desktop?: boolean }) {
  const { org, user } = useSession();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const cachedCommand = (): RunnerInstallCommandResponse | null => {
    const cached = qc.getQueryData<RunnerInstallCommandResponse>(installKey(org.id, user.id));
    return cached && tokenProblem(cached, null) === null ? cached : null;
  };
  const [state, dispatch] = useReducer(addVpsReducer, undefined, (): AddVpsState => {
    if (desktop) return { kind: 'pick' };
    const cached = cachedCommand();
    // PLQ-586: no token until the person asks for one (the command without a secret comes first)
    return cached ? { kind: 'command', install: cached, reason: null } : { kind: 'pick' };
  });
  /** the command without a secret is on screen (browser default, or chosen on the desktop) */
  const [byCode, setByCode] = useState(() => !desktop && cachedCommand() === null);
  const [codeDevice, setCodeDevice] = useState<Device | null>(null);
  const [host, setHost] = useState(() => sshHostFromServerUrl(platform.serverUrl() || window.location.origin));
  const [touched, setTouched] = useState(false);
  const hostOk = vpsHostSchema.safeParse(host.trim()).success;

  // the one-time token (same server call as "Add server (VPS)"); a command still unused is shown
  // again, one for SSH is never kept (it goes to the installer only)
  const cancelInstall = useSshInstall(state, dispatch, {
    installDeps: true,
    mint: async (ssh) => {
      const cached = ssh ? null : cachedCommand();
      if (cached) return cached;
      const install = await mintInstallCommand({ useAsMyDevice: true });
      if (!ssh) qc.setQueryData(installKey(org.id, user.id), install);
      return install;
    },
  });

  const install = state.kind === 'command' || state.kind === 'waiting' ? state.install : null;
  const devices = useDevices();
  const tokens = usePairingTokens(install !== null);
  const token = install ? tokens.data?.find((x) => x.id === install.pairingToken.id) : null;
  const device = install ? pairedDevice(token, devices.data) : null;
  // the token names its device before the device list may have heard of it
  const missingDevice = Boolean(token?.deviceId && !device);
  const refetchDevices = devices.refetch;
  useEffect(() => {
    if (missingDevice) void refetchDevices();
  }, [missingDevice, token?.deviceId, refetchDevices]);

  // an expiry passes without the server saying anything: look again once it is due
  const [now, setNow] = useState(() => Date.now());
  const expiresAt = install ? Date.parse(install.pairingToken.expiresAt) : null;
  useEffect(() => {
    if (expiresAt === null || device) return;
    const id = window.setTimeout(() => setNow(Date.now()), Math.max(0, expiresAt - Date.now()) + 500);
    return () => window.clearTimeout(id);
  }, [expiresAt, device]);
  const problem = install ? tokenProblem(install, token, now) : null;

  const connect = () => {
    setTouched(true);
    if (hostOk) dispatch({ type: 'connect', host: host.trim() });
  };
  const sshInstead = desktop && (
    <Button size="sm" variant="ghost" onClick={() => dispatch({ type: 'back' })}>
      {t('ssh.instead')}
    </Button>
  );

  const codeButton = (
    <Button
      size="sm"
      variant="ghost"
      onClick={() => {
        setByCode(true);
        dispatch({ type: 'back' });
      }}
    >
      {pairCodeMessages.t('useCode')}
    </Button>
  );

  let body: React.ReactNode;
  if (codeDevice) {
    body = <Connected deviceId={codeDevice.id} name={codeDevice.name} os={codeDevice.os} />;
  } else if (install && device?.online) {
    body = <Connected deviceId={device.id} name={device.name} os={device.os} />;
  } else if (byCode) {
    let command: string | null = null;
    try {
      command = hostPairCommand(platform.serverUrl() || window.location.origin);
    } catch {
      command = null;
    }
    body = (
      <>
        {command && <PairByCodeSteps command={command} onOnline={setCodeDevice} />}
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              variant="ghost"
              onClick={() => {
                setByCode(false);
                dispatch({ type: 'wantCommand' });
              }}
            >
              {pairCodeMessages.t('useToken')}
            </Button>
            {desktop && (
              <Button size="sm" variant="ghost" onClick={() => setByCode(false)}>
                {t('ssh.instead')}
              </Button>
            )}
          </div>
          <p className="text-xs text-muted">{pairCodeMessages.t('useTokenHint')}</p>
        </div>
      </>
    );
  } else if (state.kind === 'pick') {
    body = (
      <div className="space-y-3">
        <p>{t('ssh.intro')}</p>
        <Field label={t('ssh.host')} help={t('ssh.hostHelp')} error={touched && !hostOk ? t('ssh.hostInvalid') : undefined}>
          {(p) => (
            <Input
              {...p}
              value={host}
              onChange={(e) => setHost(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter') connect();
              }}
              placeholder="root@203.0.113.10"
              autoComplete="off"
              spellCheck={false}
              className="font-mono"
              data-testid="host-runner-ssh-host"
            />
          )}
        </Field>
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" variant="primary" onClick={connect} disabled={touched && !hostOk}>
            {t('ssh.install')}
          </Button>
          <Button size="sm" variant="outline" onClick={() => setByCode(true)}>
            {t('ssh.command')}
          </Button>
        </div>
      </div>
    );
  } else if (state.kind === 'probing' || state.kind === 'trusting' || state.kind === 'minting') {
    const text =
      state.kind === 'probing'
        ? vps.t(state.afterTrust ? 'probe.login' : 'probe.scanning', { host: state.host })
        : state.kind === 'trusting'
          ? vps.t('key.trusting')
          : state.host === null
            ? t('mint.working')
            : vps.t('mint.working');
    body = <StatusLine text={text} />;
  } else if (state.kind === 'confirmKey') {
    body = (
      <div className="space-y-2">
        <HostKeyChoice state={state} dispatch={dispatch} />
        <Button size="sm" variant="ghost" onClick={() => dispatch({ type: 'back' })}>
          {vps.t('back')}
        </Button>
      </div>
    );
  } else if (state.kind === 'installing') {
    body = (
      <div className="space-y-2">
        <InstallProgress state={state} />
        <Button size="sm" variant="outline" loading={state.cancelling} onClick={cancelInstall}>
          {vps.t('install.cancel')}
        </Button>
      </div>
    );
  } else if (state.kind === 'problem') {
    body =
      state.host === null && !desktop ? (
        <div className="space-y-2">
          <p className="text-danger" role="alert">
            {t('mint.failed', { error: state.problem.message })}
          </p>
          <Button size="sm" variant="outline" icon={<RefreshCw className="size-4" />} onClick={() => dispatch({ type: 'wantCommand' })}>
            {t('retry')}
          </Button>
        </div>
      ) : (
        <div className="space-y-2">
          <ProblemBox problem={state.problem} />
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" variant="ghost" onClick={() => dispatch({ type: 'back' })}>
              {vps.t('back')}
            </Button>
            {state.host && (
              <Button size="sm" variant="outline" icon={<RefreshCw className="size-4" />} onClick={() => state.host && dispatch({ type: 'connect', host: state.host })}>
                {t('retry')}
              </Button>
            )}
            <Button size="sm" variant="primary" onClick={() => dispatch({ type: 'wantCommand' })}>
              {vps.t('problem.showCommand')}
            </Button>
          </div>
        </div>
      );
  } else if (state.kind === 'waiting') {
    body = <StatusLine text={device ? t('wait.online', { name: device.name }) : t('ssh.installed')} />;
  } else if (install) {
    body = (
      <>
        {state.kind === 'command' && state.reason && <p className="text-muted">{problemText(state.reason)}</p>}
        <ol className="list-decimal space-y-3 pl-5">
          <li className="space-y-1.5">
            <p>{t('step.install')}</p>
            <CopyField text={hostRunnerCommand(install)} testId="host-runner-command" />
          </li>
          <li className="space-y-1.5">
            <p>{t('step.token')}</p>
            {problem ? (
              <div className="space-y-2">
                <p className="flex flex-wrap items-center gap-2">
                  <Badge tone="warning">{t(`token.${problem}`)}</Badge>
                </p>
                <Button
                  size="sm"
                  variant="primary"
                  icon={<RefreshCw className="size-4" />}
                  onClick={() => {
                    // this one cannot pair any more: never show it again
                    qc.removeQueries({ queryKey: installKey(org.id, user.id), exact: true });
                    dispatch({ type: 'wantCommand' });
                  }}
                >
                  {t('command.new')}
                </Button>
              </div>
            ) : (
              <>
                <CopyField text={install.args.pairingToken} label={t('token.label')} testId="host-runner-token" />
                <p className="text-xs text-muted">{t('token.note', { time: formatTime(install.pairingToken.expiresAt) })}</p>
              </>
            )}
          </li>
        </ol>
        {!problem && <StatusLine text={device ? t('wait.online', { name: device.name }) : t('wait.device')} />}
        {!device && codeButton}
        {sshInstead}
      </>
    );
  } else {
    body = null;
  }

  return (
    <div className={cn('space-y-3 text-sm', className)} data-testid="host-runner-steps">
      <p className="text-muted">{t('intro')}</p>
      {body}
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <Button size="sm" variant="outline" onClick={() => void navigate({ to: '/settings', search: { tab: 'devices' } as never })}>
          {t('openDevices')}
        </Button>
        <span className="text-xs text-muted">{t('docs')}</span>
      </div>
    </div>
  );
}

/** the host is online: the provider login as the runner user, until the device reports it */
function Connected({ deviceId, name, os }: { deviceId: string; name: string; os: string }) {
  const { user } = useSession();
  const status = useQuery({
    queryKey: ['runners', 'host-login', user.id, deviceId] as const,
    queryFn: async () => (await api.get<{ status: ProviderAccountStatus }>('/api/agents/providers/claude/status')).status,
    retry: false,
    // the device reports on connect and every 15 minutes (or on a restart); look often until it says yes
    refetchInterval: (q) => (q.state.data?.devices?.find((d) => d.deviceId === deviceId)?.loggedIn === true ? false : 5_000),
  });
  const login = status.data?.devices?.find((d) => d.deviceId === deviceId);
  const signedIn = login?.loggedIn === true;
  return (
    <div className="space-y-3" data-testid="host-runner-connected">
      <p className="flex flex-wrap items-center gap-2">
        <span className="font-medium">{t('connected')}:</span>
        <span>{name}</span>
        <Badge tone="success">{t('online')}</Badge>
        {os && <Badge>{os}</Badge>}
      </p>
      <ol className="list-decimal space-y-3 pl-5">
        <li className="space-y-1.5">
          <p>{t('step.login')}</p>
          <CopyField text={HOST_LOGIN_COMMAND} />
          <p className="flex flex-wrap items-center gap-2" role="status">
            {signedIn ? (
              <Badge tone="success">
                {t('login.ok')}
                {login.account?.email ? `: ${login.account.email}` : ''}
              </Badge>
            ) : login?.loggedIn === false ? (
              <Badge tone="waiting">{t('login.no')}</Badge>
            ) : (
              <Badge tone="neutral">{t('login.unknown')}</Badge>
            )}
            {!signedIn && login?.error && <span className="text-xs text-muted">{login.error}</span>}
          </p>
          {!signedIn && <p className="text-xs text-muted">{rich('login.help', { command: <code className="font-mono">{HOST_RESTART_COMMAND}</code> })}</p>}
        </li>
        <li>{t('step.repos')}</li>
      </ol>
      {signedIn && <p className="font-medium">{t('done')}</p>}
    </div>
  );
}

function StatusLine({ text }: { text: string }) {
  return (
    <p className="flex items-center gap-2 text-muted" role="status">
      <Spinner className="size-4" />
      {text}
    </p>
  );
}

function CopyField({ text, label, testId }: { text: string; label?: string; testId?: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <div className="flex min-w-0 items-center gap-2 rounded-lg border border-border bg-surface-2 py-1 pr-1 pl-3">
      <code className="min-w-0 flex-1 font-mono text-xs break-all" aria-label={label} data-testid={testId}>
        {text}
      </code>
      <Button
        size="sm"
        variant="ghost"
        icon={copied ? <Check className="size-4" /> : <Copy className="size-4" />}
        onClick={() =>
          void navigator.clipboard?.writeText(text).then(
            () => {
              setCopied(true);
              window.setTimeout(() => setCopied(false), 1500);
            },
            () => toast.error(t('copyFailed')),
          )
        }
      >
        {copied ? t('copied') : t('copy')}
      </Button>
    </div>
  );
}
