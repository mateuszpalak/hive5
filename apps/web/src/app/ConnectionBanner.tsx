import { useEffect, useState } from 'react';
import { RotateCw } from 'lucide-react';
import { useWsStatus } from '@/lib/hooks';
import { ws, type WsStatus } from '@/lib/ws';
import { platform } from '@/platform';
import { Banner, Button } from '@/ui';
import { shellMessages } from './messages';
import { useBrowserOnline } from './status-bar/data';

export const CONNECTION_GRACE_MS = 3000;

export function connectionDown(status: WsStatus, online: boolean): boolean {
  return !online || status === 'closed';
}

export function connectionHealthy(status: WsStatus, online: boolean): boolean {
  return online && (status === 'open' || status === 'idle');
}

export function useConnectionLost(graceMs: number = CONNECTION_GRACE_MS): boolean {
  const status = useWsStatus();
  const online = useBrowserOnline();
  const down = connectionDown(status, online);
  const healthy = connectionHealthy(status, online);
  const [lost, setLost] = useState(false);
  const [waiting, setWaiting] = useState(false);
  if (healthy && (lost || waiting)) {
    setLost(false);
    setWaiting(false);
  }
  if (down && !waiting && !lost) setWaiting(true);
  useEffect(() => {
    if (!waiting) return;
    const id = window.setTimeout(() => {
      setWaiting(false);
      setLost(true);
    }, graceMs);
    return () => window.clearTimeout(id);
  }, [waiting, graceMs]);
  return lost;
}

function serverHost(): string {
  const url = platform.serverUrl() || window.location.origin;
  try {
    return new URL(url).host || url;
  } catch {
    return url;
  }
}

export function ConnectionBanner() {
  const lost = useConnectionLost();
  const { t } = shellMessages;
  if (!lost) return null;
  return (
    <Banner
      tone="danger"
      data-testid="connection-banner"
      title={t('connection.lost', { host: serverHost() })}
      action={
        <Button size="sm" icon={<RotateCw className="size-3.5" />} onClick={() => ws.reconnectNow()}>
          {t('connection.retryNow')}
        </Button>
      }
    >
      {t('connection.lostBody')}
    </Banner>
  );
}
