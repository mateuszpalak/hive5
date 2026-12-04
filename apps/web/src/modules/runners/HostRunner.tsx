import { useEffect, useReducer, useState } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, Copy, RefreshCw } from 'lucide-react';
import { buildRunnerInstallPromptCommand, type ProviderAccountStatus, type RunnerInstallCommandResponse } from '@hive/contracts';
import { api, formatTime, useSession, type HostRunnerSlotProps } from '@/shell';
import { Badge, Button, cn, Spinner, toast } from '@/ui';
import { addVpsReducer, pairedDevice, tokenProblem, type AddVpsState } from './add-vps';
import { useDevices } from './api';
import { hostRunnerMessages } from './host-runner.messages';
import { mintInstallCommand, usePairingTokens } from './vps-api';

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

/** the command minted on this page stays while the card is closed and opened again (one token, not one per open) */
const installKey = (orgId: string, userId: string) => ['runners', 'host-install', orgId, userId] as const;

/**
 * D60 (h3), PLQ-577, PLQ-580: register this server's host as the signed-in admin's own runner.
 * The same one-time pairing token and state machine as "Add server (VPS)" (`addVpsReducer`, the
 * copy-paste branch): the token pairs the host as the admin's device (`useAsMyDevice`), no code
 * to confirm. Then the provider login as the runner user, until the device reports it
 * (`device.providers`, D60).
 */
export function HostRunnerSteps({ className }: HostRunnerSlotProps) {
  const { org, user } = useSession();
  const qc = useQueryClient();
  const navigate = useNavigate();
  const [state, dispatch] = useReducer(addVpsReducer, undefined, (): AddVpsState => {
    const cached = qc.getQueryData<RunnerInstallCommandResponse>(installKey(org.id, user.id));
    return cached && tokenProblem(cached, null) === null ? { kind: 'command', install: cached, reason: null } : { kind: 'minting', host: null };
  });

  // the one-time token and command (same server call as "Add server (VPS)")
  useEffect(() => {
    if (state.kind !== 'minting') return;
    let live = true;
    mintInstallCommand({ useAsMyDevice: true }).then(
      (install) => {
        if (!live) return;
        qc.setQueryData(installKey(org.id, user.id), install);
        dispatch({ type: 'minted', install, installId: install.pairingToken.id });
      },
      (err: unknown) => live && dispatch({ type: 'failed', problem: { code: null, message: err instanceof Error ? err.message : String(err) } }),
    );
    return () => {
      live = false;
    };
  }, [state, qc, org.id, user.id]);

  const install = state.kind === 'command' ? state.install : null;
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

  let body: React.ReactNode;
  if (state.kind === 'minting') {
    body = <StatusLine text={t('mint.working')} />;
  } else if (state.kind === 'problem') {
    body = (
      <div className="space-y-2">
        <p className="text-danger" role="alert">
          {t('mint.failed', { error: state.problem.message })}
        </p>
        <Button size="sm" variant="outline" icon={<RefreshCw className="size-4" />} onClick={() => dispatch({ type: 'wantCommand' })}>
          {t('retry')}
        </Button>
      </div>
    );
  } else if (install && device?.online) {
    body = <Connected deviceId={device.id} name={device.name} os={device.os} />;
  } else if (install) {
    body = (
      <>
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
                <Button size="sm" variant="primary" icon={<RefreshCw className="size-4" />} onClick={() => dispatch({ type: 'wantCommand' })}>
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
