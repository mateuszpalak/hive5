import { useState } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { Store } from 'lucide-react';
import {
  TAILSCALE_API_KEY_RE,
  TAILSCALE_APP_SLUG,
  TAILSCALE_DEFAULT_TAILNET,
  TAILSCALE_OAUTH_CLIENT_ID_RE,
  TAILSCALE_OAUTH_CLIENT_SECRET_RE,
  TAILSCALE_TAILNET_RE,
  type TailscaleAuthKind,
  type TailscaleConnectBody,
  errorMessage,
} from '@hive/contracts';
import { formatDateParts, useServerCapability, useSession } from '@/shell';
import { Badge, Button, ConfirmDialog, Field, Input, ListSection, SettingsWell, Spinner, Switch, Tabs, toast } from '@/ui';
import { useConnectTailscale, useDisconnectTailscale, useTailscaleIntegration } from './api';
import { tailscaleMessages } from './messages';

const { t } = tailscaleMessages;

export interface TailscaleForm {
  kind: TailscaleAuthKind;
  clientId: string;
  clientSecret: string;
  apiKey: string;
  tailnet: string;
  authKeys: boolean;
}

export const EMPTY_TAILSCALE_FORM: TailscaleForm = { kind: 'oauth', clientId: '', clientSecret: '', apiKey: '', tailnet: TAILSCALE_DEFAULT_TAILNET, authKeys: false };

export type TailscaleFormErrors = Partial<Record<'clientId' | 'clientSecret' | 'apiKey' | 'tailnet', true>>;

export function tailscaleFormErrors(form: TailscaleForm): TailscaleFormErrors {
  const e: TailscaleFormErrors = {};
  const tailnet = form.tailnet.trim() || TAILSCALE_DEFAULT_TAILNET;
  if (!TAILSCALE_TAILNET_RE.test(tailnet)) e.tailnet = true;
  if (form.kind === 'oauth') {
    if (!TAILSCALE_OAUTH_CLIENT_ID_RE.test(form.clientId.trim())) e.clientId = true;
    if (!TAILSCALE_OAUTH_CLIENT_SECRET_RE.test(form.clientSecret.trim())) e.clientSecret = true;
  } else if (!TAILSCALE_API_KEY_RE.test(form.apiKey.trim())) e.apiKey = true;
  return e;
}

export function tailscaleConnectBody(form: TailscaleForm): TailscaleConnectBody {
  const tailnet = form.tailnet.trim() || TAILSCALE_DEFAULT_TAILNET;
  return form.kind === 'oauth'
    ? { kind: 'oauth', clientId: form.clientId.trim(), clientSecret: form.clientSecret.trim(), tailnet, authKeys: form.authKeys }
    : { kind: 'api_key', apiKey: form.apiKey.trim(), tailnet, authKeys: form.authKeys };
}

export function TailscalePanel() {
  const { hasRole } = useSession();
  const navigate = useNavigate();
  const supported = useServerCapability('tailscale');
  const status = useTailscaleIntegration();
  const disconnect = useDisconnectTailscale();
  const [editing, setEditing] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const admin = hasRole('admin');
  const s = status.data;

  let content: React.ReactNode;
  if (supported === false)
    content = (
      <SettingsWell>
        <p className="text-sm text-muted">{t('unsupported')}</p>
      </SettingsWell>
    );
  else if (!admin)
    content = (
      <SettingsWell>
        <p className="text-sm text-muted">{t('adminOnly')}</p>
      </SettingsWell>
    );
  else if (status.isLoading)
    content = (
      <SettingsWell>
        <div className="flex justify-center py-2">
          <Spinner />
        </div>
      </SettingsWell>
    );
  else if (status.error)
    content = (
      <SettingsWell>
        <p className="text-sm text-danger">{errorMessage(status.error)}</p>
      </SettingsWell>
    );
  else if (s && !s.installed)
    content = (
      <SettingsWell
        actions={
          <Button
            variant="outline"
            icon={<Store className="size-4" />}
            onClick={() => void navigate({ to: '/marketplace/item/$kind/$slug', params: { kind: 'app', slug: TAILSCALE_APP_SLUG } as never })}
          >
            {t('openMarketplace')}
          </Button>
        }
      >
        <p className="text-sm text-muted">{t('notInstalled')}</p>
      </SettingsWell>
    );
  else if (!s?.connected || editing)
    content = (
      <TailscaleConnectForm
        onDone={() => setEditing(false)}
        {...(editing ? { onCancel: () => setEditing(false) } : {})}
        {...(s?.connected ? { initialTailnet: s.tailnet, initialKind: s.authKind } : {})}
      />
    );
  else
    content = (
      <SettingsWell
        className="text-sm"
        actionsStart={
          <Button variant="ghost" onClick={() => setConfirming(true)}>
            {t('disconnect')}
          </Button>
        }
        actions={
          <Button variant={s.secretReadable ? 'outline' : 'primary'} onClick={() => setEditing(true)}>
            {s.secretReadable ? t('replace') : t('reconnect')}
          </Button>
        }
      >
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2">
          <dt className="text-muted">{t('kind')}</dt>
          <dd>{t(s.authKind === 'oauth' ? 'kind.oauth' : 'kind.api_key')}</dd>
          <dt className="text-muted">{t('tailnet')}</dt>
          <dd className="font-mono text-xs">{s.tailnet}</dd>
          <dt className="text-muted">{t('capabilities')}</dt>
          <dd className="flex flex-wrap gap-1.5">
            {s.capabilities.includes('devices:read') && <Badge tone="success">{t('cap.devices')}</Badge>}
            {s.capabilities.includes('auth_keys') ? <Badge tone="success">{t('cap.authKeys')}</Badge> : <Badge>{t('cap.authKeysOff')}</Badge>}
          </dd>
        </dl>
        <p className="text-xs text-muted">{t('connectedAt', { when: formatDateParts(s.connectedAt, { dateStyle: 'medium', timeStyle: 'short' }) })}</p>
        {!s.secretReadable && <p className="text-sm">{t('unreadable')}</p>}
      </SettingsWell>
    );

  const chip =
    supported === false || !admin || !s ? null : !s.installed ? (
      <Badge tone="warning">{t('notInstalledChip')}</Badge>
    ) : !s.connected ? (
      <Badge>{t('notConnected')}</Badge>
    ) : s.secretReadable ? (
      <Badge tone="success">{t('connected')}</Badge>
    ) : (
      <Badge tone="warning">{t('reconnect')}</Badge>
    );

  return (
    <ListSection title={t('title')} description={t('description')} actions={chip}>
      {content}
      <p className="text-xs text-muted">{t('docs')}</p>
      <ConfirmDialog
        open={confirming}
        onClose={() => setConfirming(false)}
        onConfirm={() =>
          disconnect.mutate(undefined, {
            onSuccess: () => {
              toast.success(t('removed'));
              setConfirming(false);
              setEditing(false);
            },
            onError: (err) => toast.error(t('failed'), { description: errorMessage(err) }),
          })
        }
        loading={disconnect.isPending}
        danger
        title={t('disconnectTitle')}
        description={t('disconnectBody')}
        confirmLabel={t('disconnect')}
      />
    </ListSection>
  );
}

