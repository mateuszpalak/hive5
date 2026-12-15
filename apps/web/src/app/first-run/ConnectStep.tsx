import { useState } from 'react';
import { DEFAULT_SERVER_URL, normalizeServerUrl, platform } from '@/platform';
import { Button, cn, Field, Input } from '@/ui';
import { firstRunMessages } from './messages';
import { StepHeader } from './StepHeader';

export function ConnectStep({ url, onUrl, onBack, onConnected }: { url: string; onUrl: (url: string) => void; onBack?: (() => void) | undefined; onConnected: () => void }) {
  const { t } = firstRunMessages.useT();
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    let normalized: string;
    try {
      normalized = normalizeServerUrl(url);
    } catch {
      setError(t('connect.badUrl'));
      return;
    }
    setBusy(true);
    try {
      await platform.probeServer(normalized);
      await platform.setServerUrl(normalized);
      onConnected();
    } catch {
      setError(t('connect.cannotConnect'));
    } finally {
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit} className="space-y-2.5">
      <StepHeader title={t('connect.title')} onBack={onBack} disabled={busy} quiet={!onBack} />
      <Field label={t('connect.address')} error={error}>
        {(p) => (
          <Input
            {...p}
            controlSize="xl"
            value={url}
            onChange={(e) => onUrl(e.target.value)}
            placeholder={DEFAULT_SERVER_URL || 'https://hive.example.com'}
            autoFocus
            inputMode="url"
            autoCapitalize="off"
            autoCorrect="off"
            spellCheck={false}
            className="font-mono"
          />
        )}
      </Field>
      <div className="flex flex-wrap items-center gap-2.5">
        <p aria-live="polite" className="flex min-w-0 flex-1 basis-56 items-center gap-1.5 text-small text-muted">
          <span aria-hidden className={cn('size-1.5 shrink-0 rounded-full', busy ? 'bg-working' : 'bg-idle')} />
          <span className="min-w-0">{busy ? t('connect.connecting') : t('connect.addressHelp')}</span>
        </p>
        <Button type="submit" variant="primary" size="xl" loading={busy} className="max-sm:w-full">
          {t('connect.submit')}
        </Button>
      </div>
    </form>
  );
}
