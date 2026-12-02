import { lazy, Suspense } from 'react';
import { Link, useParams } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { ArrowLeft, FlaskConical, RefreshCw, SquareTerminal } from 'lucide-react';
import { PREVIEW_FEATURE_IDS, type DeviceLocalSessions, type LocalSession, type LocalSessionScreenResponse } from '@hive/contracts';
import { api, isFeatureOn, useFeatures, useServerCapability } from '@/shell';
import { Badge, Button, EmptyState, FullPageSpinner, PageHeader, Spinner } from '@/ui';
import { findLocalSession, STATUS_WORD, statusTone } from './herdr-live';
import type { LiveTexts } from './HerdrLiveView';
import { orcaMessages } from './orca.messages';
import { useOrcaSessions } from './orca';

const { t } = orcaMessages;

/** what the shared live view says for an Orca terminal (PLQ-545) */
const orcaTexts = (): LiveTexts => ({
  connecting: t('live.connecting'),
  hintControl: (agent) => t('live.hintControl', { agent }),
  size: t('live.size'),
  end: { exited: t('live.end.exited'), removed: t('live.end.removed'), lost: t('live.end.lost') },
});

const LazyLiveView = lazy(() => import('./HerdrLiveView').then((m) => ({ default: m.HerdrLiveView })));

function safeDecode(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

const backLink = 'inline-flex h-control-md items-center gap-1.5 rounded-lg px-3 text-sm text-muted hover:bg-surface-2 hover:text-fg focus-visible:outline-2 focus-visible:outline-accent';

/**
 * /orca/<device>/<session> (PLQ-544, PLQ-545): one Orca session of my own device. Live when the
 * server and the device relay it: the polled screen, "View only" first, "Take control" to type
 * (D38). Otherwise the read-only preview (`orca terminal read --screen` on the device) and the
 * person answers in Orca.
 */
export function OrcaPreviewPage() {
  const { deviceId, sessionId: raw } = useParams({ strict: false }) as { deviceId: string; sessionId: string };
  const sessionId = raw.includes('%') ? safeDecode(raw) : raw;
  const devices = useOrcaSessions();
  const serverLive = useServerCapability('orca-live') === true;
  // D54: Orca is an experimental feature, off by default
  const features = useFeatures();
  if (features.isLoading || devices.isLoading) return <FullPageSpinner />;
  if (!isFeatureOn(features.features, PREVIEW_FEATURE_IDS.orca)) return <OrcaOff />;
  const found = findLocalSession(devices.data, deviceId, sessionId);
  const session = found?.session ?? null;
  const device = found?.device ?? null;
  const live = serverLive && device?.live === true;
  return (
    <div className="flex h-full min-h-0 flex-col bg-surface">
      <PageHeader
        icon={<SquareTerminal />}
        title={session ? (session.title ?? session.agent ?? t('session')) : t('session')}
        description={[session?.agent, session?.cwd, device?.deviceName].filter(Boolean).join(' · ') || undefined}
        actions={
          <Link to="/dashboard" className={backLink}>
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
            {!live && <Badge tone="neutral">{t('readOnly')}</Badge>}
          </div>
          {live ? (
            <>
              <p className="text-xs text-muted">{t('live.billing')}</p>
              <Suspense fallback={<Spinner />}>
                <div className="min-h-0 flex-1">
                  <LazyLiveView deviceId={device.deviceId} session={session} texts={orcaTexts()} />
                </div>
              </Suspense>
            </>
          ) : (
            <Screen device={device} session={session} deviceOld={serverLive && device.online} />
          )}
        </div>
      )}
    </div>
  );
}

/** the experimental Orca feature is off: no session, no request to the device */
function OrcaOff() {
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

/** the terminal's screen, read on the device (every 5 s while the agent works) */
function Screen({ device, session, deviceOld }: { device: DeviceLocalSessions; session: LocalSession; deviceOld: boolean }) {
  const screen = useQuery({
    queryKey: ['runners', 'local-sessions', 'screen', 'orca', device.deviceId, session.id],
    queryFn: async () => (await api.get<LocalSessionScreenResponse>(`/api/runners/local-sessions/${device.deviceId}/screen?source=orca&sessionId=${encodeURIComponent(session.id)}&lines=200`)).text,
    retry: false,
    refetchInterval: session.status === 'working' ? 5000 : false,
  });
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2">
      <p className="text-xs text-muted">
        {deviceOld ? `${t('preview.deviceOld', { device: device.deviceName })} ` : ''}
        {t('preview.answer')} {t('preview.billing')}
      </p>
      {screen.isLoading ? (
        <Spinner />
      ) : screen.error ? (
        <p className="text-sm text-danger">{(screen.error as Error).message}</p>
      ) : (
        <pre className="min-h-0 flex-1 overflow-auto rounded-lg bg-surface-2 p-3 font-mono text-xs leading-relaxed whitespace-pre-wrap text-fg" data-testid="orca-screen">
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
