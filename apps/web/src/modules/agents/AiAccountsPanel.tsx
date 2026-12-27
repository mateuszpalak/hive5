import { useState, type ReactNode } from 'react';
import { useQueries } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { ArrowRight, CircleHelp, Download, Laptop, Server, Sparkles, Store, Trash2, WifiOff } from 'lucide-react';
import { slotEntries, useSession } from '@/shell';
import { Badge, Button, ConfirmDialog, LimitMeter, ListEmpty, ListGroup, ListRow, ListSection, Spinner, toast } from '@/ui';
import { providerStatusQuery, useProviderLimits, useProviders, useProviderStatus, useRemoveServerLogin, useRemoveServerLogins, useServerLogins, useUpdateProvider } from './api';
import { deviceAccounts, type DeviceAccount } from './device-accounts';
import { relativeTime } from './format';
import type { ProviderAccountStatus, ProviderInfo, ProviderLimits } from './types';
import { profileMessages } from './profile.messages';
import { errorMessage } from '@hive/contracts';

const { t: tr, rich } = profileMessages;

function ProviderMark({ provider }: { provider: ProviderInfo }) {
  const Logo = slotEntries('catalog.icon')[0]?.component;
  if (Logo) return <Logo kind="provider" slug={provider.id} icon={provider.icon ?? null} size="sm" />;
  return (
    <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-fill text-muted" aria-hidden>
      <Sparkles className="size-4" />
    </span>
  );
}

function SubHeading({ title, hint, actions }: { title: string; hint?: string; actions?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
      <div className="min-w-0 flex-1">
        <h4 className="text-xs font-medium text-muted">{title}</h4>
        {hint && <p className="text-xs text-pretty text-subtle">{hint}</p>}
      </div>
      {actions && <div className="flex shrink-0 items-center gap-1">{actions}</div>}
    </div>
  );
}

const MARKETPLACE_PROVIDERS = { to: '/marketplace', search: { tab: 'provider' } as never };

export function limitsSource(limits: ProviderLimits): string {
  const when = relativeTime(limits.fetchedAt);
  if (limits.origin?.kind === 'device' && limits.origin.deviceName) return tr('accounts.fromDevice', { device: limits.origin.deviceName, when });
  if (limits.origin?.kind === 'server') return tr('accounts.fromServer', { when });
  return tr('accounts.readAt', { when });
}

function Limits({ provider, account }: { provider: ProviderInfo; account?: DeviceAccount }) {
  const limits = useProviderLimits(provider.id, true, account?.devices[0]?.deviceId);
  return (
    <div className="space-y-2">
      <SubHeading
        title={account ? tr('accounts.accountLimits', { email: account.email }) : tr('accounts.limits')}
        {...(account ? { hint: tr('accounts.accountDevices', { devices: account.devices.map((d) => d.name).join(', ') }) } : {})}
      />
      <div className="space-y-3 rounded-xl bg-fill px-4 py-3">
        {limits.isLoading ? (
          <Spinner />
        ) : limits.error ? (
          <p className="text-sm text-muted">{errorMessage(limits.error)}</p>
        ) : !limits.data || limits.data.windows.length === 0 ? (
          <p className="text-sm text-muted">{tr('accounts.noDeviceLimits')}</p>
        ) : (
          <>
            <div className="grid gap-4 sm:grid-cols-2">
              {limits.data.windows.map((w) => (
                <LimitMeter key={w.id} label={w.label} usedPercent={w.usedPercent} resetsAt={w.resetsAt} />
              ))}
            </div>
            <p className="text-xs text-subtle">
              {limitsSource(limits.data)}
              {limits.data.stale && tr('accounts.staleDevice')}
            </p>
          </>
        )}
      </div>
    </div>
  );
}

const DEVICES_SETTINGS = { to: '/settings', search: { tab: 'devices' } as never };

