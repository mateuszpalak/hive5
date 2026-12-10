import { useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Download, RefreshCw, TriangleAlert } from 'lucide-react';
import { compatibilityTitle, missingLabels, useContractMismatch, useContractState, type ContractState } from '@/lib/server-contract';
import { fetchServerHealth, SERVER_HEALTH_KEY } from '@/lib/server-health';
import { getUpdateChannel } from '@/lib/update-channel';
import { platform } from '@/platform';
import { Button, toast } from '@/ui';
import { shellMessages } from './messages';

export function contractBannerText(state: ContractState, where: { desktop: boolean; native: boolean }): string {
  const { compatibility, missing, contract } = state;
  const { t } = shellMessages;
  if (compatibility.status === 'server-outdated') {
    const what = missing.length ? t('contract.notWorking', { list: missingLabels(missing).join(', ') }) : contract.capabilities ? t('contract.someMayFail') : t('contract.noCapabilities');
    return t('contract.askAdmin', { what });
  }
  if (compatibility.status === 'client-outdated') {
    const how = where.desktop ? t('contract.howDesktop') : where.native ? t('contract.howNative') : t('contract.howWeb');
    return t('contract.clientOutdated', { how });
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
          toast.info(shellMessages.t('contract.noUpdate'), { description: shellMessages.t('contract.noUpdateBody') });
          return;
        }
        await update.install();
      } catch (err) {
        toast.error(shellMessages.t('contract.updateFailed'), { description: err instanceof Error ? err.message : String(err) });
      } finally {
        setChecking(false);
      }
    };
    return (
      <Button size="sm" variant="primary" icon={<Download className="size-4" />} loading={checking} onClick={() => void run()}>
        {shellMessages.t('contract.updateApp')}
      </Button>
    );
  }
  if (platform.isNative) return null;
  return (
    <Button size="sm" variant="outline" icon={<RefreshCw className="size-4" />} onClick={() => window.location.reload()}>
      {shellMessages.t('contract.refresh')}
    </Button>
  );
}

export function ServerContractBanner() {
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

function ContractMismatchStrip({ endpoint }: { endpoint: string }) {
  return (
    <div role="status" data-testid="contract-mismatch" className="flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-border bg-surface px-4 py-2.5 text-sm">
      <div className="flex min-w-0 flex-1 basis-80 items-start gap-2.5">
        <TriangleAlert aria-hidden className="mt-0.5 size-4 shrink-0 text-warning" />
        <div className="min-w-0">
          <p className="font-medium text-balance text-fg">{shellMessages.t('gate.contractTitle')}</p>
          <p className="max-w-[75ch] text-pretty text-muted">{shellMessages.t('contract.mismatchBody', { endpoint })}</p>
        </div>
      </div>
      <UpdateAppButton />
    </div>
  );
}
