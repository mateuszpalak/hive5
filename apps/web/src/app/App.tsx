import { useEffect, type ReactNode } from 'react';
import { platform } from '@/platform';
import { ws } from '@/lib/ws';
import { FullPageSpinner, EmptyState, Button } from '@/ui';
import { CloudOff } from 'lucide-react';
import { FirstRunPage } from './FirstRunPage';
import { LoginPage } from './LoginPage';
import { moduleProviders } from './modules';
import { SessionProvider, useMeQuery } from './session';
import { Shell } from './Shell';

function ModuleProviders({ children }: { children: ReactNode }) {
  return moduleProviders.reduceRight<ReactNode>((acc, Provider) => <Provider>{acc}</Provider>, children);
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
