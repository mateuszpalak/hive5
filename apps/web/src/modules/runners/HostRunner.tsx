import { useEffect, useReducer, useState } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, Copy, RefreshCw, Server } from 'lucide-react';
import { buildRunnerInstallPromptCommand, buildRunnerPairCommand, type Device, type HostRunnerInfo, type ProviderAccountStatus, type RunnerInstallCommandResponse } from '@hive/contracts';
import { api, formatTime, platform, useSession, vpsHostSchema, type HostRunnerSlotProps } from '@/shell';
import { Badge, Button, cn, ConfirmDialog, Field, Input, ListSection, Spinner, toast } from '@/ui';
import { addVpsReducer, pairedDevice, tokenProblem, type AddVpsState } from './add-vps';
import { DeviceClaudeLogin } from './ProviderLogin';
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

export function hostRunnerCommand(install: Pick<RunnerInstallCommandResponse, 'args' | 'scriptUrl'>): string {
  const { serverUrl, name } = install.args;
  return buildRunnerInstallPromptCommand({ serverUrl, ...(name ? { name } : {}) }, ['--install-deps'], install.scriptUrl);
}

export function hostPairCommand(serverUrl: string): string {
  return buildRunnerPairCommand({ serverUrl }, ['--install-deps']);
}

const installKey = (orgId: string, userId: string) => ['runners', 'host-install', orgId, userId] as const;

const hostKey = (orgId: string) => ['runners', 'host', orgId] as const;

function useHostRunner() {
  const { org, hasRole } = useSession();
  return useQuery({
    queryKey: hostKey(org.id),
    queryFn: async (): Promise<HostRunnerInfo | null> => {
      try {
        return await api.get<HostRunnerInfo>('/api/runners/host');
      } catch {
        return null;
      }
    },
    enabled: hasRole('admin'),
    retry: false,
    refetchInterval: (q) => (q.state.data?.state === 'connecting' ? 3_000 : q.state.data?.state === 'unclaimed' ? 10_000 : false),
  });
}

export function showsHostClaim(info: HostRunnerInfo | null | undefined, userId: string): boolean {
  if (!info) return false;
  if (info.state === 'unclaimed') return info.online && info.canClaim;
  return (info.state === 'connecting' || info.state === 'claimed') && info.claimedBy === userId;
}

export function HostRunnerSteps(props: HostRunnerSlotProps & { desktop?: boolean }) {
  const { user, hasRole } = useSession();
  const host = useHostRunner();
  const [other, setOther] = useState(false);
  if (hasRole('admin') && host.isPending) {
    return (
      <div className={cn('space-y-3 text-sm', props.className)} data-testid="host-runner-steps">
        <StatusLine text={t('claim.checking')} />
      </div>
    );
  }
  const info = host.data;
  if (!other && info && showsHostClaim(info, user.id)) return <ClaimHost info={info} className={props.className} onOther={() => setOther(true)} />;
  const othersHost = info?.state === 'unclaimed' && info.online && !info.canClaim;
  return <HostRunnerInstall {...props} note={othersHost ? t('claim.otherAdmin') : null} />;
}

export function HostClaimCard() {
  const { user } = useSession();
  const host = useHostRunner();
  const info = host.data;
  if (!info || info.state === 'claimed' || !showsHostClaim(info, user.id)) return null;
  return (
    <div data-testid="host-claim-card">
      <ListSection title={t('claim.cardTitle')}>
        <ClaimHost info={info} />
      </ListSection>
    </div>
  );
}

