import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { RefreshCw, SquareTerminal } from 'lucide-react';
import type { AgentStatus, DeviceLocalSessions, LocalSession, LocalSessionScreenResponse, LocalSessionsResponse } from '@hive/contracts';
import { api, useSession, useWsEvent } from '@/shell';
import { Button, cn, Dialog, Spinner, StatusDot } from '@/ui';

/** readable warning text on the honey tint (≥ 4.5:1 in both themes) */
const WARN_TEXT = 'text-[color-mix(in_oklab,var(--color-warning)_80%,var(--color-fg))]';

const STATUS_TEXT: Record<LocalSession['status'], string> = {
  working: 'pracuje…',
  blocked: 'czeka na Ciebie',
  done: 'gotowe',
  idle: 'bezczynny',
  unknown: 'bez statusu',
};

const dotStatus = (s: LocalSession['status']): AgentStatus => (s === 'unknown' ? 'idle' : s);

export const localSessionsKey = (orgId: string) => ['runners', 'local-sessions', orgId] as const;

/** herdr sessions of the user's own devices (only devices with „Pokaż sesje z herdr" on) */
export function useLocalSessions() {
  const { org } = useSession();
  const qc = useQueryClient();
  useWsEvent('runner.local_sessions.changed', () => void qc.invalidateQueries({ queryKey: localSessionsKey(org.id) }));
  useWsEvent('runner.device.changed', () => void qc.invalidateQueries({ queryKey: localSessionsKey(org.id) }));
  return useQuery({
    queryKey: localSessionsKey(org.id),
    queryFn: async () => (await api.get<LocalSessionsResponse>('/api/runners/local-sessions')).devices,
    staleTime: 10_000,
    refetchInterval: 30_000,
  });
}

/** last path segment of a working directory, for a compact second line */
export function shortCwd(cwd: string | null): string | null {
  if (!cwd) return null;
  const parts = cwd.replace(/\/+$/, '').split('/');
  return parts[parts.length - 1] || cwd;
}

/**
 * the herdr command that opens the session in a terminal (to answer the agent there). herdr core
 * (the Herdr app) reports its sessions as `hc` / `hc-<session>`, the herdr TUI as `default` / a name.
 */
export function attachCommand(s: Pick<LocalSession, 'herdrSession' | 'paneId'>): string {
  if (s.herdrSession === 'hc') return `hc attach ${s.paneId}`;
  if (s.herdrSession.startsWith('hc-')) return `HC_SESSION=${s.herdrSession.slice(3)} hc attach ${s.paneId}`;
  return `herdr ${s.herdrSession === 'default' ? '' : `--session ${s.herdrSession} `}agent attach ${s.paneId}`;
}

/** one-line explanation for a device whose herdr did not answer */
export function deviceHint(d: DeviceLocalSessions): string | null {
  if (!d.online) return `${d.deviceName} jest offline`;
  if (!d.available) return d.error ? `${d.deviceName}: ${d.error}` : `herdr nie działa na ${d.deviceName}`;
  return null;
}

/**
 * „W herdr": agents started in herdr on the user's computers, read-only (Hive5 does not run them).
 * Hidden entirely until a device has the import switched on.
 */
