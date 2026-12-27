import { useState } from 'react';
import { findInviteToken, PASSWORD_MIN_LENGTH } from '@hive/contracts';
import { passwordSignup } from '@/lib/auth';
import { Button, Field, Input } from '@/ui';
import { signupErrorText } from './errors';
import { clearPendingInviteToken, pendingInviteToken } from './invite-token';
import { firstRunMessages } from './messages';
import { SecretInput } from './SecretInput';

export function PasswordSignupForm({ onDone }: { onDone: () => Promise<void> | void }) {
  const { t } = firstRunMessages.useT();
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [invite, setInvite] = useState(() => pendingInviteToken() ?? '');
  const [inviteError, setInviteError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [passwordError, setPasswordError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setPasswordError(null);
    setInviteError(null);
    const inviteToken = findInviteToken(invite);
    if (!inviteToken) {
      setInviteError(t('error.inviteLink'));
      return;
    }
    if ([...password].length < PASSWORD_MIN_LENGTH) {
      setPasswordError(t('error.weakPassword', { min: PASSWORD_MIN_LENGTH }));
      return;
    }
    setBusy(true);
    try {
      await passwordSignup({ name: name.trim(), email: email.trim(), password, inviteToken });
      clearPendingInviteToken();
      await onDone();
    } catch (err) {
      setError(signupErrorText(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="space-y-3" aria-label={t('signup.title')}>
      <p className="text-small text-muted">{t('signup.note')}</p>
      <Field label={t('admin.name')}>{(p) => <Input {...p} controlSize="xl" required autoComplete="name" value={name} onChange={(e) => setName(e.target.value)} />}</Field>
      <Field label={t('password.email')}>
        {(p) => <Input {...p} controlSize="xl" type="email" required autoComplete="email" inputMode="email" autoCapitalize="off" value={email} onChange={(e) => setEmail(e.target.value)} />}
      </Field>
      <Field label={t('password.password')} help={t('admin.passwordRule', { min: PASSWORD_MIN_LENGTH })} error={passwordError}>
        {(p) => <SecretInput {...p} required autoComplete="new-password" value={password} onChange={(e) => setPassword(e.target.value)} />}
      </Field>
      <Field label={t('signup.invite')} help={t('signup.inviteHelp')} error={inviteError}>
        {(p) => <Input {...p} controlSize="xl" required autoComplete="off" autoCapitalize="off" spellCheck={false} value={invite} onChange={(e) => setInvite(e.target.value)} />}
      </Field>
      {error && (
        <p role="alert" className="text-small text-danger">
          {error}
        </p>
      )}
      <Button type="submit" variant="primary" size="xl" className="w-full" loading={busy}>
        {t('signup.submit')}
      </Button>
    </form>
  );
}
