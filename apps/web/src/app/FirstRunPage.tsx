import { useState } from 'react';
import { Server } from 'lucide-react';
import type { AuthConfigResponse } from '@hive/contracts';
import { DEFAULT_SERVER_URL, normalizeServerUrl, platform } from '@/platform';
import { Button, Field, Input } from '@/ui';
import { Logo } from './Logo';

/** Native apps only: choose the Hive5 server before signing in. */
export function FirstRunPage({ onDone, initial }: { onDone: () => void; initial?: string }) {
  const [url, setUrl] = useState(initial || DEFAULT_SERVER_URL);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    let normalized: string;
    try {
      normalized = normalizeServerUrl(url);
    } catch {
      setError('To nie wygląda na poprawny adres.');
      return;
    }
    setBusy(true);
    try {
      const res = await fetch(`${normalized}/auth/config`, { signal: AbortSignal.timeout(8000) });
      if (!res.ok) throw new Error(String(res.status));
      (await res.json()) as AuthConfigResponse;
      await platform.setServerUrl(normalized);
      onDone();
    } catch {
      setError('Nie udało się połączyć z serwerem Hive5 pod tym adresem. Sprawdź adres i połączenie (Tailscale?).');
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="grid min-h-full place-items-center p-4 safe-area-pad">
      <form onSubmit={submit} className="w-full max-w-md space-y-6 rounded-2xl border border-border bg-surface p-6 shadow-pop sm:p-8">
        <div className="flex items-center gap-3">
          <Logo className="size-10" />
          <div>
            <h1 className="text-xl font-semibold">Witaj w Hive5</h1>
            <p className="text-sm text-muted">Połącz aplikację z serwerem Twojego zespołu.</p>
          </div>
        </div>
        <Field label="Adres serwera" error={error} help="Np. https://minipc.example.ts.net:10000">
          {(p) => <Input {...p} value={url} onChange={(e) => setUrl(e.target.value)} placeholder={DEFAULT_SERVER_URL} autoFocus inputMode="url" autoCapitalize="off" autoCorrect="off" />}
        </Field>
        <Button type="submit" variant="primary" size="lg" className="w-full" loading={busy} icon={<Server className="size-4" />}>
          Połącz
        </Button>
      </form>
    </div>
  );
}
