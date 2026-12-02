import { Link } from '@tanstack/react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { SquareTerminal } from 'lucide-react';
import { PREVIEW_FEATURE_IDS, type DeviceLocalSessions, type ExternalWorkspaceSource, type LocalSession, type LocalSessionsResponse } from '@hive/contracts';
import { api, lazyRecord, useFeature, useServerCapability, useSession, useWsEvent } from '@/shell';
import { Badge, type BadgeTone } from '@/ui';
import { dashboardMessages } from './messages';

const STATUS_TEXT = lazyRecord(['working', 'blocked', 'done', 'idle', 'unknown'] as const satisfies readonly LocalSession['status'][], (s) => dashboardMessages.t(`local.${s}`));

/** the state chip: amber only when the agent waits for a person (D15) */
const STATUS_TONE: Record<LocalSession['status'], BadgeTone> = { working: 'info', blocked: 'waiting', done: 'success', idle: 'neutral', unknown: 'neutral' };

/** herdr's key; other tools live under it, so one invalidation refreshes every tool */
export const localSessionsKey = (orgId: string) => ['runners', 'local-sessions', orgId] as const;
export const toolSessionsKey = (orgId: string, source: ExternalWorkspaceSource) => (source === 'herdr' ? localSessionsKey(orgId) : ([...localSessionsKey(orgId), source] as const));

/** what differs between the tools in this list */
const TOOLS = {
  // PLQ-470: each herdr session opens its live view (the runners module's `/herdr/<device>/<session>`)
  herdr: { feature: PREVIEW_FEATURE_IDS.herdr, capability: null, url: '/api/runners/local-sessions', link: '/herdr/$deviceId/$sessionId' },
  // PLQ-544, PLQ-545: each Orca session opens `/orca/<device>/<session>` (live, or the read-only preview)
  orca: { feature: PREVIEW_FEATURE_IDS.orca, capability: 'orca-import', url: '/api/runners/local-sessions?source=orca', link: '/orca/$deviceId/$sessionId' },
  // PLQ-547: each Rex session opens its page (`/rex/<device>/<session>`): live view or preview
  rex: { feature: PREVIEW_FEATURE_IDS.rex, capability: 'rex', url: '/api/runners/local-sessions?source=rex', link: '/rex/$deviceId/$sessionId' },
} as const satisfies Record<ExternalWorkspaceSource, { feature: string; capability: 'orca-import' | 'rex' | null; url: string; link: string }>;

/** the per-tool words of the list (herdr's are the unprefixed keys) */
const WORDS = {
  herdr: { title: 'local.title', empty: 'local.empty', session: 'local.session', notRunning: 'local.notRunning', outdated: 'local.outdated' },
  orca: { title: 'local.orca.title', empty: 'local.orca.empty', session: 'local.orca.session', notRunning: 'local.orca.notRunning', outdated: 'local.outdated' },
  rex: { title: 'local.rex.title', empty: 'local.rex.empty', session: 'local.rex.session', notRunning: 'local.rex.notRunning', outdated: 'local.rex.outdated' },
} as const satisfies Record<ExternalWorkspaceSource, Record<'title' | 'empty' | 'session' | 'notRunning' | 'outdated', string>>;

/**
 * One tool's sessions of the user's own devices (only devices with "Show sessions from <tool>"
 * on). Nothing is asked for, and nothing is returned, while the tool's experimental feature is
 * off (D46, D54) or the server does not know the tool.
 */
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
    queryFn: async () => (await api.get<LocalSessionsResponse>(tool.url)).devices,
    staleTime: 10_000,
    refetchInterval: 30_000,
    enabled: on,
  });
  return { ...query, data: on ? query.data : undefined };
}

/** last path segment of a working directory, for a compact second line */
export function shortCwd(cwd: string | null): string | null {
  if (!cwd) return null;
  const parts = cwd.replace(/\/+$/, '').split('/');
  return parts[parts.length - 1] || cwd;
}

/** one-line explanation for a device whose tool did not answer */
export function deviceHint(d: DeviceLocalSessions, source: ExternalWorkspaceSource = 'herdr'): string | null {
  if (!d.online) return dashboardMessages.t('local.offline', { device: d.deviceName });
  if (d.outdated) return dashboardMessages.t(WORDS[source].outdated, { device: d.deviceName });
  if (!d.available) return d.error ? `${d.deviceName}: ${d.error}` : dashboardMessages.t(WORDS[source].notRunning, { device: d.deviceName });
  return null;
}

/**
 * "In herdr" / "In Orca": agents started in an external workspace tool on the user's computers.
 * A herdr session opens its live view (PLQ-470): watch, or take control and answer the agent in
 * its own TUI; devices or servers without the live relay keep the read-only preview. An Orca
 * session (PLQ-544) opens the same way since PLQ-545 (polled screen, the person's keys), with the
 * read-only preview on older devices and servers. Hidden entirely until a device has the tool's
 * import switched on.
 */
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
  // herdr (PLQ-470), Rex (PLQ-547) and Orca (PLQ-545, with the server's `orca-live`) have a live view
  const live = (source === 'herdr' ? serverLive : source === 'orca' ? serverOrcaLive : source === 'rex') && list.some((d) => d.live === true);
  const titleId = `local-sessions-title-${source}`;
  return (
    <section aria-labelledby={titleId} className="border-t border-border px-1.5 pt-3 pb-1.5" data-source={source}>
      <h3 id={titleId} className="flex items-center gap-2 px-2.5 text-xs font-semibold text-muted">
        <SquareTerminal className="size-3.5" aria-hidden />
        {t(WORDS[source].title)}
        {!live && <span className="font-normal">{t('local.previewOnly')}</span>}
      </h3>
      {sessions.length === 0 ? (
        <p className="px-2.5 py-2 text-xs text-muted">{hints[0] ?? t(WORDS[source].empty)}</p>
      ) : (
        <ul className="mt-1">
          {sessions.map(({ device, session }) => {
            const where = [session.agent, shortCwd(session.cwd), many ? device.deviceName : null].filter(Boolean).join(' · ');
            return (
              <li key={`${device.deviceId}:${session.id}`}>
                <Link
                  to={TOOLS[source].link}
                  params={{ deviceId: device.deviceId, sessionId: session.id }}
                  className="flex min-h-control-md w-full items-center gap-3 rounded-lg px-2.5 py-2 text-left text-sm transition-colors hover:bg-surface-2 focus-visible:outline-2 focus-visible:outline-accent"
                >
                  <span className="grid size-8 shrink-0 place-items-center rounded-[32%] bg-surface-2">
                    <SquareTerminal className="size-4 text-muted" aria-hidden />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium">{session.title ?? session.agent ?? t(WORDS[source].session)}</span>
                    {where && <span className="block truncate text-xs text-muted">{where}</span>}
                  </span>
                  <Badge tone={STATUS_TONE[session.status]}>{STATUS_TEXT[session.status]}</Badge>
                </Link>
              </li>
            );
          })}
        </ul>
      )}
      {sessions.length > 0 && hints.length > 0 && <p className="px-2.5 pb-1 text-xs text-muted">{hints.join(' · ')}</p>}
    </section>
  );
}
