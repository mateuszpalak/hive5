import { useState } from 'react';
import {
  TAILSCALE_API_KEY_RE,
  TAILSCALE_DEFAULT_TAILNET,
  TAILSCALE_OAUTH_CLIENT_ID_RE,
  TAILSCALE_OAUTH_CLIENT_SECRET_RE,
  TAILSCALE_TAILNET_RE,
  type TailscaleAuthKind,
  type TailscaleConnectBody,
} from '@hive/contracts';
import { formatDateParts, useServerCapability, useSession } from '@/shell';
import { Badge, Button, ConfirmDialog, Field, Input, ListSection, Spinner, Switch, Tabs, toast } from '@/ui';
import { useConnectTailscale, useDisconnectTailscale, useTailscaleIntegration } from './vps-api';
import { vpsMessages } from './vps.messages';

const { t } = vpsMessages;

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

/** field errors (the same patterns the server checks, `packages/contracts/src/tailscale.ts`) */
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

/** `PUT /api/runners/tailscale` body; only the secret of the chosen kind goes along */
export function tailscaleConnectBody(form: TailscaleForm): TailscaleConnectBody {
  const tailnet = form.tailnet.trim() || TAILSCALE_DEFAULT_TAILNET;
  return form.kind === 'oauth'
    ? { kind: 'oauth', clientId: form.clientId.trim(), clientSecret: form.clientSecret.trim(), tailnet, authKeys: form.authKeys }
    : { kind: 'api_key', apiKey: form.apiKey.trim(), tailnet, authKeys: form.authKeys };
}

/**
 * Settings → Integrations → Tailscale (PLQ-534, D51; org admins only). Status, connect with an OAuth
 * client (preferred) or an API key, disconnect. Secrets are write-only: the server never returns
 * them and the form forgets them after saving.
 */