export function TailscaleConnectForm({ onDone, onCancel, initialTailnet, initialKind }: { onDone: () => void; onCancel?: () => void; initialTailnet?: string; initialKind?: TailscaleAuthKind }) {
  const connect = useConnectTailscale();
  const [form, setForm] = useState<TailscaleForm>({ ...EMPTY_TAILSCALE_FORM, ...(initialTailnet ? { tailnet: initialTailnet } : {}), ...(initialKind ? { kind: initialKind } : {}) });
  const [touched, setTouched] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const errors = tailscaleFormErrors(form);
  const show = (k: keyof TailscaleFormErrors) => touched && errors[k] === true;
  const set = (patch: Partial<TailscaleForm>) => setForm((f) => ({ ...f, ...patch }));

  const submit = () => {
    setTouched(true);
    setError(null);
    if (Object.keys(errors).length > 0) return;
    connect.mutate(tailscaleConnectBody(form), {
      onSuccess: () => {
        setForm((f) => ({ ...f, clientSecret: '', apiKey: '' }));
        toast.success(t('saved'));
        onDone();
      },
      onError: (err) => setError(errorMessage(err)),
    });
  };

  return (
    <SettingsWell
      as="form"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
      autoComplete="off"
      actions={
        <>
          {onCancel && (
            <Button variant="ghost" onClick={onCancel}>
              {t('cancel')}
            </Button>
          )}
          <Button type="submit" variant="primary" loading={connect.isPending}>
            {t('connect')}
          </Button>
        </>
      }
    >
      <Tabs
        variant="pill"
        value={form.kind}
        onChange={(kind) => set({ kind })}
        items={[
          { id: 'oauth', label: t('kind.oauthRecommended') },
          { id: 'api_key', label: t('kind.api_key') },
        ]}
      />
      {form.kind === 'oauth' ? (
        <>
          <Field label={t('clientId')} error={show('clientId') ? t('clientIdInvalid') : undefined}>
            {(p) => <Input {...p} value={form.clientId} onChange={(e) => set({ clientId: e.target.value })} autoComplete="off" spellCheck={false} className="font-mono" />}
          </Field>
          <Field label={t('clientSecret')} help={t('oauthHelp')} error={show('clientSecret') ? t('clientSecretInvalid') : undefined}>
            {(p) => (
              <Input
                {...p}
                type="password"
                value={form.clientSecret}
                onChange={(e) => set({ clientSecret: e.target.value })}
                placeholder="tskey-client-…"
                autoComplete="new-password"
                spellCheck={false}
                className="font-mono"
              />
            )}
          </Field>
        </>
      ) : (
        <Field label={t('apiKey')} help={t('apiKeyHelp')} error={show('apiKey') ? t('apiKeyInvalid') : undefined}>
          {(p) => (
            <Input
              {...p}
              type="password"
              value={form.apiKey}
              onChange={(e) => set({ apiKey: e.target.value })}
              placeholder="tskey-api-…"
              autoComplete="new-password"
              spellCheck={false}
              className="font-mono"
            />
          )}
        </Field>
      )}
      <Field label={t('tailnet')} help={t('tailnetHelp')} error={show('tailnet') ? t('tailnetInvalid') : undefined}>
        {(p) => <Input {...p} value={form.tailnet} onChange={(e) => set({ tailnet: e.target.value })} autoComplete="off" spellCheck={false} className="font-mono" />}
      </Field>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 text-sm">
          <p className="font-medium">{t('authKeys')}</p>
          <p className="text-xs text-muted">{t('authKeysHelp')}</p>
        </div>
        <Switch checked={form.authKeys} onChange={(v) => set({ authKeys: v })} label={t('authKeys')} />
      </div>
      <p className="text-xs text-muted">{t('secretNote')}</p>
      {error && (
        <p className="text-sm text-danger" role="alert">
          {error}
        </p>
      )}
    </SettingsWell>
  );
}