function DeviceLogins({ provider, status }: { provider: ProviderInfo; status: ProviderAccountStatus }) {
  const navigate = useNavigate();
  const devices = status.devices ?? [];
  const anySignedIn = devices.some((d) => d.loggedIn !== false);
  return (
    <div className="space-y-2">
      <SubHeading title={tr('accounts.devicesTitle')} hint={tr('accounts.devicesHelp', { provider: provider.name })} />
      {devices.length === 0 ? (
        <ListEmpty
          className="py-6"
          icon={<Laptop />}
          action={
            <Button variant="secondary" icon={<Laptop className="size-4" />} onClick={() => void navigate(DEVICES_SETTINGS)}>
              {tr('accounts.addDevice')}
            </Button>
          }
        >
          {tr('accounts.noDevice', { provider: provider.name })}
        </ListEmpty>
      ) : (
        <>
          <ListGroup data-testid="device-logins" aria-label={tr('accounts.devicesTitle')}>
            {devices.map((d) => (
              <ListRow
                key={d.deviceId}
                leading={<Laptop className="text-muted" aria-hidden />}
                title={d.name}
                description={
                  <span title={[d.account?.email, d.loggedIn === null ? tr('accounts.deviceUnknownHint') : d.error].filter(Boolean).join(' · ') || undefined}>
                    {[
                      d.account?.email,
                      d.account?.plan ? tr('accounts.planOnly', { plan: d.account.plan }) : null,
                      d.loggedIn === null ? tr('accounts.deviceUnknownHint') : d.error,
                      d.checkedAt ? tr('accounts.deviceChecked', { when: relativeTime(d.checkedAt) }) : null,
                    ]
                      .filter(Boolean)
                      .join(' · ')}
                  </span>
                }
                meta={
                  <span className="flex flex-col items-end gap-1 sm:flex-row sm:items-center sm:gap-1.5">
                    {d.loggedIn === true ? (
                      <Badge tone="success">{tr('accounts.deviceSignedIn')}</Badge>
                    ) : d.loggedIn === false ? (
                      <Badge tone="warning">{tr('accounts.deviceSignedOut')}</Badge>
                    ) : (
                      <Badge>
                        <CircleHelp aria-hidden />
                        {tr('accounts.deviceUnknown')}
                      </Badge>
                    )}
                    {d.online ? (
                      <Badge tone="info">{tr('accounts.deviceOnline')}</Badge>
                    ) : (
                      <Badge>
                        <WifiOff aria-hidden />
                        {tr('accounts.deviceOffline')}
                      </Badge>
                    )}
                  </span>
                }
              />
            ))}
          </ListGroup>
          {!anySignedIn && <p className="text-sm text-pretty text-muted">{tr('accounts.notOnDevice', { provider: provider.name })}</p>}
        </>
      )}
    </div>
  );
}

function ServerLoginNotice({ provider, status }: { provider: ProviderInfo; status: ProviderAccountStatus }) {
  const removeServerLogin = useRemoveServerLogin(provider.id);
  const [confirm, setConfirm] = useState(false);
  if (!status.serverLogin?.stored) return null;
  return (
    <div className="flex flex-wrap items-start gap-x-3 gap-y-2 rounded-xl bg-fill px-4 py-3 text-sm" data-testid="server-login-notice">
      <span className="grid size-8 shrink-0 place-items-center text-muted" aria-hidden>
        <Server className="size-4" />
      </span>
      <div className="min-w-0 flex-1 basis-60 space-y-0.5">
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-medium">{tr('accounts.serverLoginStored', { provider: provider.name })}</span>
          <Badge tone="warning">{tr('accounts.deprecated')}</Badge>
        </div>
        <p className="text-xs text-pretty text-muted">{tr('accounts.serverLoginNote')}</p>
      </div>
      <Button variant="outline" icon={<Trash2 className="size-4" />} onClick={() => setConfirm(true)}>
        {tr('accounts.removeServerLogin')}
      </Button>
      <ConfirmDialog
        open={confirm}
        onClose={() => setConfirm(false)}
        danger
        loading={removeServerLogin.isPending}
        title={tr('accounts.removeServerLoginTitle', { provider: provider.name })}
        description={tr('accounts.removeServerLoginDescription')}
        confirmLabel={tr('accounts.removeServerLogin')}
        onConfirm={() =>
          removeServerLogin.mutate(undefined, {
            onSuccess: (res) => {
              setConfirm(false);
              toast.success(res.removed ? tr('accounts.serverLoginRemoved') : tr('accounts.serverLoginNotFound'));
            },
            onError: (err) => toast.error(tr('accounts.removeServerLoginFailed'), { description: errorMessage(err) }),
          })
        }
      />
    </div>
  );
}

