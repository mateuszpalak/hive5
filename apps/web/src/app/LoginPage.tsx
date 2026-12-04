import { authConfigResponseSchema } from '@hive/contracts';
import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { FlaskConical, Server } from 'lucide-react';
import { api } from '@/lib/api';
import { devLogin, fetchSetupStatus, loginWithGoogle, watchLateNativeLogin } from '@/lib/auth';
import { coreKeys } from '@/lib/query';
import { platform } from '@/platform';
import { Button, Field, Input, Spinner, toast } from '@/ui';
import { markOfferHostRunner } from './AddDevice';
import { AdminSetupForm } from './first-run/AdminSetupForm';
import { firstRunMessages } from './first-run/messages';
import { PasswordLoginForm } from './first-run/PasswordLoginForm';
import { knownSetupToken, savePendingSetupToken } from './first-run/setup-token';
import { Logo } from './Logo';
import { shellMessages } from './messages';

function GoogleIcon() {
  return (
    <svg viewBox="0 0 48 48" className="size-5" aria-hidden>
      <path
        fill="#FFC107"
        d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34.1 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z"
      />
      <path fill="#FF3D00" d="M6.3 14.7l6.6 4.8C14.7 15.1 19 12 24 12c3.1 0 5.8 1.2 7.9 3.1l5.7-5.7C34.1 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z" />
      <path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2C29.2 35.1 26.7 36 24 36c-5.2 0-9.6-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z" />
      <path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z" />
    </svg>
  );
}

