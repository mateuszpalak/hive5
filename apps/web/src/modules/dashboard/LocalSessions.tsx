import { Link } from '@tanstack/react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { SquareTerminal } from 'lucide-react';
import { PREVIEW_FEATURE_IDS, type DeviceLocalSessions, type LocalSession, type LocalSessionsResponse } from '@hive/contracts';
import { api, lazyRecord, useFeature, useServerCapability, useSession, useWsEvent } from '@/shell';
import { Badge, type BadgeTone } from '@/ui';
import { dashboardMessages } from './messages';

const STATUS_TEXT = lazyRecord(['working', 'blocked', 'done', 'idle', 'unknown'] as const satisfies readonly LocalSession['status'][], (s) => dashboardMessages.t(`local.${s}`));

/** the state chip: amber only when the agent waits for a person (D15) */
const STATUS_TONE: Record<LocalSession['status'], BadgeTone> = { working: 'info', blocked: 'waiting', done: 'success', idle: 'neutral', unknown: 'neutral' };

export const localSessionsKey = (orgId: string) => ['runners', 'local-sessions', orgId] as const;

/**
 * herdr sessions of the user's own devices (only devices with "Show sessions from herdr" on).
 * Nothing is asked for, and nothing is returned, while the experimental herdr feature is off (D46).
 */
export function useLocalSessions() {
  const { org } = useSession();
  const herdr = useFeature(PREVIEW_FEATURE_IDS.herdr);
  const qc = useQueryClient();
  useWsEvent('runner.local_sessions.changed', () => void qc.invalidateQueries({ queryKey: localSessionsKey(org.id) }));
  useWsEvent('runner.device.changed', () => void qc.invalidateQueries({ queryKey: localSessionsKey(org.id) }));
  const query = useQuery({
    queryKey: localSessionsKey(org.id),
    queryFn: async () => (await api.get<LocalSessionsResponse>('/api/runners/local-sessions')).devices,
    staleTime: 10_000,
    refetchInterval: 30_000,
    enabled: herdr,
  });
  return { ...query, data: herdr ? query.data : undefined };
}

/** last path segment of a working directory, for a compact second line */
export function shortCwd(cwd: string | null): string | null {
  if (!cwd) return null;
  const parts = cwd.replace(/\/+$/, '').split('/');
  return parts[parts.length - 1] || cwd;
}

/** one-line explanation for a device whose herdr did not answer */
export function deviceHint(d: DeviceLocalSessions): string | null {
  if (!d.online) return dashboardMessages.t('local.offline', { device: d.deviceName });
  if (!d.available) return d.error ? `${d.deviceName}: ${d.error}` : dashboardMessages.t('local.notRunning', { device: d.deviceName });
  return null;
}

/**
 * "In herdr": agents started in herdr on the user's computers. Each one opens its live view
 * (PLQ-470, the runners module's `/herdr/<device>/<session>`): watch, or take control and answer
 * the agent in its own TUI. Devices or servers without the live relay keep the read-only preview.
 * Hidden entirely until a device has the import switched on.
 */
export function LocalSessionsSection() {
  const { t } = dashboardMessages.useT();
  const devices = useLocalSessions();
  const serverLive = useServerCapability('herdr-live') !== false;
  const list = devices.data ?? [];
  if (list.length === 0) return null;
  const sessions = list.flatMap((d) => d.sessions.map((s) => ({ device: d, session: s })));
  const hints = list.map(deviceHint).filter((h): h is string => h !== null);
  const many = list.length > 1;
  const live = serverLive && list.some((d) => d.live === true);
  return (
    <section aria-labelledby="local-sessions-title" className="border-t border-border px-1.5 pt-3 pb-1.5">
      <h3 id="local-sessions-title" className="flex items-center gap-2 px-2.5 text-xs font-semibold text-muted">
        <SquareTerminal className="size-3.5" aria-hidden />
        {t('local.title')}
        {!live && <span className="font-normal">{t('local.previewOnly')}</span>}
      </h3>
      {sessions.length === 0 ? (
        <p className="px-2.5 py-2 text-xs text-muted">{hints[0] ?? t('local.empty')}</p>
      ) : (
        <ul className="mt-1">
          {sessions.map(({ device, session }) => {
            const where = [session.agent, shortCwd(session.cwd), many ? device.deviceName : null].filter(Boolean).join(' · ');
            return (
              <li key={`${device.deviceId}:${session.id}`}>
                <Link
                  to="/herdr/$deviceId/$sessionId"
                  params={{ deviceId: device.deviceId, sessionId: session.id }}
                  className="flex min-h-control-md w-full items-center gap-3 rounded-lg px-2.5 py-2 text-left text-sm transition-colors hover:bg-surface-2 focus-visible:outline-2 focus-visible:outline-accent"
                >
                  <span className="grid size-8 shrink-0 place-items-center rounded-[32%] bg-surface-2">
                    <SquareTerminal className="size-4 text-muted" aria-hidden />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium">{session.title ?? session.agent ?? t('local.session')}</span>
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