function ProviderHead({ provider, chips, line }: { provider: ProviderInfo; chips: ReactNode; line?: ReactNode }) {
  return (
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
      <ProviderMark provider={provider} />
      <div className="min-w-0 flex-1 basis-48">
        <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
          <h3 className="text-sm font-semibold">{provider.name}</h3>
          {chips}
        </div>
        {line && <p className="truncate text-xs text-muted">{line}</p>}
      </div>
    </div>
  );
}

export function ProviderSection({ provider, uninstalled = false }: { provider: ProviderInfo; uninstalled?: boolean }) {
  const { hasRole } = useSession();
  const status = useProviderStatus(provider.id, provider.available);
  const update = useUpdateProvider();
  const s = status.data;
  const accounts = deviceAccounts(s?.devices ?? []);
  const manyAccounts = accounts.length > 1;

  if (!provider.available) {
    return (
      <section className="opacity-80">
        <ProviderHead provider={provider} chips={<Badge>{tr('accounts.soon')}</Badge>} line={provider.description} />
      </section>
    );
  }

  const notes = provider.changelog.find((c) => c.version === provider.latestVersion)?.notes;
  return (
    <section className="space-y-4" data-provider={provider.id}>
      <ProviderHead
        provider={provider}
        chips={
          <>
            <Badge title={tr('accounts.pluginVersion')}>v{provider.version}</Badge>
            {provider.status === 'experimental' && <Badge tone="warning">{tr('accounts.experimental')}</Badge>}
            {uninstalled && <Badge tone="warning">{tr('accounts.uninstalled')}</Badge>}
            {s?.connected && <Badge tone="success">{tr('accounts.connectedBadge')}</Badge>}
          </>
        }
        line={
          status.isLoading ? (
            tr('accounts.checking')
          ) : s?.connected && manyAccounts ? (
            <span title={tr('accounts.accountsHint')}>
              {tr('accounts.accountsCount', { count: accounts.length, provider: provider.name })}: {accounts.map((a) => a.email).join(', ')}
            </span>
          ) : s?.connected ? (
            <>
              {s.account?.email ?? tr('accounts.accountConnected')}
              {s.account?.plan && tr('accounts.plan', { plan: s.account.plan })}
              {s.account?.organization && <> · {s.account.organization}</>}
            </>
          ) : null
        }
      />

      {uninstalled && (
        <p className="text-sm text-pretty text-muted">
          {rich('accounts.uninstalledNote', {
            link: (
              <Link {...MARKETPLACE_PROVIDERS} className="font-medium text-accent-hover underline-offset-2 hover:underline dark:text-accent">
                {tr('accounts.installLink')}
              </Link>
            ),
          })}
        </p>
      )}

      {provider.updateAvailable && !uninstalled && (
        <ListGroup>
          <ListRow
            leading={<Download className="text-muted" aria-hidden />}
            title={rich('accounts.newVersion', { version: <strong>v{provider.latestVersion}</strong> })}
            description={notes}
            actionsVisible
            actions={
              hasRole('admin') ? (
                <Button
                  variant="secondary"
                  loading={update.isPending}
                  onClick={() =>
                    update.mutate(provider.id, {
                      onSuccess: (p) => toast.success(tr('accounts.updated', { name: p.name, version: p.version })),
                      onError: (err) => toast.error(tr('accounts.updateFailed'), { description: errorMessage(err) }),
                    })
                  }
                >
                  {tr('accounts.update')}
                </Button>
              ) : (
                <span className="text-xs text-muted">{tr('accounts.adminUpdates')}</span>
              )
            }
          />
        </ListGroup>
      )}

      {s && <DeviceLogins provider={provider} status={s} />}

      {s?.connected && manyAccounts && <p className="text-sm text-pretty text-muted">{tr('accounts.accountsHint')}</p>}

      {s?.connected && (manyAccounts ? accounts.map((a) => <Limits key={a.email} provider={provider} account={a} />) : <Limits provider={provider} />)}

      {s && <ServerLoginNotice provider={provider} status={s} />}
    </section>
  );
}

