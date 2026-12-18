import { useState } from 'react';
import { PASSWORD_MIN_LENGTH } from '@hive/contracts';
import { passwordSignup } from '@/lib/auth';
import { Button, Field, Input } from '@/ui';
import { signupErrorText } from './errors';
import { firstRunMessages } from './messages';
import { SecretInput } from './SecretInput';

export function PasswordSignupForm({ onDone }: { onDone: () => Promise<void> | void }) {
  const { t } = firstRunMessages.useT();
  const [name, setName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [passwordError, setPasswordError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setPasswordError(null);
    if ([...password].length < PASSWORD_MIN_LENGTH) {
      setPasswordError(t('error.weakPassword', { min: PASSWORD_MIN_LENGTH }));
      return;
    }
    setBusy(true);
    try {
      await passwordSignup({ name: name.trim(), email: email.trim(), password });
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
