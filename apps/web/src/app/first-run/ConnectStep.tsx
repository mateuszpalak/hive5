import { useState } from 'react';
import { Server } from 'lucide-react';
import { DEFAULT_SERVER_URL, normalizeServerUrl, platform } from '@/platform';
import { Button, Field, Input } from '@/ui';
import { firstRunMessages } from './messages';
import { StepHeader } from './StepHeader';

/** PLQ-527: connect to an existing server (address or a `hive5://join` link, probe, save). */
export function ConnectStep({ url, onUrl, onBack, onConnected }: { url: string; onUrl: (url: string) => void; onBack: () => void; onConnected: () => void }) {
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
    <form onSubmit={submit} className="space-y-6">
      <StepHeader title={t('connect.title')} onBack={onBack} disabled={busy} />
      <Field label={t('connect.address')} error={error} help={t('connect.addressHelp')}>
        {(p) => (
          <Input
            {...p}
            value={url}
            onChange={(e) => onUrl(e.target.value)}
            placeholder={DEFAULT_SERVER_URL || 'https://hive.example.com'}
            autoFocus
            inputMode="url"
            autoCapitalize="off"
            autoCorrect="off"
          />
        )}
      </Field>
      <Button type="submit" variant="primary" size="lg" className="w-full" loading={busy} icon={<Server className="size-4" />}>
        {t('connect.submit')}
      </Button>
    </form>
  );
}
