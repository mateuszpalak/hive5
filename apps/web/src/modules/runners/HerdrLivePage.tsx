import { lazy, Suspense } from 'react';
import { Link, useParams } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { ArrowLeft, FlaskConical, RefreshCw, SquareTerminal } from 'lucide-react';
import { PREVIEW_FEATURE_IDS, type DeviceLocalSessions, type LocalSession, type LocalSessionScreenResponse } from '@hive/contracts';
import { api, useFeatures, isFeatureOn, useServerCapability } from '@/shell';
import { Badge, Button, EmptyState, FullPageSpinner, PageHeader, Spinner } from '@/ui';
import { findLocalSession, sessionName, STATUS_WORD, statusTone, useLocalSessions } from './herdr-live';
import { herdrMessages } from './herdr.messages';

const { t } = herdrMessages;

const LazyLiveView = lazy(() => import('./HerdrLiveView').then((m) => ({ default: m.HerdrLiveView })));

function safeDecode(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

/** the herdr command that opens the session in a terminal (the way to answer without Hive5) */
export function attachCommand(s: Pick<LocalSession, 'workspace' | 'herdrSession' | 'paneId'>): string {
  // servers older than PLQ-543 send only `herdrSession`
  const session = (s.workspace as string | undefined) ?? s.herdrSession ?? 'default';
  if (session === 'hc') return `hc attach ${s.paneId}`;
  if (session.startsWith('hc-')) return `HC_SESSION=${session.slice(3)} hc attach ${s.paneId}`;
  return `herdr ${session === 'default' ? '' : `--session ${session} `}agent attach ${s.paneId}`;
}

/**
 * /herdr/<device>/<session> (PLQ-470): one herdr session of my own device: live, with
 * "Take control". Servers or devices without the live relay keep today's preview.
 */
export function HerdrLivePage() {
  const { deviceId, sessionId: raw } = useParams({ strict: false }) as { deviceId: string; sessionId: string };
  // the router decodes path params; a link pasted with an encoded id is decoded once more
  const sessionId = raw.includes('%') ? safeDecode(raw) : raw;
  const devices = useLocalSessions();
  const serverLive = useServerCapability('herdr-live') !== false;
  // D46: herdr is an experimental feature, off by default
  const features = useFeatures();
  if (features.isLoading || devices.isLoading) return <FullPageSpinner />;
  if (!isFeatureOn(features.features, PREVIEW_FEATURE_IDS.herdr)) return <HerdrOff />;
  const found = findLocalSession(devices.data, deviceId, sessionId);
  const session = found?.session ?? null;
  const device = found?.device ?? null;
  const live = serverLive && device?.live === true;
  return (
    <div className="flex h-full min-h-0 flex-col bg-surface">
      <PageHeader
        icon={<SquareTerminal />}
        title={session ? sessionName(session) : t('session')}
        description={[session?.agent, session?.cwd, device?.deviceName].filter(Boolean).join(' · ') || undefined}
        actions={
          <Link
            to="/dashboard"
            className="inline-flex h-control-md items-center gap-1.5 rounded-lg px-3 text-sm text-muted hover:bg-surface-2 hover:text-fg focus-visible:outline-2 focus-visible:outline-accent"
          >
            <ArrowLeft className="size-4" aria-hidden /> {t('dashboard')}
          </Link>
        }
      />
      {!session || !device ? (
        <EmptyState icon={<SquareTerminal />} title={t('gone')} description={device && !device.online ? t('deviceOffline', { device: device.deviceName }) : t('goneHint')} />
      ) : (
        <div className="flex min-h-0 flex-1 flex-col gap-3 px-4 py-3 sm:px-6">
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone={statusTone(session.status)}>{STATUS_WORD[session.status]}</Badge>
            {session.agent && <Badge tone="neutral">{session.agent}</Badge>}
            {!live && <Badge tone="neutral">{t('previewOnly')}</Badge>}
          </div>
          {live ? (
            <Suspense fallback={<Spinner />}>
              <div className="min-h-0 flex-1">
                <LazyLiveView deviceId={device.deviceId} session={session} />
              </div>
            </Suspense>
          ) : (
            <Preview device={device} session={session} reason={serverLive ? 'device' : 'server'} />
          )}
        </div>
      )}
    </div>
  );
}

/** the experimental herdr feature is off: no session, no request to the device */
function HerdrOff() {
  return (
    <div className="flex h-full min-h-0 flex-col bg-surface">
      <EmptyState
        icon={<FlaskConical />}
        title={t('off.title')}
        description={t('off.hint')}
        action={
          <Link
            to="/settings"
            search={{ tab: 'experimental' } as never}
            className="inline-flex h-control-md items-center gap-1.5 rounded-lg border border-border px-3 text-sm hover:bg-surface-2 focus-visible:outline-2 focus-visible:outline-accent"
          >
            {t('off.open')}
          </Link>
        }
      />
    </div>
  );
}

/** the read-only preview (pane text every 5 s) for an older server or hive5-core */
function Preview({ device, session, reason }: { device: DeviceLocalSessions; session: LocalSession; reason: 'server' | 'device' }) {
  const screen = useQuery({
    queryKey: ['runners', 'local-sessions', 'screen', device.deviceId, session.id],
    queryFn: async () => (await api.get<LocalSessionScreenResponse>(`/api/runners/local-sessions/${device.deviceId}/screen?sessionId=${encodeURIComponent(session.id)}&lines=200`)).text,
    retry: false,
    refetchInterval: session.status === 'working' ? 5000 : false,
  });
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2">
      <p className="text-xs text-muted">
        {reason === 'server' ? t('preview.serverOld') : t('preview.deviceOld', { device: device.deviceName })} {t('preview.answer')} <code className="font-mono">{attachCommand(session)}</code>
      </p>
      {screen.isLoading ? (
        <Spinner />
      ) : screen.error ? (
        <p className="text-sm text-danger">{(screen.error as Error).message}</p>
      ) : (
        <pre className="min-h-0 flex-1 overflow-auto rounded-lg bg-surface-2 p-3 font-mono text-xs leading-relaxed whitespace-pre-wrap text-fg">
          {screen.data?.trim() ? screen.data : t('preview.empty')}
        </pre>
      )}
      <div>
        <Button size="sm" variant="ghost" icon={<RefreshCw className="size-4" />} loading={screen.isFetching} onClick={() => void screen.refetch()}>
          {t('refresh')}
        </Button>
      </div>
    </div>
  );
}
