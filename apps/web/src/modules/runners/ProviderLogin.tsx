import { useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { CheckCircle2, ExternalLink, LogIn, RefreshCw } from 'lucide-react';
import {
  providerStatusResponseSchema,
  deviceProviderLoginStartResponseSchema,
  okResponseSchema,
  deviceProviderLoginCancelResponseSchema,
  isDeviceProviderLoginUrl,
  normalizeDeviceLoginCode,
  type Device,
  type ProviderDeviceLogin,
} from '@hive/contracts';
import { api, formatTime, platform, useSession } from '@/shell';
import { Badge, Button, Field, Input, Spinner } from '@/ui';
import { providerLoginMessages } from './provider-login.messages';

const { t } = providerLoginMessages;

const PROVIDERS_RECHECK_MS = 2_000;

type LoginDevice = Pick<Device, 'id' | 'name' | 'online' | 'providerLogin'>;

export const providerLoginsKey = (userId: string) => ['runners', 'provider-logins', userId] as const;

export function useDeviceProviderLogins(enabled = true) {
  const { user } = useSession();
  return useQuery({
    queryKey: providerLoginsKey(user.id),
    enabled,
    queryFn: async () => (await api.get('/api/agents/providers/claude/status', providerStatusResponseSchema)).status.devices ?? [],
    retry: false,
    staleTime: 15_000,
  });
}

export const deviceLoginApi = {
  start: (deviceId: string) => api.post(`/api/runners/devices/${deviceId}/provider-login`, { provider: 'claude' }, deviceProviderLoginStartResponseSchema),
  complete: (deviceId: string, loginId: string, code: string) => api.post(`/api/runners/devices/${deviceId}/provider-login/${loginId}/complete`, { code }, okResponseSchema),
  cancel: (deviceId: string, loginId: string, keepalive = false) =>
    api.delete(`/api/runners/devices/${deviceId}/provider-login/${loginId}`, deviceProviderLoginCancelResponseSchema, keepalive ? { keepalive: true } : {}),
};

type State =
  | { kind: 'idle' }
  | { kind: 'starting' }
  | { kind: 'waiting'; loginId: string; url: string; expiresAt: string }
  | { kind: 'checking'; loginId: string; url: string; expiresAt: string }
  | { kind: 'done' }
  | { kind: 'failed'; message: string };

export function DeviceClaudeLogin({ device, signedIn = false }: { device: LoginDevice; signedIn?: boolean }) {
  const qc = useQueryClient();
  const [state, setState] = useState<State>({ kind: 'idle' });
  const [code, setCode] = useState('');
  const pending = useRef<{ deviceId: string; loginId: string } | null>(null);
  const timers = useRef<ReturnType<typeof setTimeout>[]>([]);
  useEffect(
    () => () => {
      const p = pending.current;
      if (p) void deviceLoginApi.cancel(p.deviceId, p.loginId, true).catch(() => undefined);
      for (const id of timers.current) clearTimeout(id);
    },
    [],
  );

  if (device.providerLogin === undefined) return null;
  if (!device.online) return <p className="text-xs text-muted">{t('offline')}</p>;
  if (device.providerLogin === false) {
    return (
      <p className="flex flex-wrap items-center gap-2 text-xs text-muted">
        <Badge tone="warning">{t('outdatedChip')}</Badge>
        <span>{t('outdated')}</span>
      </p>
    );
  }

  const refresh = () => {
    const now = () => {
      void qc.invalidateQueries({ queryKey: ['runners'], predicate: (q) => q.queryKey[1] !== 'local' });
      void qc.invalidateQueries({ queryKey: ['agents', 'provider-status'] });
    };
    now();
    timers.current.push(setTimeout(now, PROVIDERS_RECHECK_MS), setTimeout(now, 4 * PROVIDERS_RECHECK_MS));
  };

  const start = () => {
    setState({ kind: 'starting' });
    setCode('');
    deviceLoginApi.start(device.id).then(
      (res) => {
        if (!isDeviceProviderLoginUrl('claude', res.url)) {
          void deviceLoginApi.cancel(device.id, res.loginId).catch(() => undefined);
          setState({ kind: 'failed', message: t('badLink') });
          return;
        }
        pending.current = { deviceId: device.id, loginId: res.loginId };
        setState({ kind: 'waiting', loginId: res.loginId, url: res.url, expiresAt: res.expiresAt });
      },
      (err: Error) => setState({ kind: 'failed', message: t('failed', { message: err.message }) }),
    );
  };

  const normalized = normalizeDeviceLoginCode(code);
  const finish = () => {
    if (state.kind !== 'waiting' || !normalized) return;
    const { loginId } = state;
    setState({ ...state, kind: 'checking' });
    deviceLoginApi.complete(device.id, loginId, normalized).then(
      () => {
        pending.current = null;
        setCode('');
        setState({ kind: 'done' });
        refresh();
      },
      (err: Error) => {
        pending.current = null;
        setCode('');
        setState({ kind: 'failed', message: t('failed', { message: err.message }) });
      },
    );
  };

  const cancel = () => {
    if (state.kind === 'waiting' || state.kind === 'checking') void deviceLoginApi.cancel(device.id, state.loginId).catch(() => undefined);
    pending.current = null;
    setCode('');
    setState({ kind: 'idle' });
  };

  if (state.kind === 'idle') {
    return (
      <Button size="sm" variant={signedIn ? 'ghost' : 'primary'} icon={<LogIn className="size-4" />} onClick={start} data-testid="device-claude-login">
        {signedIn ? t('again') : t('start')}
      </Button>
    );
  }
  if (state.kind === 'starting') {
    return (
      <p className="flex items-center gap-2 text-sm text-muted" role="status">
        <Spinner className="size-4" />
        {t('starting', { name: device.name })}
      </p>
    );
  }
  if (state.kind === 'done') {
    return (
      <p className="flex flex-wrap items-center gap-2 text-sm" role="status">
        <Badge tone="success">
          <CheckCircle2 aria-hidden />
          {t('done', { name: device.name })}
        </Badge>
      </p>
    );
  }
  if (state.kind === 'failed') {
    return (
      <div className="space-y-2 text-sm">
        <p className="text-danger" role="alert">
          {state.message}
        </p>
        <Button size="sm" variant="outline" icon={<RefreshCw className="size-4" />} onClick={start}>
          {t('retry')}
        </Button>
      </div>
    );
  }
  const checking = state.kind === 'checking';
  return (
    <div className="space-y-3 rounded-lg border border-border bg-surface-2 p-3 text-sm" data-testid="device-claude-login-flow">
      <ol className="list-decimal space-y-3 pl-5">
        <li className="space-y-1.5">
          <p>{t('step.open')}</p>
          <Button size="sm" variant="outline" icon={<ExternalLink className="size-4" />} onClick={() => void platform.openExternal(state.url)} disabled={checking}>
            {t('step.openButton')}
          </Button>
        </li>
        <li className="space-y-1.5">
          <p>{t('step.paste')}</p>
          <div className="flex flex-wrap items-end gap-2">
            <Field label={t('code.label')} className="min-w-48 flex-1">
              {(p) => (
                <Input
                  {...p}
                  value={code}
                  onChange={(e) => setCode(e.target.value)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') finish();
                  }}
                  autoComplete="off"
                  spellCheck={false}
                  className="font-mono"
                  disabled={checking}
                  data-testid="device-claude-login-code"
                />
              )}
            </Field>
            <Button size="md" variant="primary" disabled={!normalized} loading={checking} onClick={finish}>
              {t('finish')}
            </Button>
            <Button size="md" variant="ghost" onClick={cancel}>
              {t('cancel')}
            </Button>
          </div>
        </li>
      </ol>
      {checking ? (
        <p className="flex items-center gap-2 text-muted" role="status">
          <Spinner className="size-4" />
          {t('checking', { name: device.name })}
        </p>
      ) : (
        <p className="text-xs text-muted">{t('note', { name: device.name, time: formatTime(state.expiresAt) })}</p>
      )}
    </div>
  );
}

export function DeviceLoginBadge({ login }: { login: ProviderDeviceLogin | undefined }) {
  if (login?.loggedIn === true) {
    return (
      <Badge tone="success">
        {t('status.ok')}
        {login.account?.email ? `: ${login.account.email}` : ''}
      </Badge>
    );
  }
  if (login?.loggedIn === false) return <Badge tone="waiting">{t('status.no')}</Badge>;
  return <Badge tone="neutral">{t('status.unknown')}</Badge>;
}

export function DeviceLoginRow({ device, login }: { device: LoginDevice; login: ProviderDeviceLogin | undefined }) {
  if (device.providerLogin === undefined || !device.online) return null;
  return (
    <div className="mt-2 space-y-2" data-testid="device-login-row">
      <p className="flex flex-wrap items-center gap-2 text-xs">
        <DeviceLoginBadge login={login} />
      </p>
      <DeviceClaudeLogin device={device} signedIn={login?.loggedIn === true} />
    </div>
  );
}
