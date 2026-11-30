import { useEffect, useState } from 'react';
import { useQueries, useQueryClient } from '@tanstack/react-query';
import { Link, useNavigate } from '@tanstack/react-router';
import { ArrowRight, Check, Copy, Download, ExternalLink, LogOut, RefreshCw, Sparkles, Store } from 'lucide-react';
import { platform, slotEntries, useSession } from '@/shell';
import { Badge, Button, Card, CardHeader, ConfirmDialog, Dialog, EmptyState, Field, Input, LimitMeter, Spinner, toast } from '@/ui';
import { agentKeys, providerStatusQuery, refreshLimits, useProviderLimits, useProviderLogin, useProviders, useProviderStatus, useUpdateProvider } from './api';
import { relativeTime } from './format';
import type { ProviderInfo, ProviderLoginStart } from './types';
import { profileMessages } from './profile.messages';

const { t: tr, rich } = profileMessages;

/** The marketplace's own logo (slot `catalog.icon`), so Konta AI and the Marketplace always match. */
function ProviderMark({ provider }: { provider: ProviderInfo }) {
  const Logo = slotEntries('catalog.icon')[0]?.component;
  if (Logo) return <Logo kind="provider" slug={provider.id} icon={provider.icon ?? null} />;
  return (
    <span className="grid size-11 shrink-0 place-items-center rounded-xl border border-border bg-surface-2 text-muted" aria-hidden>
      <Sparkles className="size-6" />
    </span>
  );
}

const MARKETPLACE_PROVIDERS = { to: '/marketplace', search: { tab: 'provider' } as never };

function useCountdown(expiresAt: string | null): string {
  const [now, setNow] = useState(Date.now());
  useEffect(() => {
    if (!expiresAt) return;
    const t = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(t);
  }, [expiresAt]);
  if (!expiresAt) return '';
  const left = Math.max(0, Date.parse(expiresAt) - now);
  const m = Math.floor(left / 60_000);
  const s = Math.floor((left % 60_000) / 1000);
  return `${m}:${String(s).padStart(2, '0')}`;
}

