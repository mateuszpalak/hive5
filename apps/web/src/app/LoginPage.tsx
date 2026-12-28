import { authConfigResponseSchema, errorMessage } from '@hive/contracts';
import { useEffect, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { FlaskConical } from 'lucide-react';
import { api } from '@/lib/api';
import { devLogin, fetchSetupStatus, loginWithGoogle, watchLateNativeLogin } from '@/lib/auth';
import { coreKeys } from '@/lib/query';
import { platform } from '@/platform';
import { Button, Field, Input, Spinner, toast } from '@/ui';
import { markOfferHostRunner } from './offer-host-runner';
import { AdminSetupForm } from './first-run/AdminSetupForm';
import { pendingInviteToken, savePendingInviteToken } from './first-run/invite-token';
import { firstRunMessages } from './first-run/messages';
import { PasswordLoginForm } from './first-run/PasswordLoginForm';
import { PasswordSignupForm } from './first-run/PasswordSignupForm';
import { knownSetupToken, savePendingSetupToken } from './first-run/setup-token';
import { BrandPanel, ServerLine } from './brand/BrandPanel';
import { brandMessages } from './brand/messages';
import { AppMark, FlyingBee } from './brand/AppIcon';
import { shellMessages } from './messages';

function GoogleIcon() {
  return (
    <svg viewBox="0 0 48 48" className="size-4.5" aria-hidden>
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
  const b = brandMessages.useT().t;
  const config = useQuery({ queryKey: coreKeys.authConfig, queryFn: () => api.get('/auth/config', authConfigResponseSchema, { noOrg: true }) });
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
  const [invite, setInvite] = useState(pendingInviteToken);
  const [signingUp, setSigningUp] = useState(invite !== null);
  const params = new URLSearchParams(window.location.search);
  const urlError = params.get('error');

  const afterLogin = async () => {
    await qc.invalidateQueries({ queryKey: coreKeys.me });
  };
  const afterSetup = async (sshHost?: string) => {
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
  const signup = password && config.data?.signup === true;
  const showGoogle = Boolean(config.data?.google) || !password;

  useEffect(
    () =>
      platform.onJoinLink((link) => {
        if (link.inviteToken) savePendingInviteToken(link.serverUrl, link.inviteToken);
        if (link.serverUrl !== platform.serverUrl()) {
          toast.info(firstRunMessages.t('inviteLink.otherServer', { url: link.serverUrl }));
        } else if (link.inviteToken) {
          setInvite(link.inviteToken);
          setSigningUp(true);
        }
      }),
    [],
  );

  useEffect(
    () =>
      platform.onSetupLink((link) => {
        savePendingSetupToken(link.serverUrl, link.token, 'link');
        if (link.serverUrl === platform.serverUrl()) void qc.invalidateQueries({ queryKey: coreKeys.setupStatus });
        else toast.info(firstRunMessages.t('setupLink.otherServer', { url: link.serverUrl }));
      }),
    [qc],
  );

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
      toast.error(t('login.failed'), { description: errorMessage(err) });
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
      toast.error(t('login.failed'), { description: errorMessage(err) });
    } finally {
      setBusy(null);
    }
  }

  const loading = config.isLoading || setup.isLoading || (needsSetup && token.isLoading);
  return (
    <div className="flex min-h-full bg-bg text-ink safe-area-pad">
      <BrandPanel />
      <main className="flex min-w-0 flex-1 flex-col items-center justify-center px-4 py-10">
        <div className="flex w-full max-w-[22.5rem] flex-col gap-3.5">
          <div className="mb-2 flex items-center justify-between gap-3 lg:hidden">
            <AppMark />
            <FlyingBee className="size-16 shrink-0" />
          </div>
          <h1 className="text-2xl">{needsSetup ? fr('title') : t('login.title')}</h1>
          {platform.isNative ? <ServerLine failed={config.isError} onChange={onChangeServer} /> : <p className="text-muted lg:hidden">{t('login.tagline')}</p>}
          {loading ? (
            <div className="flex justify-center py-6">
              <Spinner className="size-5 text-honey" />
            </div>
          ) : needsSetup ? (
            <div className="mt-2">
              <AdminSetupForm knownToken={token.data ?? null} tokenRevision={token.dataUpdatedAt} onDone={afterSetup} onAlreadySetUp={alreadySetUp} />
            </div>
          ) : config.isError ? (
            <p className="text-danger">{t('login.cannotConnect')}</p>
          ) : (
            <>
              {showGoogle && (
                <Button
                  variant="secondary"
                  size="xl"
                  className="mt-2 h-control-field w-full rounded-lg"
                  onClick={google}
                  loading={busy === 'google'}
                  disabled={!config.data?.google}
                  icon={<GoogleIcon />}
                >
                  {t('login.google')}
                </Button>
              )}
              {showGoogle && !config.data?.google && <p className="text-center text-small text-muted">{t('login.googleMissing')}</p>}
              {password && showGoogle && (
                <div className="flex items-center gap-2.5 text-small text-subtle" aria-hidden>
                  <span className="h-px flex-1 bg-line" />
                  {b('login.orEmail')}
                  <span className="h-px flex-1 bg-line" />
                </div>
              )}
              {password && (signup && signingUp ? <PasswordSignupForm key={invite} onDone={afterLogin} /> : <PasswordLoginForm onDone={afterLogin} />)}
              {signup && (
                <Button variant="ghost" size="md" className="self-center" onClick={() => setSigningUp((v) => !v)}>
                  {fr(signingUp ? 'signup.back' : 'signup.switch')}
                </Button>
              )}
              {busy === 'google' && platform.isNative && <p className="text-center text-small text-muted">{t('login.finishInBrowser')}</p>}
              {urlError && <p className="text-center text-danger">{t('login.failedWith', { error: urlError })}</p>}
              {config.data?.devLogin && (
                <form onSubmit={dev} className="mt-2 space-y-3 border-t border-line pt-4">
                  <p className="flex items-center gap-1.5 text-small font-medium text-muted">
                    <FlaskConical className="size-3.5" /> {t('login.dev')}
                  </p>
                  <Field label={t('login.email')}>
                    {(p) => <Input {...p} controlSize="xl" type="email" required value={email} onChange={(e) => setEmail(e.target.value)} placeholder={t('login.emailPlaceholder')} />}
                  </Field>
                  <Field label={t('login.name')}>{(p) => <Input {...p} controlSize="xl" value={name} onChange={(e) => setName(e.target.value)} />}</Field>
                  <Button type="submit" variant="secondary" size="xl" className="w-full" loading={busy === 'dev'}>
                    {t('login.enter')}
                  </Button>
                </form>
              )}
              {showGoogle && platform.isNative && busy !== 'google' && <p className="mt-1.5 text-center text-small text-subtle">{b('login.desktopNote')}</p>}
            </>
          )}
        </div>
      </main>
    </div>
  );
}
