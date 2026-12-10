import { useQuery, useQueryClient } from '@tanstack/react-query';
import { SquareTerminal } from 'lucide-react';
import { localSessionsResponseSchema, PREVIEW_FEATURE_IDS, type DeviceLocalSessions, type ExternalWorkspaceSource, type LocalSession } from '@hive/contracts';
import { api, lazyRecord, useFeature, useServerCapability, useSession, useWsEvent } from '@/shell';
import { Badge, ListGroup, ListRow, type BadgeTone } from '@/ui';
import { dashboardMessages } from './messages';

const STATUS_TEXT = lazyRecord(['working', 'blocked', 'done', 'idle', 'unknown'] as const satisfies readonly LocalSession['status'][], (s) => dashboardMessages.t(`local.${s}`));

const STATUS_TONE: Record<LocalSession['status'], BadgeTone> = { working: 'info', blocked: 'waiting', done: 'success', idle: 'neutral', unknown: 'neutral' };

export const localSessionsKey = (orgId: string) => ['runners', 'local-sessions', orgId] as const;
export const toolSessionsKey = (orgId: string, source: ExternalWorkspaceSource) => (source === 'herdr' ? localSessionsKey(orgId) : ([...localSessionsKey(orgId), source] as const));

const TOOLS = {
  herdr: { feature: PREVIEW_FEATURE_IDS.herdr, capability: null, url: '/api/runners/local-sessions', link: '/herdr/$deviceId/$sessionId' },
  orca: { feature: PREVIEW_FEATURE_IDS.orca, capability: 'orca-import', url: '/api/runners/local-sessions?source=orca', link: '/orca/$deviceId/$sessionId' },
  rex: { feature: PREVIEW_FEATURE_IDS.rex, capability: 'rex', url: '/api/runners/local-sessions?source=rex', link: '/rex/$deviceId/$sessionId' },
} as const satisfies Record<ExternalWorkspaceSource, { feature: string; capability: 'orca-import' | 'rex' | null; url: string; link: string }>;

const WORDS = {
  herdr: { title: 'local.title', empty: 'local.empty', session: 'local.session', notRunning: 'local.notRunning', outdated: 'local.outdated' },
  orca: { title: 'local.orca.title', empty: 'local.orca.empty', session: 'local.orca.session', notRunning: 'local.orca.notRunning', outdated: 'local.outdated' },
  rex: { title: 'local.rex.title', empty: 'local.rex.empty', session: 'local.rex.session', notRunning: 'local.rex.notRunning', outdated: 'local.rex.outdated' },
} as const satisfies Record<ExternalWorkspaceSource, Record<'title' | 'empty' | 'session' | 'notRunning' | 'outdated', string>>;

export function useLocalSessions(source: ExternalWorkspaceSource = 'herdr') {
  const { org } = useSession();
  const tool = TOOLS[source];
  const feature = useFeature(tool.feature);
  const capability = useServerCapability(tool.capability ?? 'herdr');
  const on = feature && (tool.capability === null || capability === true);
  const qc = useQueryClient();
  const key = toolSessionsKey(org.id, source);
  useWsEvent('runner.local_sessions.changed', (e) => {
    if ((e.source ?? 'herdr') === source) void qc.invalidateQueries({ queryKey: key, exact: true });
  });
  useWsEvent('runner.device.changed', () => void qc.invalidateQueries({ queryKey: key, exact: true }));
  const query = useQuery({
    queryKey: key,
    queryFn: async () => (await api.get(tool.url, localSessionsResponseSchema)).devices,
    staleTime: 10_000,
    refetchInterval: 30_000,
    enabled: on,
  });
  return { ...query, data: on ? query.data : undefined };
}

export function shortCwd(cwd: string | null): string | null {
  if (!cwd) return null;
  const parts = cwd.replace(/\/+$/, '').split('/');
  return parts[parts.length - 1] || cwd;
}

export function deviceHint(d: DeviceLocalSessions, source: ExternalWorkspaceSource = 'herdr'): string | null {
  if (!d.online) return dashboardMessages.t('local.offline', { device: d.deviceName });
  if (d.outdated) return dashboardMessages.t(WORDS[source].outdated, { device: d.deviceName });
  if (!d.available) return d.error ? `${d.deviceName}: ${d.error}` : dashboardMessages.t(WORDS[source].notRunning, { device: d.deviceName });
  return null;
}

export function LocalSessionsSection({ source = 'herdr' }: { source?: ExternalWorkspaceSource }) {
  const { t } = dashboardMessages.useT();
  const devices = useLocalSessions(source);
  const serverLive = useServerCapability('herdr-live') !== false;
  const serverOrcaLive = useServerCapability('orca-live') === true;
  const list = devices.data ?? [];
  if (list.length === 0) return null;
  const sessions = list.flatMap((d) => d.sessions.map((s) => ({ device: d, session: s })));
  const hints = list.map((d) => deviceHint(d, source)).filter((h): h is string => h !== null);
  const many = list.length > 1;
  const live = (source === 'herdr' ? serverLive : source === 'orca' ? serverOrcaLive : source === 'rex') && list.some((d) => d.live === true);
  const titleId = `local-sessions-title-${source}`;
  return (
    <section aria-labelledby={titleId} className="space-y-2" data-source={source}>
      <h3 id={titleId} className="flex min-h-control-sm items-center gap-2 text-xs font-medium text-muted">
        <SquareTerminal className="size-3.5" aria-hidden />
        {t(WORDS[source].title)}
        {!live && <span className="font-normal">{t('local.previewOnly')}</span>}
      </h3>
      {sessions.length === 0 ? (
        <p className="rounded-xl bg-fill px-4 py-3 text-xs text-muted">{hints[0] ?? t(WORDS[source].empty)}</p>
      ) : (
        <ListGroup>
          {sessions.map(({ device, session }) => {
            const where = [session.agent, shortCwd(session.cwd), many ? device.deviceName : null].filter(Boolean).join(' · ');
            return (
              <ListRow
                key={`${device.deviceId}:${session.id}`}
                to={TOOLS[source].link}
                params={{ deviceId: device.deviceId, sessionId: session.id }}
                leading={<SquareTerminal className="text-muted" aria-hidden />}
                title={<span className="font-medium">{session.title ?? session.agent ?? t(WORDS[source].session)}</span>}
                {...(where ? { description: where } : {})}
                meta={<Badge tone={STATUS_TONE[session.status]}>{STATUS_TEXT[session.status]}</Badge>}
              />
            );
          })}
        </ListGroup>
      )}
      {sessions.length > 0 && hints.length > 0 && <p className="text-xs text-muted">{hints.join(' · ')}</p>}
    </section>
  );
}