function MembersServerLogins() {
  const { hasRole } = useSession();
  const admin = hasRole('admin');
  const logins = useServerLogins(admin);
  const removeAll = useRemoveServerLogins();
  const [confirm, setConfirm] = useState(false);
  const count = Math.max(0, ...(logins.data ?? []).map((l) => l.members));
  if (!admin || count === 0) return null;
  return (
    <section className="flex flex-wrap items-start gap-x-3 gap-y-2 rounded-xl bg-fill px-4 py-3 text-sm" data-testid="members-server-logins">
      <span className="grid size-8 shrink-0 place-items-center text-muted" aria-hidden>
        <Server className="size-4" />
      </span>
      <div className="min-w-0 flex-1 basis-60 space-y-0.5">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="font-medium">{tr('accounts.adminTitle')}</h3>
          <Badge tone="warning">{tr('accounts.deprecated')}</Badge>
        </div>
        <p className="text-muted">{tr('accounts.adminCount', { count })}</p>
        <p className="text-xs text-pretty text-muted">{tr('accounts.serverLoginNote')}</p>
      </div>
      <Button variant="outline" icon={<Trash2 className="size-4" />} onClick={() => setConfirm(true)}>
        {tr('accounts.adminRemoveAll')}
      </Button>
      <ConfirmDialog
        open={confirm}
        onClose={() => setConfirm(false)}
        danger
        loading={removeAll.isPending}
        title={tr('accounts.adminRemoveTitle')}
        description={tr('accounts.adminRemoveDescription')}
        confirmLabel={tr('accounts.adminRemoveAll')}
        onConfirm={() =>
          removeAll.mutate(undefined, {
            onSuccess: (res) => {
              setConfirm(false);
              toast.success(tr('accounts.adminRemoved', { count: res.removed }));
            },
            onError: (err) => toast.error(tr('accounts.removeServerLoginFailed'), { description: errorMessage(err) }),
          })
        }
      />
    </section>
  );
}

function MoreInMarketplace() {
  return (
    <Link
      {...MARKETPLACE_PROVIDERS}
      className="group inline-flex items-center gap-2 rounded-lg px-1 py-1 text-sm font-medium text-accent-hover focus-visible:outline-2 focus-visible:outline-accent dark:text-accent"
    >
      <Store className="size-4" />
      <span className="underline-offset-2 group-hover:underline">{tr('accounts.more')}</span>
      <ArrowRight className="size-4 transition-transform group-hover:translate-x-0.5" />
    </Link>
  );
}

export function NoProviders() {
  const { hasRole } = useSession();
  const navigate = useNavigate();
  const admin = hasRole('admin');
  return (
    <ListEmpty
      title={tr('accounts.none')}
      icon={<Sparkles />}
      action={
        <Button variant="primary" icon={<Store className="size-4" />} onClick={() => void navigate(MARKETPLACE_PROVIDERS as never)}>
          {tr('accounts.more')}
        </Button>
      }
    >
      {admin ? tr('accounts.noneAdmin') : tr('accounts.noneMember')}
    </ListEmpty>
  );
}

export function AiAccountsPanel() {
  const providers = useProviders();
  const list = providers.data ?? [];
  const installed = list.filter((p) => p.installed !== false && p.available);
  const others = list.filter((p) => p.installed === false && p.available);
  const otherStatus = useQueries({ queries: others.map((p) => providerStatusQuery(p.id)) });
  const stillConnected = others.filter((_, i) => {
    const st = otherStatus[i]?.data;
    return Boolean(st?.serverLogin?.stored || (st?.source !== 'devices' && st?.connected));
  });
  const checkingOthers = installed.length === 0 && otherStatus.some((q) => q.isLoading);

  return (
    <ListSection title={tr('accounts.title')} description={tr('accounts.description')}>
      {providers.isLoading || checkingOthers ? (
        <div className="grid place-items-center py-10">
          <Spinner className="size-6" />
        </div>
      ) : providers.error ? (
        <p role="alert" className="rounded-xl bg-fill px-4 py-3 text-sm text-danger">
          {errorMessage(providers.error)}
        </p>
      ) : installed.length === 0 && stillConnected.length === 0 ? (
        <NoProviders />
      ) : (
        <div className="space-y-5">
          <div className="divide-y divide-border-faint [&>section]:py-6 [&>section:first-child]:pt-2 [&>section:last-child]:pb-0">
            {installed.map((p) => (
              <ProviderSection key={p.id} provider={p} />
            ))}
            {stillConnected.map((p) => (
              <ProviderSection key={p.id} provider={p} uninstalled />
            ))}
          </div>
          <MembersServerLogins />
          <MoreInMarketplace />
        </div>
      )}
    </ListSection>
  );
}
