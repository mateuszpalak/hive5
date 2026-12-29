import { useEffect, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useServerContract } from '@/lib/server-contract';
import { fetchServerHealth, SERVER_HEALTH_KEY } from '@/lib/server-health';
import { platform } from '@/platform';
import { announceConnecting } from '@/lib/boot';
import { ws } from '@/lib/ws';
import { FullPageSpinner, EmptyState, Button } from '@/ui';
import { CloudOff, TriangleAlert } from 'lucide-react';
import { ContractError } from '@/lib/api';
import { FirstRunPage } from './FirstRunPage';
import { LoginPage } from './LoginPage';
import { moduleProviders } from './modules';
import { SessionProvider, useMeQuery } from './session';
import { Shell } from './Shell';
import { OnboardingGate } from './onboarding/OnboardingGate';
import { shellMessages } from './messages';

function ModuleProviders({ children }: { children: ReactNode }) {
  return moduleProviders.reduceRight<ReactNode>((acc, Provider) => <Provider>{acc}</Provider>, children);
}

export function ContractErrorPage({ error, onRetry }: { error: ContractError; onRetry: () => void }) {
  const health = useQuery({ queryKey: SERVER_HEALTH_KEY, queryFn: fetchServerHealth, retry: false, staleTime: 30_000 });
  const revision = useServerContract()?.revision ?? error.serverRevision;
  const version = health.data?.version ?? error.serverVersion;
  const { t } = shellMessages;
  return (
    <EmptyState
      className="h-full"
      icon={<TriangleAlert />}
      title={t('gate.contractTitle')}
      description={
        <>
          {t('gate.contractUpdate')}
          <span data-testid="contract-error-details" className="mt-2 block text-xs text-muted">
            {t('gate.contractDetails', { endpoint: error.endpoint, revision: revision ?? t('unknown'), version: version ? ` (Hive5 ${version})` : '', client: error.clientRevision })}
          </span>
        </>
      }
      action={
        <Button variant="primary" onClick={onRetry}>
          {t('retry')}
        </Button>
      }
    />
  );
}

function Connecting() {
  const label = shellMessages.t('gate.connecting');
  useEffect(() => announceConnecting(label), [label]);
  return <FullPageSpinner label={label} />;
}

export function AppGate() {
  const me = useMeQuery();
  const signedIn = Boolean(me.data);
  const { t } = shellMessages;

  useEffect(() => {
    if (!signedIn) return;
    ws.start();
    return () => ws.stop();
  }, [signedIn]);

  if (platform.needsServerSetup()) {
    return <FirstRunPage onDone={() => window.location.reload()} />;
  }
  if (me.isLoading) return <Connecting />;
  if (me.isError && me.error instanceof ContractError) return <ContractErrorPage error={me.error} onRetry={() => void me.refetch()} />;
  if (me.isError) {
    return (
      <EmptyState
        className="h-full"
        icon={<CloudOff />}
        title={t('gate.offlineTitle')}
        description={platform.isNative ? platform.serverUrl() : t('gate.offlineBody')}
        action={
          <Button variant="primary" onClick={() => void me.refetch()}>
            {t('retry')}
          </Button>
        }
      />
    );
  }
  if (!me.data) {
    return (
      <LoginPage
        onChangeServer={() => {
          void platform.setServerUrl('').then(() => window.location.reload());
        }}
      />
    );
  }
  if (me.data.orgs.length === 0) {
    return <EmptyState className="h-full" title={t('gate.noOrgTitle')} description={t('gate.noOrgBody')} />;
  }
  return (
    <SessionProvider me={me.data}>
      <ModuleProviders>
        <OnboardingGate>
          <Shell />
        </OnboardingGate>
      </ModuleProviders>
    </SessionProvider>
  );
}
