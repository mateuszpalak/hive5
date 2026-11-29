import { useEffect, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useServerContract } from '@/lib/server-contract';
import { fetchServerHealth, SERVER_HEALTH_KEY } from '@/lib/server-health';
import { platform } from '@/platform';
import { ws } from '@/lib/ws';
import { FullPageSpinner, EmptyState, Button } from '@/ui';
import { CloudOff, TriangleAlert } from 'lucide-react';
import { ContractError } from '@/lib/api';
import { FirstRunPage } from './FirstRunPage';
import { LoginPage } from './LoginPage';
import { moduleProviders } from './modules';
import { SessionProvider, useMeQuery } from './session';
import { Shell } from './Shell';

function ModuleProviders({ children }: { children: ReactNode }) {
  return moduleProviders.reduceRight<ReactNode>((acc, Provider) => <Provider>{acc}</Provider>, children);
}

/**
 * PLQ-422: /api/me answered with data this app does not understand — a server and app of different
 * versions. Say so (and what to do) instead of failing later somewhere in the shell.
 */
export function ContractErrorPage({ error, onRetry }: { error: ContractError; onRetry: () => void }) {
  // /api/me comes before the shell's health check: ask now, so the message names the server's revision
  const health = useQuery({ queryKey: SERVER_HEALTH_KEY, queryFn: fetchServerHealth, retry: false, staleTime: 30_000 });
  const revision = useServerContract()?.revision ?? error.serverRevision;
  const version = health.data?.version ?? error.serverVersion;
  return (
    <EmptyState
      className="h-full"
      icon={<TriangleAlert />}
      title="Serwer zwrócił nieoczekiwane dane"
      description={
        <>
          Zaktualizuj serwer lub aplikację Hive5.
          <span data-testid="contract-error-details" className="mt-2 block text-xs text-muted">
            {error.endpoint} · kontrakt serwera: {revision ?? 'nieznany'}
            {version ? ` (Hive5 ${version})` : ''}, aplikacji: {error.clientRevision}
          </span>
        </>
      }
      action={
        <Button variant="primary" onClick={onRetry}>
          Spróbuj ponownie
        </Button>
      }
    />
  );
}

/**
 * Root route component: server setup (native first run) → login → authenticated shell.
 */
export function AppGate() {
  const me = useMeQuery();
  const signedIn = Boolean(me.data);

  useEffect(() => {
    if (!signedIn) return;
    ws.start();
    return () => ws.stop();
  }, [signedIn]);

  if (platform.needsServerSetup()) {
    return (
      // reload, not re-render: the native webview's CSP is built per page load from the saved
      // server (apps/desktop/src-tauri/src/webview_guard.rs, PLQ-420)
      <FirstRunPage onDone={() => window.location.reload()} />
    );
  }
  if (me.isLoading) return <FullPageSpinner label="Łączenie z Hive5…" />;
  if (me.isError && me.error instanceof ContractError) return <ContractErrorPage error={me.error} onRetry={() => void me.refetch()} />;
  if (me.isError) {
    return (
      <EmptyState
        className="h-full"
        icon={<CloudOff />}
        title="Brak połączenia z serwerem"
        description={platform.isNative ? platform.serverUrl() : 'Serwer Hive5 nie odpowiada.'}
        action={
          <Button variant="primary" onClick={() => void me.refetch()}>
            Spróbuj ponownie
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
    return <EmptyState className="h-full" title="Brak organizacji" description="Twoje konto nie należy jeszcze do żadnej organizacji." />;
  }
  return (
    <SessionProvider me={me.data}>
      <ModuleProviders>
        <Shell />
      </ModuleProviders>
    </SessionProvider>
  );
}
