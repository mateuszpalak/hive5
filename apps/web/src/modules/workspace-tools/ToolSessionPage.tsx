import { lazy, Suspense, type ReactNode } from 'react';
import { Link, useParams } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { ArrowLeft, RefreshCw, SquareTerminal } from 'lucide-react';
import { localSessionScreenResponseSchema, type DeviceLocalSessions, type LocalSession } from '@hive/contracts';
import { api, isFeatureOn, useFeatures } from '@/shell';
import { Badge, Button, EmptyState, FullPageSpinner, PageHeader, Spinner } from '@/ui';
import { findLocalSession, STATUS_WORD, statusTone } from './herdr-live';
import type { LiveTexts } from './HerdrLiveView';
import { ExperimentOff } from './ExperimentOff';

const LazyLiveView = lazy(() => import('./HerdrLiveView').then((m) => ({ default: m.HerdrLiveView })));

const backLink = 'inline-flex h-control-md items-center gap-1.5 rounded-lg px-3 text-sm text-muted hover:bg-surface-2 hover:text-fg focus-visible:outline-2 focus-visible:outline-accent';

function safeDecode(s: string): string {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}

export interface ToolSessionTexts {
  session: string;
  backToAgents: string;
  gone: string;
  goneHint: string;
  deviceOffline: (device: string) => string;
  notLive: string;
  empty: string;
  refresh: string;
  off: { title: string; hint: string; open: string; devices: string };
}

type ToolTextKey = 'session' | 'backToAgents' | 'gone' | 'goneHint' | 'deviceOffline' | 'preview.empty' | 'refresh' | 'off.title' | 'off.hint' | 'off.open' | 'off.devices';

export function toolSessionTexts(tKey: (key: ToolTextKey, params?: Readonly<Record<string, string>>) => string, notLive: string): ToolSessionTexts {
  return {
    session: tKey('session'),
    backToAgents: tKey('backToAgents'),
    gone: tKey('gone'),
    goneHint: tKey('goneHint'),
    deviceOffline: (device) => tKey('deviceOffline', { device }),
    notLive,
    empty: tKey('preview.empty'),
    refresh: tKey('refresh'),
    off: { title: tKey('off.title'), hint: tKey('off.hint'), open: tKey('off.open'), devices: tKey('off.devices') },
  };
}

export interface ToolScreen {
  source?: 'orca' | 'rex';
  testId?: string;
  hint: (device: DeviceLocalSessions, session: LocalSession) => ReactNode;
}

export interface ToolSessionPageProps {
  featureId: string;
  devices: { data: readonly DeviceLocalSessions[] | undefined; isLoading: boolean };
  serverLive: boolean;
  texts: ToolSessionTexts;
  title: (session: LocalSession) => string;
  screen: ToolScreen;
  liveTexts?: LiveTexts;
  note?: string;
  liveNote?: string;
}

export function ToolSessionPage({ featureId, devices, serverLive, texts, title, screen, liveTexts, note, liveNote }: ToolSessionPageProps) {
  const { deviceId, sessionId: raw } = useParams({ strict: false }) as { deviceId: string; sessionId: string };
  const sessionId = raw.includes('%') ? safeDecode(raw) : raw;
  const features = useFeatures();
  if (features.isLoading || devices.isLoading) return <FullPageSpinner />;
  if (!isFeatureOn(features.features, featureId)) return <ExperimentOff title={texts.off.title} hint={texts.off.hint} openExperimental={texts.off.open} openDevices={texts.off.devices} />;
  const found = findLocalSession(devices.data, deviceId, sessionId);
  const session = found?.session ?? null;
  const device = found?.device ?? null;
  const live = serverLive && device?.live === true;
  return (
    <div className="flex h-full min-h-0 flex-col">
      <PageHeader
        width="full"
        title={session ? title(session) : texts.session}
        description={[session?.agent, session?.cwd, device?.deviceName].filter(Boolean).join(' · ') || undefined}
        actions={
          <Link to="/agents" className={backLink}>
            <ArrowLeft className="size-4" aria-hidden /> {texts.backToAgents}
          </Link>
        }
      />
      {!session || !device ? (
        <EmptyState icon={<SquareTerminal />} title={texts.gone} description={device && !device.online ? texts.deviceOffline(device.deviceName) : texts.goneHint} />
      ) : (
        <div className="flex min-h-0 flex-1 flex-col gap-3 px-4 py-3 sm:px-6">
          <div className="flex flex-wrap items-center gap-2">
            <Badge tone={statusTone(session.status)}>{STATUS_WORD[session.status]}</Badge>
            {session.agent && <Badge tone="neutral">{session.agent}</Badge>}
            {!live && <Badge tone="neutral">{texts.notLive}</Badge>}
          </div>
          {note && <p className="text-xs text-muted">{note}</p>}
          {live ? (
            <>
              {liveNote && <p className="text-xs text-muted">{liveNote}</p>}
              <Suspense fallback={<Spinner />}>
                <div className="min-h-0 flex-1">
                  <LazyLiveView deviceId={device.deviceId} session={session} texts={liveTexts} />
                </div>
              </Suspense>
            </>
          ) : (
            <Screen device={device} session={session} screen={screen} texts={texts} />
          )}
        </div>
      )}
    </div>
  );
}

function Screen({ device, session, screen: { source, testId, hint }, texts }: { device: DeviceLocalSessions; session: LocalSession; screen: ToolScreen; texts: ToolSessionTexts }) {
  const query = useQuery({
    queryKey: ['runners', 'local-sessions', 'screen', ...(source ? [source] : []), device.deviceId, session.id],
    queryFn: async () =>
      (
        await api.get(
          `/api/runners/local-sessions/${device.deviceId}/screen?${source ? `source=${source}&` : ''}sessionId=${encodeURIComponent(session.id)}&lines=200`,
          localSessionScreenResponseSchema,
        )
      ).text,
    retry: false,
    refetchInterval: session.status === 'working' ? 5000 : false,
  });
  return (
    <div className="flex min-h-0 flex-1 flex-col gap-2">
      <p className="text-xs text-muted">{hint(device, session)}</p>
      {query.isLoading ? (
        <Spinner />
      ) : query.error ? (
        <p className="text-sm text-danger">{(query.error as Error).message}</p>
      ) : (
        <pre className="min-h-0 flex-1 overflow-auto rounded-lg bg-surface-2 p-3 font-mono text-xs leading-relaxed whitespace-pre-wrap text-fg" data-testid={testId}>
          {query.data?.trim() ? query.data : texts.empty}
        </pre>
      )}
      <div>
        <Button size="sm" variant="ghost" icon={<RefreshCw className="size-4" />} loading={query.isFetching} onClick={() => void query.refetch()}>
          {texts.refresh}
        </Button>
      </div>
    </div>
  );
}
