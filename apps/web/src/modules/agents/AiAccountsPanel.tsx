import { useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { Check, Copy, Download, ExternalLink, LogOut, RefreshCw, Sparkles } from 'lucide-react';
import { platform, useSession } from '@/shell';
import { Badge, Button, Card, CardHeader, ConfirmDialog, Dialog, Field, Input, Spinner, toast } from '@/ui';
import { agentKeys, refreshLimits, useProviderLimits, useProviderLogin, useProviders, useProviderStatus, useUpdateProvider } from './api';
import { LimitBar } from './components';
import { relativeTime } from './format';
import type { ProviderInfo, ProviderLoginStart } from './types';

function ProviderMark({ provider }: { provider: ProviderInfo }) {
  return (
    <span className="grid size-10 shrink-0 place-items-center rounded-xl bg-accent-soft text-lg font-bold text-accent-hover dark:text-accent" aria-hidden>
      {provider.id === 'claude' ? <Sparkles className="size-5" /> : provider.name.slice(0, 1)}
    </span>
  );
}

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

  useEffect(() => {
    if (!open) return;
    setLogin(null);
    setCode('');
    start.mutate(undefined, {
      onSuccess: (l) => setLogin(l),
      onError: (err) => toast.error('Nie udało się rozpocząć logowania', { description: (err as Error).message }),
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);

  const submit = () => {
    if (!login || !code.trim()) return;
    complete.mutate(
      { loginId: login.loginId, code: code.trim() },
      {
        onSuccess: (status) => {
          toast.success(`Połączono konto ${provider.name}`, { description: status.account?.email });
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
      title={`Połącz konto ${provider.name}`}
      description="Zaloguj się w przeglądarce swoim kontem, a potem wklej tutaj kod, który pokaże strona."
      footer={
        <>
          <Button variant="ghost" onClick={onClose} disabled={complete.isPending}>
            Anuluj
          </Button>
          <Button variant="primary" onClick={submit} loading={complete.isPending} disabled={!login || !code.trim() || expired}>
            Połącz
          </Button>
        </>
      }
    >
      {start.isPending || (!login && !start.isError) ? (
        <div className="flex items-center gap-3 py-6 text-sm text-muted">
          <Spinner className="size-5" /> Przygotowuję logowanie…
        </div>
      ) : start.isError ? (
        <div className="space-y-3">
          <p className="text-sm text-danger">{(start.error as Error).message}</p>
          <Button variant="outline" icon={<RefreshCw className="size-4" />} onClick={() => start.mutate(undefined, { onSuccess: (l) => setLogin(l) })}>
            Spróbuj ponownie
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
              <p className="text-sm font-medium">1. Otwórz stronę logowania</p>
              <div className="flex flex-wrap gap-2">
                <Button type="button" variant="primary" icon={<ExternalLink className="size-4" />} onClick={() => void platform.openExternal(login.url)}>
                  Otwórz w przeglądarce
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
                  {copied ? 'Skopiowano' : 'Kopiuj link'}
                </Button>
              </div>
              <p className="truncate text-xs text-subtle" title={login.url}>
                {login.url}
              </p>
            </li>
            <li>
              <Field
                label="2. Wklej kod ze strony"
                error={complete.isError ? (complete.error as Error).message : expired ? 'Logowanie wygasło — zamknij okno i zacznij od nowa.' : undefined}
                help={login.instructions ?? `Kod jest ważny jeszcze ${left}.`}
              >
                {(p) => <Input {...p} value={code} onChange={(e) => setCode(e.target.value)} placeholder="Wklej kod autoryzacyjny" autoComplete="off" spellCheck={false} className="font-mono" data-autofocus />}
              </Field>
            </li>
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
      toast.error('Nie udało się odświeżyć limitów', { description: (err as Error).message });
    } finally {
      setRefreshing(false);
    }
  };
  return (
    <div className="space-y-3 border-t border-border p-4">
      <div className="flex items-center justify-between gap-2">
        <h4 className="text-sm font-semibold">Limity planu</h4>
        <Button size="sm" variant="ghost" icon={<RefreshCw className={refreshing ? 'size-4 animate-spin' : 'size-4'} />} onClick={() => void refresh()} disabled={refreshing}>
          Odśwież
        </Button>
      </div>
      {limits.isLoading ? (
        <Spinner />
      ) : limits.error ? (
        <p className="text-sm text-muted">{(limits.error as Error).message}</p>
      ) : !limits.data || limits.data.windows.length === 0 ? (
        <p className="text-sm text-muted">Brak informacji o limitach dla tego konta.</p>
      ) : (
        <>
          <div className="grid gap-4 sm:grid-cols-2">
            {limits.data.windows.map((w) => (
              <LimitBar key={w.id} window={w} />
            ))}
          </div>
          <p className="text-xs text-subtle">
            Odczyt {relativeTime(limits.data.fetchedAt)}
            {limits.data.stale && <span className="text-warning"> · nie udało się odświeżyć, pokazuję ostatni odczyt</span>}
          </p>
        </>
      )}
    </div>
  );
}

function ProviderCard({ provider }: { provider: ProviderInfo }) {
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
              <Badge>Wkrótce</Badge>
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
            <Badge title="Wersja pluginu providera">v{provider.version}</Badge>
            {provider.status === 'experimental' && <Badge tone="warning">Eksperymentalny</Badge>}
            {s?.connected && <Badge tone="success">Połączono</Badge>}
          </div>
          {status.isLoading ? (
            <p className="mt-1 text-sm text-muted">Sprawdzam połączenie…</p>
          ) : s?.connected ? (
            <p className="mt-1 text-sm text-muted">
              {s.account?.email ?? 'Konto połączone'}
              {s.account?.plan && <> · plan {s.account.plan}</>}
              {s.account?.organization && <> · {s.account.organization}</>}
            </p>
          ) : (
            <p className="mt-1 text-sm text-muted">{s?.error ?? 'Nie połączono. Agenci uruchamiani przez Ciebie będą korzystać z tego konta i jego limitów.'}</p>
          )}
        </div>
        <div className="flex w-full flex-wrap gap-2 sm:w-auto">
          {s?.connected ? (
            <Button variant="outline" icon={<LogOut className="size-4" />} onClick={() => setConfirmLogout(true)}>
              Wyloguj
            </Button>
          ) : (
            <Button variant="primary" onClick={() => setLoggingIn(true)} disabled={status.isLoading}>
              Połącz konto {provider.name}
            </Button>
          )}
        </div>
      </div>

      {provider.updateAvailable && (
        <div className="flex flex-wrap items-center gap-3 border-t border-border bg-info-soft/30 px-4 py-3 text-sm">
          <Download className="size-4 text-info" />
          <span className="min-w-0 flex-1">
            Dostępna nowa wersja pluginu: <strong>v{provider.latestVersion}</strong>
            {provider.changelog.find((c) => c.version === provider.latestVersion)?.notes && <span className="block text-xs text-muted">{provider.changelog.find((c) => c.version === provider.latestVersion)?.notes}</span>}
          </span>
          {hasRole('admin') ? (
            <Button
              size="sm"
              variant="primary"
              loading={update.isPending}
              onClick={() =>
                update.mutate(provider.id, {
                  onSuccess: (p) => toast.success(`Zaktualizowano ${p.name} do v${p.version}`),
                  onError: (err) => toast.error('Aktualizacja nie powiodła się', { description: (err as Error).message }),
                })
              }
            >
              Aktualizuj
            </Button>
          ) : (
            <span className="text-xs text-muted">Aktualizację instaluje administrator.</span>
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
        title={`Wylogować konto ${provider.name}?`}
        description="Agenci nie będą mogli działać w Twoim imieniu, dopóki nie połączysz konta ponownie."
        confirmLabel="Wyloguj"
        onConfirm={() =>
          logout.mutate(undefined, {
            onSuccess: () => {
              setConfirmLogout(false);
              toast.success('Wylogowano');
            },
            onError: (err) => toast.error('Nie udało się wylogować', { description: (err as Error).message }),
          })
        }
      />
    </Card>
  );
}

/** Settings → Konta AI */
export function AiAccountsPanel() {
  const providers = useProviders();
  return (
    <div className="space-y-4">
      <Card>
        <CardHeader
          title="Konta AI"
          description="Agenci uruchamiani przez Ciebie (na czacie, w workflow i automatyzacjach, których jesteś właścicielem) działają na Twoim koncie i zużywają Twoje limity."
        />
      </Card>
      {providers.isLoading ? (
        <div className="grid place-items-center py-10">
          <Spinner className="size-6" />
        </div>
      ) : providers.error ? (
        <Card className="p-4 text-sm text-danger">{(providers.error as Error).message}</Card>
      ) : (
        providers.data?.map((p) => <ProviderCard key={p.id} provider={p} />)
      )}
    </div>
  );
}