export function LoginPage({ onChangeServer }: { onChangeServer?: () => void }) {
  const { t } = shellMessages.useT();
  const qc = useQueryClient();
  const fr = firstRunMessages.useT().t;
  const config = useQuery({ queryKey: coreKeys.authConfig, queryFn: () => api.get('/auth/config', authConfigResponseSchema, { noOrg: true }) });
  // PLQ-527 (D50): a server without users asks for its first admin instead of a sign-in
  const setup = useQuery({ queryKey: coreKeys.setupStatus, queryFn: fetchSetupStatus, retry: false });
  const needsSetup = setup.data?.needsSetup === true;
  const token = useQuery({
    queryKey: [...coreKeys.setupStatus, 'known-token', platform.serverUrl()],
    queryFn: () => knownSetupToken().catch(() => null),
    enabled: needsSetup,
    retry: false,
    staleTime: Infinity,
    gcTime: 0,
  });
  const [busy, setBusy] = useState<'google' | 'dev' | null>(null);
  const [email, setEmail] = useState('');
  const [name, setName] = useState('');
  const params = new URLSearchParams(window.location.search);
  const urlError = params.get('error');

  const afterLogin = async () => {
    await qc.invalidateQueries({ queryKey: coreKeys.me });
  };
  const afterSetup = async (sshHost?: string) => {
    // PLQ-577 (D60, h3): the first screen after setup offers this server's host as the admin's runner
    // (PLQ-588: over SSH to the host the VPS wizard installed the server on, its key already trusted;
    // PLQ-591: or the host the form's own SSH dialog read the token from)
    markOfferHostRunner(sshHost ?? (token.data?.from === 'ssh' ? token.data.host : undefined));
    await qc.invalidateQueries({ queryKey: coreKeys.setupStatus });
    await qc.invalidateQueries({ queryKey: coreKeys.authConfig });
    await afterLogin();
  };
  const alreadySetUp = () => {
    toast.info(fr('error.alreadySetUp'));
    void qc.invalidateQueries({ queryKey: coreKeys.setupStatus });
    void qc.invalidateQueries({ queryKey: coreKeys.authConfig });
  };
  const password = config.data?.password === true;
  // D50: Google is optional; with password sign-in available an unconfigured Google button is noise
  const showGoogle = Boolean(config.data?.google) || !password;

  // PLQ-583 (D64), desktop: a hive5://setup link for this server fills the admin form's token; one
  // for another server is kept for that server and the person is told where it belongs
  useEffect(
    () =>
      platform.onSetupLink((link) => {
        savePendingSetupToken(link.serverUrl, link.token, 'link');
        if (link.serverUrl === platform.serverUrl()) void qc.invalidateQueries({ queryKey: coreKeys.setupStatus });
        else toast.info(firstRunMessages.t('setupLink.otherServer', { url: link.serverUrl }));
      }),
    [qc],
  );

  // desktop: a hive5://auth code delivered after a relaunch / outside the waiting login
  useEffect(
    () =>
      watchLateNativeLogin((error) => {
        if (error) toast.error(shellMessages.t('login.failed'), { description: error });
        else void qc.invalidateQueries({ queryKey: coreKeys.me });
      }),
    [qc],
  );

  async function google() {
    setBusy('google');
    try {
      await loginWithGoogle();
      if (platform.isNative) await afterLogin();
    } catch (err) {
      toast.error(t('login.failed'), { description: (err as Error).message });
    } finally {
      if (platform.isNative) setBusy(null);
    }
  }

  async function dev(e: React.FormEvent) {
    e.preventDefault();
    setBusy('dev');
    try {
      await devLogin(email, name || undefined);
      await afterLogin();
    } catch (err) {
      toast.error(t('login.failed'), { description: (err as Error).message });
    } finally {
      setBusy(null);
    }
  }

  return (
    <div className="grid min-h-full place-items-center bg-[radial-gradient(ellipse_at_top,var(--color-accent-soft),transparent_60%)] p-4 safe-area-pad">
      <div className="w-full max-w-sm space-y-6">
        <div className="flex flex-col items-center gap-3 text-center">
          <Logo className="size-14" />
          <div>
            <h1 className="text-2xl font-semibold tracking-tight">{needsSetup ? fr('title') : t('login.title')}</h1>
            <p className="mt-1 text-sm text-muted">{t('login.tagline')}</p>
          </div>
        </div>

        <div className="space-y-4 rounded-2xl border border-border bg-surface p-6 shadow-pop">
          {config.isLoading || setup.isLoading || (needsSetup && token.isLoading) ? (
            <div className="flex justify-center py-4">
              <Spinner className="size-5 text-accent" />
            </div>
          ) : needsSetup ? (
            <AdminSetupForm key={token.dataUpdatedAt} knownToken={token.data ?? null} onDone={afterSetup} onAlreadySetUp={alreadySetUp} />
          ) : config.isError ? (
            <p className="text-center text-sm text-danger">{t('login.cannotConnect')}</p>
          ) : (
            <>
              {password && <PasswordLoginForm onDone={afterLogin} />}
              {password && showGoogle && (
                <div className="flex items-center gap-3 text-xs text-muted" aria-hidden>
                  <span className="h-px flex-1 bg-border" />
                  {fr('password.or')}
                  <span className="h-px flex-1 bg-border" />
                </div>
              )}
              {showGoogle && (
                <Button variant="outline" size="lg" className="w-full" onClick={google} loading={busy === 'google'} disabled={!config.data?.google} icon={<GoogleIcon />}>
                  {t('login.google')}
                </Button>
              )}
              {busy === 'google' && platform.isNative && <p className="text-center text-xs text-muted">{t('login.finishInBrowser')}</p>}
              {showGoogle && !config.data?.google && <p className="text-center text-xs text-muted">{t('login.googleMissing')}</p>}
              {urlError && <p className="text-center text-sm text-danger">{t('login.failedWith', { error: urlError })}</p>}

              {config.data?.devLogin && (
                <form onSubmit={dev} className="space-y-3 border-t border-border pt-4">
                  <p className="flex items-center gap-1.5 text-xs font-medium text-warning">
                    <FlaskConical className="size-3.5" /> {t('login.dev')}
                  </p>
                  <Field label={t('login.email')}>
                    {(p) => <Input {...p} type="email" required value={email} onChange={(e) => setEmail(e.target.value)} placeholder={t('login.emailPlaceholder')} />}
                  </Field>
                  <Field label={t('login.name')}>{(p) => <Input {...p} value={name} onChange={(e) => setName(e.target.value)} />}</Field>
                  <Button type="submit" variant="secondary" className="w-full" loading={busy === 'dev'}>
                    {t('login.enter')}
                  </Button>
                </form>
              )}
            </>
          )}
        </div>

        {platform.isNative && (
          <button type="button" onClick={onChangeServer} className="mx-auto flex items-center gap-1.5 text-xs text-muted hover:text-fg">
            <Server className="size-3.5" /> {platform.serverUrl()} · {t('login.changeServer')}
          </button>
        )}
      </div>
    </div>
  );
}