/** Two-step sign-in: open the provider page, paste the code it shows. */
export function LoginDialog({ provider, open, onClose }: { provider: ProviderInfo; open: boolean; onClose: () => void }) {
  const { start, complete } = useProviderLogin(provider.id);
  const [login, setLogin] = useState<ProviderLoginStart | null>(null);
  const [code, setCode] = useState('');
  const [copied, setCopied] = useState(false);
  const left = useCountdown(login?.expiresAt ?? null);
  const expired = login !== null && left === '0:00';
  /** Codex: the user types `userCode` on the provider page, Hive5 only waits for the confirmation */
  const deviceCode = login?.mode === 'device_code';
  const [codeCopied, setCodeCopied] = useState(false);

  useEffect(() => {
    if (!open) return;
    setLogin(null);
    setCode('');
    start.mutate(undefined, {
      onSuccess: (l) => setLogin(l),
      onError: (err) => toast.error(tr('accounts.loginFailed'), { description: (err as Error).message }),
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const submit = () => {
    if (!login || (!deviceCode && !code.trim())) return;
    complete.mutate(
      { loginId: login.loginId, code: deviceCode ? 'device_code' : code.trim() },
      {
        onSuccess: (status) => {
          toast.success(tr('accounts.connected', { provider: provider.name }), { description: status.account?.email });
          onClose();
        },
      },
    );
  };

  return (
    <Dialog
      open={open}
      onClose={onClose}
      persistent={complete.isPending}
      title={tr('accounts.connectTitle', { provider: provider.name })}
      description={deviceCode ? tr('accounts.deviceHelp') : tr('accounts.codeHelp')}
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={complete.isPending}>
            {tr('cancel')}
          </Button>
          <Button variant="primary" onClick={submit} loading={complete.isPending} disabled={!login || (!deviceCode && !code.trim()) || expired}>
            {deviceCode ? tr('accounts.doneCheck') : tr('accounts.connect')}
          </Button>
        </>
      }
    >
      {start.isPending || (!login && !start.isError) ? (
        <div className="flex items-center gap-3 py-6 text-sm text-muted">
          <Spinner className="size-5" /> {tr('accounts.preparing')}
        </div>
      ) : start.isError ? (
        <div className="space-y-3">
          <p className="text-sm text-danger">{(start.error as Error).message}</p>
          <Button variant="outline" icon={<RefreshCw className="size-4" />} onClick={() => start.mutate(undefined, { onSuccess: (l) => setLogin(l) })}>
            {tr('tryAgain')}
          </Button>
        </div>
      ) : login ? (
        <form
          className="space-y-5"
          onSubmit={(e) => {
            e.preventDefault();
            submit();
          }}
        >
          <ol className="space-y-5">
            <li className="space-y-2">
              <p className="text-sm font-medium">{tr('accounts.step1')}</p>
              <div className="flex flex-wrap gap-2">
                <Button type="button" variant="primary" icon={<ExternalLink className="size-4" />} onClick={() => void platform.openExternal(login.url)}>
                  {tr('accounts.openBrowser')}
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  icon={copied ? <Check className="size-4" /> : <Copy className="size-4" />}
                  onClick={() =>
                    void navigator.clipboard?.writeText(login.url).then(() => {
                      setCopied(true);
                      setTimeout(() => setCopied(false), 2000);
                    })
                  }
                >
                  {copied ? tr('copied') : tr('accounts.copyLink')}
                </Button>
              </div>
              <p className="truncate text-xs text-subtle" title={login.url}>
                {login.url}
              </p>
            </li>
            {deviceCode ? (
              <li className="space-y-2">
                <p className="text-sm font-medium">{tr('accounts.step2Device')}</p>
                <div className="flex flex-wrap items-center gap-2">
                  <code className="rounded-lg border border-border bg-surface-2 px-3 py-2 font-mono text-lg tracking-widest select-all" data-testid="device-code">
                    {login.userCode}
                  </code>
                  <Button
                    type="button"
                    variant="outline"
                    icon={codeCopied ? <Check className="size-4" /> : <Copy className="size-4" />}
                    onClick={() =>
                      void navigator.clipboard?.writeText(login.userCode ?? '').then(() => {
                        setCodeCopied(true);
                        setTimeout(() => setCodeCopied(false), 2000);
                      })
                    }
                  >
                    {codeCopied ? tr('copied') : tr('accounts.copyCode')}
                  </Button>
                </div>
                <p className={complete.isError || expired ? 'text-xs text-danger' : 'text-xs text-muted'} role={complete.isError ? 'alert' : undefined}>
                  {complete.isError ? (complete.error as Error).message : expired ? tr('accounts.codeExpired') : tr('accounts.step3', { left })}
                </p>
              </li>
            ) : (
              <li>
                <Field
                  label={tr('accounts.step2')}
                  error={complete.isError ? (complete.error as Error).message : expired ? tr('accounts.loginExpired') : undefined}
                  help={login.instructions ?? tr('accounts.validFor', { left })}
                >
                  {(p) => (
                    <Input
                      {...p}
                      value={code}
                      onChange={(e) => setCode(e.target.value)}
                      placeholder={tr('accounts.codePlaceholder')}
                      autoComplete="off"
                      spellCheck={false}
                      className="font-mono"
                      data-autofocus
                    />
                  )}
                </Field>
              </li>
            )}
          </ol>
        </form>
      ) : null}
    </Dialog>
  );
}

function Limits({ provider }: { provider: ProviderInfo }) {
  const qc = useQueryClient();
  const limits = useProviderLimits(provider.id, true);
  const [refreshing, setRefreshing] = useState(false);
  const refresh = async () => {
    setRefreshing(true);
    try {
      qc.setQueryData(agentKeys.providerLimits(provider.id), await refreshLimits(provider.id));
    } catch (err) {
      toast.error(tr('accounts.limitsFailed'), { description: (err as Error).message });
    } finally {
      setRefreshing(false);
    }
  };
  return (
    <div className="space-y-3 border-t border-border p-4">
      <div className="flex items-center justify-between gap-2">
        <h4 className="text-sm font-semibold">{tr('accounts.limits')}</h4>
        <Button size="sm" variant="ghost" icon={<RefreshCw className={refreshing ? 'size-4 animate-spin' : 'size-4'} />} onClick={() => void refresh()} disabled={refreshing}>
          {tr('refresh')}
        </Button>
      </div>
      {limits.isLoading ? (
        <Spinner />
      ) : limits.error ? (
        <p className="text-sm text-muted">{(limits.error as Error).message}</p>
      ) : !limits.data || limits.data.windows.length === 0 ? (
        <p className="text-sm text-muted">{tr('accounts.noLimits')}</p>
      ) : (
        <>
          <div className="grid gap-4 sm:grid-cols-2">
            {limits.data.windows.map((w) => (
              <LimitMeter key={w.id} label={w.label} usedPercent={w.usedPercent} resetsAt={w.resetsAt} />
            ))}
          </div>
          <p className="text-xs text-subtle">
            {tr('accounts.readAt', { when: relativeTime(limits.data.fetchedAt) })}
            {limits.data.stale && <span className="text-warning">{tr('accounts.stale')}</span>}
          </p>
        </>
      )}
    </div>
  );
}

/** `uninstalled`: the org removed the provider from the marketplace, but this user's account is still connected. */
function ProviderCard({ provider, uninstalled = false }: { provider: ProviderInfo; uninstalled?: boolean }) {
  const { hasRole } = useSession();
  const status = useProviderStatus(provider.id, provider.available);
  const { logout } = useProviderLogin(provider.id);
  const update = useUpdateProvider();
  const [loggingIn, setLoggingIn] = useState(false);
  const [confirmLogout, setConfirmLogout] = useState(false);
  const s = status.data;

  if (!provider.available) {
    return (
      <Card className="opacity-80">
        <div className="flex items-start gap-3 p-4">
          <ProviderMark provider={provider} />
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="font-semibold">{provider.name}</h3>
              <Badge>{tr('accounts.soon')}</Badge>
            </div>
            <p className="mt-0.5 text-sm text-muted">{provider.description}</p>
          </div>
        </div>
      </Card>
    );
  }

  return (
    <Card>
      <div className="flex flex-wrap items-start gap-3 p-4">
        <ProviderMark provider={provider} />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="font-semibold">{provider.name}</h3>
            <Badge title={tr('accounts.pluginVersion')}>v{provider.version}</Badge>
            {provider.status === 'experimental' && <Badge tone="warning">{tr('accounts.experimental')}</Badge>}
            {uninstalled && <Badge tone="warning">{tr('accounts.uninstalled')}</Badge>}
            {s?.connected && <Badge tone="success">{tr('accounts.connectedBadge')}</Badge>}
          </div>
          {status.isLoading ? (
            <p className="mt-1 text-sm text-muted">{tr('accounts.checking')}</p>
          ) : s?.connected ? (
            <p className="mt-1 text-sm text-muted">
              {s.account?.email ?? tr('accounts.accountConnected')}
              {s.account?.plan && tr('accounts.plan', { plan: s.account.plan })}
              {s.account?.organization && <> · {s.account.organization}</>}
            </p>
          ) : (
            <p className="mt-1 text-sm text-muted">{s?.error ?? tr('accounts.notConnected')}</p>
          )}
        </div>
        <div className="flex w-full flex-wrap gap-2 sm:w-auto">
          {s?.connected ? (
            <Button variant="outline" icon={<LogOut className="size-4" />} onClick={() => setConfirmLogout(true)}>
              {tr('accounts.logout')}
            </Button>
          ) : (
            <Button variant="primary" onClick={() => setLoggingIn(true)} disabled={status.isLoading}>
              {tr('accounts.connectAccount', { provider: provider.name })}
            </Button>
          )}
        </div>
      </div>

      {uninstalled && (
        <p className="border-t border-border bg-surface-2 px-4 py-3 text-sm text-pretty text-muted">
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
        <div className="flex flex-wrap items-center gap-3 border-t border-border bg-info-soft/30 px-4 py-3 text-sm">
          <Download className="size-4 text-info" />
          <span className="min-w-0 flex-1">
            {rich('accounts.newVersion', { version: <strong>v{provider.latestVersion}</strong> })}
            {provider.changelog.find((c) => c.version === provider.latestVersion)?.notes && (
              <span className="block text-xs text-muted">{provider.changelog.find((c) => c.version === provider.latestVersion)?.notes}</span>
            )}
          </span>
          {hasRole('admin') ? (
            <Button
              size="sm"
              variant="primary"
              loading={update.isPending}
              onClick={() =>
                update.mutate(provider.id, {
                  onSuccess: (p) => toast.success(tr('accounts.updated', { name: p.name, version: p.version })),
                  onError: (err) => toast.error(tr('accounts.updateFailed'), { description: (err as Error).message }),
                })
              }
            >
              {tr('accounts.update')}
            </Button>
          ) : (
            <span className="text-xs text-muted">{tr('accounts.adminUpdates')}</span>
          )}
        </div>
      )}

      {s?.connected && <Limits provider={provider} />}

      <LoginDialog provider={provider} open={loggingIn} onClose={() => setLoggingIn(false)} />
      <ConfirmDialog
        open={confirmLogout}
        onClose={() => setConfirmLogout(false)}
        danger
        loading={logout.isPending}
        title={tr('accounts.logoutTitle', { provider: provider.name })}
        description={tr('accounts.logoutDescription')}
        confirmLabel={tr('accounts.logout')}
        onConfirm={() =>
          logout.mutate(undefined, {
            onSuccess: () => {
              setConfirmLogout(false);
              toast.success(tr('accounts.loggedOut'));
            },
            onError: (err) => toast.error(tr('accounts.logoutFailed'), { description: (err as Error).message }),
          })
        }
      />
    </Card>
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

function NoProviders() {
  const { hasRole } = useSession();
  const navigate = useNavigate();
  const admin = hasRole('admin');
  return (
    <Card>
      <EmptyState
        icon={<Sparkles />}
        title={tr('accounts.none')}
        description={admin ? tr('accounts.noneAdmin') : tr('accounts.noneMember')}
        action={
          <Button variant="primary" icon={<Store className="size-4" />} onClick={() => void navigate(MARKETPLACE_PROVIDERS as never)}>
            {tr('accounts.more')}
          </Button>
        }
      />
    </Card>
  );
}

/**
 * Settings → AI accounts: providers installed in the org's marketplace. A provider that is not (or no
 * longer) installed stays listed only while this user's account on it is connected, so it can still
 * be signed out of; everything else lives in the Marketplace.
 */
export function AiAccountsPanel() {
  const providers = useProviders();
  const list = providers.data ?? [];
  const installed = list.filter((p) => p.installed !== false && p.available);
  const others = list.filter((p) => p.installed === false && p.available);
  const otherStatus = useQueries({ queries: others.map((p) => providerStatusQuery(p.id)) });
  const stillConnected = others.filter((_, i) => otherStatus[i]?.data?.connected);
  const checkingOthers = installed.length === 0 && otherStatus.some((q) => q.isLoading);

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader title={tr('accounts.title')} description={tr('accounts.description')} />
      </Card>
      {providers.isLoading || checkingOthers ? (
        <div className="grid place-items-center py-10">
          <Spinner className="size-6" />
        </div>
      ) : providers.error ? (
        <Card className="p-4 text-sm text-danger">{(providers.error as Error).message}</Card>
      ) : installed.length === 0 && stillConnected.length === 0 ? (
        <NoProviders />
      ) : (
        <>
          {installed.map((p) => (
            <ProviderCard key={p.id} provider={p} />
          ))}
          {stillConnected.map((p) => (
            <ProviderCard key={p.id} provider={p} uninstalled />
          ))}
          <MoreInMarketplace />
        </>
      )}
    </div>
  );
}
