import { lazy, Suspense, type ReactNode } from 'react';
import { Link, useParams } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { ArrowLeft, RefreshCw, SquareTerminal } from 'lucide-react';
import { EXTERNAL_WORKSPACE_FEATURES, localSessionScreenResponseSchema, type DeviceLocalSessions, type ExternalWorkspaceSource, type LocalSession, errorMessage } from '@hive/contracts';
import { api, isFeatureOn, useBreadcrumbTail, useFeatures } from '@/shell';
import { Badge, Button, buttonClass, EmptyState, FullPageSpinner, PageHeader, Spinner } from '@/ui';
import { findLocalSession, STATUS_WORD, statusTone } from './herdr-live';
import type { LiveTexts } from './HerdrLiveView';
import { ExperimentOff } from './ExperimentOff';
import { TOOLS, useToolSessions } from './tools';

const LazyLiveView = lazy(() => import('./HerdrLiveView').then((m) => ({ default: m.HerdrLiveView })));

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
  previewFeature: string;
  off: { title: string; hint: string; open: string; devices: string };
}

type ToolTextKey = 'session' | 'backToAgents' | 'gone' | 'goneHint' | 'deviceOffline' | 'preview.empty' | 'refresh' | 'previewFeature' | 'off.title' | 'off.hint' | 'off.open' | 'off.devices';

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
    previewFeature: tKey('previewFeature'),
    off: { title: tKey('off.title'), hint: tKey('off.hint'), open: tKey('off.open'), devices: tKey('off.devices') },
  };
}

function SessionMeta({ agent, cwd, device }: { agent: string | null | undefined; cwd: string | null | undefined; device: string | undefined }) {
  const parts = [
    agent && <span key="agent">{agent}</span>,
    cwd && (
      <span key="cwd" className="font-mono text-xs">
        {cwd}
      </span>
    ),
    device && <span key="device">{device}</span>,
  ].filter(Boolean);
  return parts.flatMap((p, i) =>
    i === 0
      ? [p]
      : [
          <span key={`sep-${i}`} aria-hidden>
            {' '}
            ·{' '}
          </span>,
          p,
        ],
  );
}

export interface ToolScreen {
  testId?: string;
  hint: (device: DeviceLocalSessions, session: LocalSession) => ReactNode;
}

export interface ToolSessionPageProps {
  source: ExternalWorkspaceSource;
  serverLive: boolean;
  texts: ToolSessionTexts;
  title: (session: LocalSession) => string;
  screen: ToolScreen;
  liveTexts?: LiveTexts;
  note?: string;
  liveNote?: string;
}

export function ToolSessionPage({ source, serverLive, texts, title, screen, liveTexts, note, liveNote }: ToolSessionPageProps) {
  const { deviceId, sessionId: raw } = useParams({ strict: false }) as { deviceId: string; sessionId: string };
  const sessionId = raw.includes('%') ? safeDecode(raw) : raw;
  const features = useFeatures();
  const devices = useToolSessions(source);
  const found = findLocalSession(devices.data, deviceId, sessionId);
  useBreadcrumbTail(TOOLS[source].name, found?.session ? title(found.session) : texts.session);
  if (features.isLoading || devices.isLoading) return <FullPageSpinner />;
  if (!isFeatureOn(features.features, EXTERNAL_WORKSPACE_FEATURES[source]))
    return <ExperimentOff title={texts.off.title} hint={texts.off.hint} openExperimental={texts.off.open} openDevices={texts.off.devices} />;
  const session = found?.session ?? null;
  const device = found?.device ?? null;
  const live = serverLive && device?.live === true;
  return (
    <div className="flex h-full min-h-0 flex-col">
      <PageHeader
        width="full"
        title={session ? title(session) : texts.session}
        description={session || device ? <SessionMeta agent={session?.agent} cwd={session?.cwd} device={device?.deviceName} /> : undefined}
        actions={
          <Link to="/agents" className={buttonClass({ variant: 'ghost' })}>
            <ArrowLeft className="size-4" aria-hidden /> {texts.backToAgents}
          </Link>
        }
      />
      {!session || !device ? (
        <EmptyState className="min-h-0 flex-1" icon={<SquareTerminal />} title={texts.gone} description={device && !device.online ? texts.deviceOffline(device.deviceName) : texts.goneHint} />
      ) : (
        <div className="flex min-h-0 flex-1 flex-col gap-3 px-4 pb-4 sm:px-6 sm:pb-5">
          <div className="flex flex-wrap items-center gap-1.5">
            <Badge tone={statusTone(session.status)}>{STATUS_WORD[session.status]}</Badge>
            {session.agent && <Badge tone="tag">{session.agent}</Badge>}
            {!live && <Badge tone="idle">{texts.notLive}</Badge>}
            <Badge tone="tag">{texts.previewFeature}</Badge>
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
            <Screen source={source} device={device} session={session} screen={screen} texts={texts} />
          )}
        </div>
      )}
    </div>
  );
}

function Screen({
  source,
  device,
  session,
  screen: { testId, hint },
  texts,
}: {
  source: ExternalWorkspaceSource;
  device: DeviceLocalSessions;
  session: LocalSession;
  screen: ToolScreen;
  texts: ToolSessionTexts;
}) {
  const query = useQuery({
    queryKey: ['runners', 'local-sessions', 'screen', ...(source === 'herdr' ? [] : [source]), device.deviceId, session.id],
    queryFn: async () =>
      (
        await api.get(
          `/api/runners/local-sessions/${device.deviceId}/screen?${source === 'herdr' ? '' : `source=${source}&`}sessionId=${encodeURIComponent(session.id)}&lines=200`,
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
        <p className="text-sm text-danger">{errorMessage(query.error)}</p>
      ) : (
        <pre className="min-h-0 flex-1 overflow-auto rounded-lg border border-line-strong bg-panel px-4 py-3.5 font-mono text-xs leading-[1.7] whitespace-pre-wrap text-ink" data-testid={testId}>
          {query.data?.trim() ? query.data : texts.empty}
        </pre>
      )}
      <div>
        <Button variant="secondary" icon={<RefreshCw className="size-4" />} loading={query.isFetching} onClick={() => void query.refetch()}>
          {texts.refresh}
        </Button>
      </div>
    </div>
  );
}