export function LocalSessionsSection() {
  const devices = useLocalSessions();
  const [open, setOpen] = useState<{ device: DeviceLocalSessions; session: LocalSession } | null>(null);
  const list = devices.data ?? [];
  if (list.length === 0) return null;
  const sessions = list.flatMap((d) => d.sessions.map((s) => ({ device: d, session: s })));
  const hints = list.map(deviceHint).filter((h): h is string => h !== null);
  const many = list.length > 1;
  return (
    <section aria-labelledby="local-sessions-title" className="border-t border-border px-1.5 pt-3 pb-1.5">
      <h3 id="local-sessions-title" className="flex items-center gap-2 px-2.5 text-xs font-semibold text-muted">
        <SquareTerminal className="size-3.5" aria-hidden />W herdr
        <span className="font-normal">· tylko podgląd</span>
      </h3>
      {sessions.length === 0 ? (
        <p className="px-2.5 py-2 text-xs text-muted">{hints[0] ?? 'Żaden agent nie działa teraz w herdr.'}</p>
      ) : (
        <ul className="mt-1">
          {sessions.map(({ device, session }) => {
            const where = [session.agent, shortCwd(session.cwd), many ? device.deviceName : null].filter(Boolean).join(' · ');
            return (
              <li key={`${device.deviceId}:${session.id}`}>
                <button
                  type="button"
                  onClick={() => setOpen({ device, session })}
                  className="flex w-full items-center gap-3 rounded-lg px-2.5 py-2 text-left text-sm transition-colors hover:bg-surface-2 focus-visible:outline-2 focus-visible:outline-accent"
                >
                  <span className="grid size-8 shrink-0 place-items-center rounded-[32%] bg-surface-2">
                    <SquareTerminal className="size-4 text-muted" aria-hidden />
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block truncate font-medium">{session.title ?? session.agent ?? 'Sesja herdr'}</span>
                    {where && <span className="block truncate text-xs text-muted">{where}</span>}
                  </span>
                  <StatusDot status={dotStatus(session.status)} pulse={session.status === 'working'} />
                  {session.status === 'blocked' ? (
                    <span className={cn('rounded-full bg-accent-soft px-2 py-0.5 text-xs font-medium', WARN_TEXT)}>{STATUS_TEXT.blocked}</span>
                  ) : (
                    <span className="text-xs text-muted">{STATUS_TEXT[session.status]}</span>
                  )}
                </button>
              </li>
            );
          })}
        </ul>
      )}
      {sessions.length > 0 && hints.length > 0 && <p className="px-2.5 pb-1 text-xs text-muted">{hints.join(' · ')}</p>}
      {open && <LocalSessionDialog device={open.device} session={open.session} onClose={() => setOpen(null)} />}
    </section>
  );
}

function LocalSessionDialog({ device, session, onClose }: { device: DeviceLocalSessions; session: LocalSession; onClose: () => void }) {
  const screen = useQuery({
    queryKey: ['runners', 'local-sessions', 'screen', device.deviceId, session.id],
    queryFn: async () =>
      (await api.get<LocalSessionScreenResponse>(`/api/runners/local-sessions/${device.deviceId}/screen?sessionId=${encodeURIComponent(session.id)}&lines=200`)).text,
    retry: false,
    refetchInterval: session.status === 'working' ? 5000 : false,
  });
  const meta = [session.agent, STATUS_TEXT[session.status], device.deviceName].filter(Boolean).join(' · ');
  return (
    <Dialog
      open
      onClose={onClose}
      size="lg"
      title={session.title ?? session.agent ?? 'Sesja herdr'}
      description={meta}
      footer={
        <>
          <p className="mr-auto text-xs text-muted">
            Odpowiedz agentowi w herdr: <code className="font-mono">{attachCommand(session)}</code>
          </p>
          <Button variant="ghost" icon={<RefreshCw className="size-4" />} loading={screen.isFetching} onClick={() => void screen.refetch()}>
            Odśwież
          </Button>
          <Button variant="primary" onClick={onClose}>
            Zamknij
          </Button>
        </>
      }
    >
      {screen.isLoading ? (
        <div className="flex justify-center p-6">
          <Spinner />
        </div>
      ) : screen.error ? (
        <p className="text-sm text-danger">{(screen.error as Error).message}</p>
      ) : (
        <pre className="max-h-[60vh] overflow-auto rounded-lg bg-surface-2 p-3 font-mono text-xs leading-relaxed whitespace-pre-wrap text-fg tabular-nums selection:bg-accent/30">
          {screen.data?.trim() ? screen.data : 'Pusto — herdr nie ma jeszcze tekstu z tej sesji.'}
        </pre>
      )}
      {session.cwd && <p className="mt-2 truncate font-mono text-xs text-muted">{session.cwd}</p>}
    </Dialog>
  );
}
