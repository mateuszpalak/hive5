import { useState } from 'react';
import { PASSWORD_MIN_LENGTH } from '@hive/contracts';
import { KeyRound, TerminalSquare, UserPlus } from 'lucide-react';
import { ApiError } from '@/lib/api';
import { setupFirstAdmin } from '@/lib/auth';
import { platform } from '@/platform';
import { Button, Field, Input } from '@/ui';
import { setupErrorText } from './errors';
import { firstRunMessages } from './messages';
import { SecretInput } from './SecretInput';
import { clearPendingSetupToken, type KnownSetupToken } from './setup-token';
import { SshSetupTokenDialog } from './SshSetupTokenDialog';

export function AdminSetupForm({
  knownToken,
  tokenRevision = 0,
  onDone,
  onAlreadySetUp,
  sshAvailable = platform.vps.available,
}: {
  knownToken: KnownSetupToken | null;
  tokenRevision?: number;
  onDone: (sshHost?: string) => Promise<void> | void;
  onAlreadySetUp: () => void;
  sshAvailable?: boolean;
}) {
  const { t } = firstRunMessages.useT();
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [token, setToken] = useState(knownToken?.token ?? '');
  const [editToken, setEditToken] = useState(!knownToken);
  const [error, setError] = useState<string | null>(null);
  const [passwordError, setPasswordError] = useState<string | null>(null);
  const [tokenError, setTokenError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [sshHost, setSshHost] = useState<string | null>(knownToken?.from === 'ssh' ? (knownToken.host ?? '') : null);
  const [sshOpen, setSshOpen] = useState(false);
  const [filledRevision, setFilledRevision] = useState(tokenRevision);

  if (tokenRevision !== filledRevision) {
    setFilledRevision(tokenRevision);
    if (knownToken) {
      setToken(knownToken.token);
      setSshHost(knownToken.from === 'ssh' ? (knownToken.host ?? '') : null);
      setEditToken(false);
      setTokenError(null);
      setSshOpen(false);
    }
  }

  const fromSsh = (value: string, host: string) => {
    setToken(value);
    setSshHost(host);
    setEditToken(false);
    setTokenError(null);
    setSshOpen(false);
  };
  const otherToken = () => {
    if (sshHost) {
      setToken('');
      setSshHost(null);
    }
    setEditToken(true);
  };

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setPasswordError(null);
    setTokenError(null);
    if (password.length < PASSWORD_MIN_LENGTH) {
      setPasswordError(t('error.weakPassword', { min: PASSWORD_MIN_LENGTH }));
      return;
    }
    setBusy(true);
    const serverUrl = platform.serverUrl();
    try {
      await setupFirstAdmin({ token: token.trim(), email: email.trim(), name: name.trim(), password });
      clearPendingSetupToken(serverUrl);
      await onDone(sshHost || undefined);
    } catch (err) {
      const text = setupErrorText(err);
      const code = err instanceof ApiError ? err.code : null;
      if (code === 'already_set_up') {
        clearPendingSetupToken(serverUrl);
        onAlreadySetUp();
        return;
      }
      if (code === 'invalid_setup_token') {
        if (sshHost) {
          setToken('');
          setSshHost(null);
        }
        setEditToken(true);
        setTokenError(text);
      } else if (code === 'weak_password') setPasswordError(text);
      else setError(text);
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <form onSubmit={submit} className="space-y-4" aria-labelledby="admin-setup-title">
        <div>
          <h2 id="admin-setup-title" className="flex items-center gap-2 text-base font-semibold">
            <UserPlus className="size-4 text-muted" aria-hidden /> {t('admin.title')}
          </h2>
          <p className="mt-1 text-sm text-muted">{t('admin.body')}</p>
        </div>
        <Field label={t('admin.name')}>{(p) => <Input {...p} controlSize="xl" required autoComplete="name" value={name} onChange={(e) => setName(e.target.value)} autoFocus />}</Field>
        <Field label={t('admin.email')}>
          {(p) => <Input {...p} controlSize="xl" type="email" required autoComplete="email" inputMode="email" autoCapitalize="off" value={email} onChange={(e) => setEmail(e.target.value)} />}
        </Field>
        <Field label={t('admin.password')} help={t('admin.passwordRule', { min: PASSWORD_MIN_LENGTH })} error={passwordError}>
          {(p) => <SecretInput {...p} required autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} />}
        </Field>
        {editToken ? (
          <div className="space-y-2">
            <Field label={t('admin.token')} help={t('admin.tokenHelp')} error={tokenError}>
              {(p) => <SecretInput {...p} required autoComplete="off" value={token} onChange={(e) => setToken(e.target.value)} placeholder="hive_setup_…" />}
            </Field>
            {sshAvailable && (
              <Button variant="outline" className="w-full" icon={<TerminalSquare className="size-4" />} onClick={() => setSshOpen(true)}>
                {t('admin.sshRead')}
              </Button>
            )}
          </div>
        ) : (
          <div className="flex flex-wrap items-center gap-2 text-sm text-muted" data-testid="setup-token-filled">
            <KeyRound className="size-4 shrink-0" aria-hidden />
            <span className="min-w-0 flex-1">{sshHost ? t('admin.tokenFromSsh', { host: sshHost }) : t(knownToken?.from === 'link' ? 'admin.tokenFromLink' : 'admin.tokenFilled')}</span>
            <Button variant="ghost" size="sm" onClick={otherToken}>
              {sshHost ? t('admin.tokenOther') : t('admin.tokenChange')}
            </Button>
          </div>
        )}
        {error && (
          <p role="alert" className="text-sm text-danger">
            {error}
          </p>
        )}
        <Button type="submit" variant="primary" size="xl" className="w-full" loading={busy}>
          {t('admin.submit')}
        </Button>
      </form>
      {sshOpen && (
        <SshSetupTokenDialog
          onToken={fromSsh}
          onAlreadySetUp={() => {
            setSshOpen(false);
            onAlreadySetUp();
          }}
          onClose={() => setSshOpen(false)}
        />
      )}
    </>
  );
}