export function TailscalePanel() {
  const { hasRole } = useSession();
  const supported = useServerCapability('tailscale');
  const status = useTailscaleIntegration();
  const disconnect = useDisconnectTailscale();
  const [editing, setEditing] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const admin = hasRole('admin');
  const s = status.data;

  let content: React.ReactNode;
  if (supported === false) content = <p className="p-4 text-sm text-muted">{t('ts.unsupported')}</p>;
  else if (!admin) content = <p className="p-4 text-sm text-muted">{t('ts.adminOnly')}</p>;
  else if (status.isLoading)
    content = (
      <div className="flex justify-center p-6">
        <Spinner />
      </div>
    );
  else if (status.error) content = <p className="p-4 text-sm text-danger">{(status.error as Error).message}</p>;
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
      <div className="space-y-3 p-4 text-sm">
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2">
          <dt className="text-muted">{t('ts.kind')}</dt>
          <dd>{t(s.authKind === 'oauth' ? 'ts.kind.oauth' : 'ts.kind.api_key')}</dd>
          <dt className="text-muted">{t('ts.tailnet')}</dt>
          <dd className="font-mono text-xs">{s.tailnet}</dd>
          <dt className="text-muted">{t('ts.capabilities')}</dt>
          <dd className="flex flex-wrap gap-1.5">
            {s.capabilities.includes('devices:read') && <Badge tone="success">{t('ts.cap.devices')}</Badge>}
            {s.capabilities.includes('auth_keys') ? <Badge tone="success">{t('ts.cap.authKeys')}</Badge> : <Badge>{t('ts.cap.authKeysOff')}</Badge>}
          </dd>
        </dl>
        <p className="text-xs text-muted">{t('ts.connectedAt', { when: formatDateParts(s.connectedAt, { dateStyle: 'medium', timeStyle: 'short' }) })}</p>
        {!s.secretReadable && <p className="text-sm">{t('ts.unreadable')}</p>}
        <div className="flex flex-wrap gap-2">
          <Button variant={s.secretReadable ? 'outline' : 'primary'} onClick={() => setEditing(true)}>
            {s.secretReadable ? t('ts.replace') : t('ts.reconnect')}
          </Button>
          <Button variant="ghost" onClick={() => setConfirming(true)}>
            {t('ts.disconnect')}
          </Button>
        </div>
      </div>
    );

  const chip =
    supported === false || !admin || !s ? null : !s.connected ? (
      <Badge>{t('ts.notConnected')}</Badge>
    ) : s.secretReadable ? (
      <Badge tone="success">{t('ts.connected')}</Badge>
    ) : (
      <Badge tone="warning">{t('ts.reconnect')}</Badge>
    );

  return (
    <ListSection title={t('ts.title')} description={t('ts.description')} actions={chip}>
      <div className="rounded-xl bg-fill">
        {content}
        <p className="border-t border-border-faint px-4 py-3 text-xs text-muted">{t('ts.docs')}</p>
      </div>
      <ConfirmDialog
        open={confirming}
        onClose={() => setConfirming(false)}
        onConfirm={() =>
          disconnect.mutate(undefined, {
            onSuccess: () => {
              toast.success(t('ts.removed'));
              setConfirming(false);
              setEditing(false);
            },
            onError: (err) => toast.error(t('ts.failed'), { description: (err as Error).message }),
          })
        }
        loading={disconnect.isPending}
        danger
        title={t('ts.disconnectTitle')}
        description={t('ts.disconnectBody')}
        confirmLabel={t('ts.disconnect')}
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
        // write-only: the secrets leave the page once saved
        setForm((f) => ({ ...f, clientSecret: '', apiKey: '' }));
        toast.success(t('ts.saved'));
        onDone();
      },
      onError: (err) => setError((err as Error).message),
    });
  };

  return (
    <form
      className="space-y-4 p-4"
      onSubmit={(e) => {
        e.preventDefault();
        submit();
      }}
      autoComplete="off"
    >
      <Tabs
        variant="pill"
        value={form.kind}
        onChange={(kind) => set({ kind })}
        items={[
          { id: 'oauth', label: t('ts.kind.oauthRecommended') },
          { id: 'api_key', label: t('ts.kind.api_key') },
        ]}
      />
      {form.kind === 'oauth' ? (
        <>
          <Field label={t('ts.clientId')} error={show('clientId') ? t('ts.clientIdInvalid') : undefined}>
            {(p) => <Input {...p} value={form.clientId} onChange={(e) => set({ clientId: e.target.value })} autoComplete="off" spellCheck={false} className="font-mono" />}
          </Field>
          <Field label={t('ts.clientSecret')} help={t('ts.oauthHelp')} error={show('clientSecret') ? t('ts.clientSecretInvalid') : undefined}>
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
        <Field label={t('ts.apiKey')} help={t('ts.apiKeyHelp')} error={show('apiKey') ? t('ts.apiKeyInvalid') : undefined}>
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
      <Field label={t('ts.tailnet')} help={t('ts.tailnetHelp')} error={show('tailnet') ? t('ts.tailnetInvalid') : undefined}>
        {(p) => <Input {...p} value={form.tailnet} onChange={(e) => set({ tailnet: e.target.value })} autoComplete="off" spellCheck={false} className="font-mono" />}
      </Field>
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0 text-sm">
          <p className="font-medium">{t('ts.authKeys')}</p>
          <p className="text-xs text-muted">{t('ts.authKeysHelp')}</p>
        </div>
        <Switch checked={form.authKeys} onChange={(v) => set({ authKeys: v })} label={t('ts.authKeys')} />
      </div>
      <p className="text-xs text-muted">{t('ts.secretNote')}</p>
      {error && (
        <p className="text-sm text-danger" role="alert">
          {error}
        </p>
      )}
      <div className="flex flex-wrap justify-end gap-2">
        {onCancel && (
          <Button variant="ghost" onClick={onCancel}>
            {t('cancel')}
          </Button>
        )}
        <Button type="submit" variant="primary" loading={connect.isPending}>
          {t('ts.connect')}
        </Button>
      </div>
    </form>
  );
}
