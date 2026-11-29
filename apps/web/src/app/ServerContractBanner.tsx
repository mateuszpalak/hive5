import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Download, RefreshCw, TriangleAlert } from 'lucide-react';
import { compatibilityTitle, missingLabels, useContractMismatch, useContractState, type ContractState } from '@/lib/server-contract';
import { fetchServerHealth, SERVER_HEALTH_KEY } from '@/lib/server-health';
import { getUpdateChannel } from '@/lib/update-channel';
import { platform } from '@/platform';
import { Button, toast } from '@/ui';

/** the explanation under the title: what does not work and who can fix it */
export function contractBannerText(state: ContractState, where: { desktop: boolean; native: boolean }): string {
  const { compatibility, missing, contract } = state;
  if (compatibility.status === 'server-outdated') {
    const what = missing.length
      ? `Nie działają: ${missingLabels(missing).join(', ')}.`
      : contract.capabilities
        ? 'Część nowszych funkcji może nie działać.'
        : 'Serwer nie podaje, które funkcje obsługuje, więc nowsze (np. karty w rozmowach prywatnych, integracja z herdr) mogą zgłaszać błędy.';
    return `${what} Poproś administratora o aktualizację serwera Hive5.`;
  }
  if (compatibility.status === 'client-outdated') {
    const how = where.desktop ? 'Zainstaluj aktualizację aplikacji.' : where.native ? 'Zaktualizuj aplikację Hive5 na tym urządzeniu.' : 'Odśwież stronę, aby wczytać nową wersję.';
    return `Serwer używa nowszej wersji kontraktu niż ta aplikacja — część widoków może pokazywać błędy. ${how}`;
  }
  return '';
}

function UpdateAppButton() {
  const [checking, setChecking] = useState(false);
  if (platform.kind === 'desktop') {
    const run = async () => {
      setChecking(true);
      try {
        const update = await platform.checkForUpdate(getUpdateChannel());
        if (!update) {
          toast.info('Brak nowszej wersji aplikacji', { description: 'Serwer jest nowszy niż najnowsze wydanie aplikacji. Spróbuj ponownie później.' });
          return;
        }
        await update.install();
      } catch (err) {
        toast.error('Nie udało się zaktualizować aplikacji', { description: err instanceof Error ? err.message : String(err) });
      } finally {
        setChecking(false);
      }
    };
    return (
      <Button size="sm" variant="primary" icon={<Download className="size-4" />} loading={checking} onClick={() => void run()}>
        Zaktualizuj aplikację
      </Button>
    );
  }
  if (platform.isNative) return null;
  return (
    <Button size="sm" variant="outline" icon={<RefreshCw className="size-4" />} onClick={() => window.location.reload()}>
      Odśwież stronę
    </Button>
  );
}

/**
 * PLQ-421: a persistent strip above the content when this client and the server disagree on the
 * contract revision. It stays until the revision matches (the WS hello after a reconnect, or the
 * next health check, clears it). Features the server lacks are gated where they live; this strip
 * only says what is wrong and who fixes it.
 */
export function ServerContractBanner() {
  // one health check at start (the WS hello also reports the contract on every connect)
  useQuery({ queryKey: SERVER_HEALTH_KEY, queryFn: fetchServerHealth, retry: false, staleTime: 30_000 });
  const state = useContractState();
  const mismatch = useContractMismatch();
  if (!state || state.compatibility.status === 'ok') return mismatch ? <ContractMismatchStrip endpoint={mismatch.endpoint} /> : null;
  const title = compatibilityTitle(state.compatibility);
  return (
    <div
      role="status"
      data-testid="contract-banner"
      data-contract={state.compatibility.status}
      className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-border bg-surface px-4 py-2.5 text-sm"
    >
      <div className="flex min-w-0 flex-1 basis-80 items-start gap-2.5">
        <TriangleAlert aria-hidden className="mt-0.5 size-4 shrink-0 text-warning" />
        <div className="min-w-0">
          <p className="font-medium text-balance text-fg">{title}</p>
          <p className="max-w-[75ch] text-pretty text-muted">{contractBannerText(state, { desktop: platform.kind === 'desktop', native: platform.isNative })}</p>
        </div>
      </div>
      {state.compatibility.status === 'client-outdated' && <UpdateAppButton />}
    </div>
  );
}

/**
 * PLQ-422: the revisions agree (or are unknown), yet a response did not match its contract — e.g. a
 * server built from a different commit. The view that asked shows the error; this strip says why.
 */
function ContractMismatchStrip({ endpoint }: { endpoint: string }) {
  return (
    <div role="status" data-testid="contract-mismatch" className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-border bg-surface px-4 py-2.5 text-sm">
      <div className="flex min-w-0 flex-1 basis-80 items-start gap-2.5">
        <TriangleAlert aria-hidden className="mt-0.5 size-4 shrink-0 text-warning" />
        <div className="min-w-0">
          <p className="font-medium text-balance text-fg">Serwer zwrócił nieoczekiwane dane</p>
          <p className="max-w-[75ch] text-pretty text-muted">Część widoków może się nie wczytać ({endpoint}). Zaktualizuj serwer lub aplikację Hive5.</p>
        </div>
      </div>
      <UpdateAppButton />
    </div>
  );
}
