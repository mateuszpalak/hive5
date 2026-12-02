import { lazy, Suspense } from 'react';
import { Link, useParams } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { ArrowLeft, FlaskConical, RefreshCw, SquareTerminal } from 'lucide-react';
import { PREVIEW_FEATURE_IDS, type DeviceLocalSessions, type LocalSession, type LocalSessionScreenResponse } from '@hive/contracts';
import { api, isFeatureOn, useFeatures } from '@/shell';
import { Badge, Button, EmptyState, FullPageSpinner, PageHeader, Spinner } from '@/ui';
import type { LiveTexts } from './HerdrLiveView';
import { findLocalSession, STATUS_WORD, statusTone } from './herdr-live';
import { rexMessages } from './rex.messages';
import { useRexSessions } from './rex';

const { t } = rexMessages;

const LazyLiveView = lazy(() => import('./HerdrLiveView').then((m) => ({ default: m.HerdrLiveView })));

function safeDecode(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

const backLink = 'inline-flex h-control-md items-center gap-1.5 rounded-lg px-3 text-sm text-muted hover:bg-surface-2 hover:text-fg focus-visible:outline-2 focus-visible:outline-accent';

/** what the shared live view says for a Rex block */
const rexTexts = (): LiveTexts => ({
  connecting: t('live.connecting'),
  hintControl: (agent) => t('live.control', { agent }),
  size: t('live.size'),
  end: { exited: t('end.exited'), removed: t('end.removed'), lost: t('end.lost') },
});

/**
 * /rex/<device>/<session> (PLQ-547): one Rex session of my own device. Live (the device polls the
 * block's screen; "Take control" sends what the person types with `rex send`, D38) when the device
 * relays it, else the preview (`rex capture` on the device). Hive5 never answers for the person.
 */
export function RexSessionPage() {
  const { deviceId, sessionId: raw } = useParams({ strict: false }) as { deviceId: string; sessionId: string };
  const sessionId = raw.includes('%') ? safeDecode(raw) : raw;
  const devices = useRexSessions();
  // D54: Rex is an experimental feature, off by default
  const features = useFeatures();
  if (features.isLoading || devices.isLoading) return <FullPageSpinner />;
  if (!isFeatureOn(features.features, PREVIEW_FEATURE_IDS.rex)) return <RexOff />;
  const found = findLocalSession(devices.data, deviceId, sessionId);
  const session = found?.session ?? null;
  const device = found?.device ?? null;
  const live = device?.live === true;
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
            {!live && <Badge tone="neutral">{t('previewOnly')}</Badge>}
          </div>
          <p className="text-xs text-muted">{t('preview.billing')}</p>
          {live ? (
            <Suspense fallback={<Spinner />}>
              <div className="min-h-0 flex-1">
                <LazyLiveView deviceId={device.deviceId} session={session} texts={rexTexts()} />
              </div>
            </Suspense>
          ) : (
            <Preview device={device} session={session} />
          )}
        </div>
      )}
    </div>
  );
}

/** the experimental Rex feature is off: no session, no request to the device */
function RexOff() {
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

/** the block's text, read on the device (every 5 s while the agent works) */
function Preview({ device, session }: { device: DeviceLocalSessions; session: LocalSession }) {
  const screen = useQuery({
    queryKey: ['runners', 'local-sessions', 'screen', 'rex', device.deviceId, session.id],
    queryFn: async () => (await api.get<LocalSessionScreenResponse>(`/api/runners/local-sessions/${device.deviceId}/screen?source=rex&sessionId=${encodeURIComponent(session.id)}&lines=200`)).text,
    retry: false,
    refetchInterval: session.status === 'working' ? 5000 : false,
  });
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2">
      <p className="text-xs text-muted">
        {device.online ? `${t('preview.deviceOld', { device: device.deviceName })} ` : ''}
        {t('preview.answer')}
      </p>
      {screen.isLoading ? (
        <Spinner />
      ) : screen.error ? (
        <p className="text-sm text-danger">{(screen.error as Error).message}</p>
      ) : (
        <pre className="min-h-0 flex-1 overflow-auto rounded-lg bg-surface-2 p-3 font-mono text-xs leading-relaxed whitespace-pre-wrap text-fg" data-testid="rex-screen">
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
