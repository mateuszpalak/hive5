import { useState } from 'react';
import { passwordLogin } from '@/lib/auth';
import { Button, Field, Input } from '@/ui';
import { passwordLoginErrorText } from './errors';
import { clearPendingInviteToken, pendingInviteToken } from './invite-token';
import { firstRunMessages } from './messages';
import { SecretInput } from './SecretInput';

export function PasswordLoginForm({ onDone }: { onDone: () => Promise<void> | void }) {
  const { t } = firstRunMessages.useT();
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setBusy(true);
    try {
      await passwordLogin(email.trim(), password, pendingInviteToken());
      clearPendingInviteToken();
      await onDone();
    } catch (err) {
      setError(passwordLoginErrorText(err));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="space-y-3" aria-label={t('password.title')}>
      <Field label={t('password.email')}>
        {(p) => <Input {...p} controlSize="xl" type="email" required autoComplete="username" inputMode="email" autoCapitalize="off" value={email} onChange={(e) => setEmail(e.target.value)} />}
      </Field>
      <Field label={t('password.password')} error={error && <span role="alert">{error}</span>}>
        {(p) => <SecretInput {...p} required autoComplete="current-password" value={password} onChange={(e) => setPassword(e.target.value)} />}
      </Field>
      <Button type="submit" variant="primary" size="xl" className="w-full" loading={busy}>
        {t('password.submit')}
      </Button>
    </form>
  );
}