function ClaimHost({ info, className, onOther }: { info: HostRunnerInfo; className?: string | undefined; onOther?: () => void }) {
  const { org } = useSession();
  const qc = useQueryClient();
  const devices = useDevices();
  const [confirmRemove, setConfirmRemove] = useState(false);
  const act = useMutation({
    mutationFn: (what: 'claim' | 'remove') => api.post<HostRunnerInfo>(`/api/runners/host/${what}`, {}),
    onSuccess: (next, what) => {
      qc.setQueryData(hostKey(org.id), next);
      setConfirmRemove(false);
      if (what === 'remove') toast.success(t('claim.removed'));
    },
    onError: () => void qc.invalidateQueries({ queryKey: hostKey(org.id) }),
  });
  const device = info.deviceId ? devices.data?.find((d) => d.id === info.deviceId) : undefined;
  const refetchDevices = devices.refetch;
  const missingDevice = Boolean(info.deviceId && !device);
  useEffect(() => {
    if (missingDevice) void refetchDevices();
  }, [missingDevice, info.deviceId, refetchDevices]);

  let body: React.ReactNode;
  if (device?.online) {
    body = <Connected device={device} />;
  } else if (info.state === 'claimed') {
    body = <StatusLine text={t('wait.online', { name: device?.name ?? info.name ?? '' })} />;
  } else if (info.state === 'connecting') {
    body = <StatusLine text={t('claim.connecting')} />;
  } else {
    body = (
      <div className="space-y-3" data-testid="host-runner-claim">
        <div className="flex items-start gap-3 rounded-lg border border-border bg-surface-2 p-3">
          <Server className="mt-0.5 size-4 shrink-0 text-muted" aria-hidden />
          <div className="min-w-0 flex-1 space-y-1">
            <p className="flex flex-wrap items-center gap-2">
              <span className="font-medium">{info.name ?? t('claim.unnamed')}</span>
              <Badge tone="success">{t('online')}</Badge>
              {info.os && <Badge>{info.os}</Badge>}
              <Badge tone="neutral">{t('claim.unclaimed')}</Badge>
            </p>
            <p className="text-muted">{t('claim.intro')}</p>
          </div>
        </div>
        {act.error && (
          <p className="text-danger" role="alert">
            {t('claim.failed', { error: act.error instanceof Error ? act.error.message : String(act.error) })}
          </p>
        )}
        <div className="flex flex-wrap items-center gap-2">
          <Button size="md" variant="primary" loading={act.isPending && act.variables === 'claim'} disabled={act.isPending} onClick={() => act.mutate('claim')}>
            {t('claim.button')}
          </Button>
          <Button size="md" variant="outline" disabled={act.isPending} onClick={() => setConfirmRemove(true)}>
            {t('claim.remove')}
          </Button>
          {onOther && (
            <Button size="md" variant="ghost" onClick={onOther}>
              {t('claim.other')}
            </Button>
          )}
        </div>
        <ConfirmDialog
          open={confirmRemove}
          onClose={() => setConfirmRemove(false)}
          onConfirm={() => act.mutate('remove')}
          title={t('claim.removeTitle')}
          description={t('claim.removeBody')}
          confirmLabel={t('claim.remove')}
          danger
          loading={act.isPending && act.variables === 'remove'}
        />
      </div>
    );
  }
  return (
    <div className={cn('space-y-3 text-sm', className)} data-testid="host-runner-steps">
      {body}
    </div>
  );
}

function HostRunnerInstall({ className, sshHost, desktop = platform.vps.available, note }: HostRunnerSlotProps & { desktop?: boolean; note: string | null }) {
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
    return cached ? { kind: 'command', install: cached, reason: null } : { kind: 'pick' };
  });
  const [byCode, setByCode] = useState(() => !desktop && cachedCommand() === null);
  const [codeDevice, setCodeDevice] = useState<Device | null>(null);
  const [host, setHost] = useState(() => sshHost || sshHostFromServerUrl(platform.serverUrl() || window.location.origin));
  const [touched, setTouched] = useState(false);
  const hostOk = vpsHostSchema.safeParse(host.trim()).success;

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
  const missingDevice = Boolean(token?.deviceId && !device);
  const refetchDevices = devices.refetch;
  useEffect(() => {
    if (missingDevice) void refetchDevices();
  }, [missingDevice, token?.deviceId, refetchDevices]);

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
    body = <Connected device={devices.data?.find((d) => d.id === codeDevice.id) ?? codeDevice} />;
  } else if (install && device?.online) {
    body = <Connected device={device} />;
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
      {note && <p className="text-muted">{note}</p>}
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

function Connected({ device }: { device: Pick<Device, 'id' | 'name' | 'os' | 'online' | 'providerLogin'> }) {
  const { id: deviceId, name, os } = device;
  const { user } = useSession();
  const status = useQuery({
    queryKey: ['runners', 'host-login', user.id, deviceId] as const,
    queryFn: async () => (await api.get<{ status: ProviderAccountStatus }>('/api/agents/providers/claude/status')).status,
    retry: false,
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
          <p>{device.providerLogin ? t('step.loginRemote') : t('step.login')}</p>
          <DeviceClaudeLogin device={device} signedIn={signedIn} />
          {device.providerLogin ? (
            <p className="text-xs text-muted">{rich('login.terminal', { command: <code className="font-mono">{HOST_LOGIN_COMMAND}</code> })}</p>
          ) : (
            <CopyField text={HOST_LOGIN_COMMAND} />
          )}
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
          {!signedIn && !device.providerLogin && <p className="text-xs text-muted">{rich('login.help', { command: <code className="font-mono">{HOST_RESTART_COMMAND}</code> })}</p>}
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
