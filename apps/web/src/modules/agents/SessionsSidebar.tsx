import { useMemo } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useRouterState } from '@tanstack/react-router';
import { ChevronRight, Hourglass, Laptop, Server } from 'lucide-react';
import type { AgentRunDetails, AgentStatus, RunStatus } from '@hive/contracts';
import { ModuleSlot, platform, SidebarDetailLink, SidebarHeading, useSession, useSidebarExpandedSet, useWsEvent } from '@/shell';
import { CountBadge, cn } from '@/ui';
import { useActiveRuns, useAgents, useRunnerDevices } from './api';
import { AgentAvatar } from './components';
import { RUN_STATUS } from './format';
import { runWorktree, sessionGroups, worktreeText, type SessionGroup } from './sessions';
import { sessionsMessages } from './sessions.messages';

const { t } = sessionsMessages;

/** the dot on a run's avatar: working while it runs, waiting for a person when blocked */
const DOT: Record<RunStatus, AgentStatus> = {
  queued: 'idle',
  running: 'working',
  blocked: 'blocked',
  waiting_for_runner: 'idle',
  succeeded: 'done',
  failed: 'idle',
  cancelled: 'idle',
};

function useLocalDeviceId(): string | null {
  const { data } = useQuery({
    queryKey: ['agents', 'local-device'],
    enabled: platform.kind === 'desktop',
    queryFn: async () => (await platform.localDevice())?.deviceId ?? null,
    staleTime: 60_000,
  });
  return data ?? null;
}

function RunRow({ run, active }: { run: AgentRunDetails; active: boolean }) {
  const agents = useAgents().data;
  const agent = agents?.find((a) => a.id === run.agentId);
  const name = agent?.name ?? '…';
  const w = runWorktree(run);
  const where = worktreeText(w, t('temporary'));
  const status = run.status === 'running' ? null : RUN_STATUS[run.status].label;
  const detail = [status, where].filter(Boolean).join(' · ');
  return (
    <SidebarDetailLink
      to={`/agents/runs/${run.id}`}
      active={active}
      icon={<AgentAvatar agent={{ name, avatar: agent?.avatar ?? null, status: DOT[run.status], ...(agent?.slug ? { slug: agent.slug } : {}) }} size="xs" withStatus />}
      label={name}
      detail={detail || undefined}
      title={[name, RUN_STATUS[run.status].label, w.path, w.branch].filter(Boolean).join('\n')}
    />
  );
}

function groupName(g: SessionGroup): string {
  if (g.kind === 'server') return t('server');
  if (g.kind === 'waiting') return t('waiting');
  const name = g.device?.name ?? t('unknownDevice');
  return g.local ? t('thisComputer', { name }) : name;
}

function GroupIcon({ g }: { g: SessionGroup }) {
  const Icon = g.kind === 'server' ? Server : g.kind === 'waiting' ? Hourglass : Laptop;
  return <Icon className="size-4" aria-hidden />;
}

/**
 * D80: the Agents section of the sidebar: what works on each of my devices right now. My active
 * runs grouped by device (this computer first), each row with its worktree (folder · branch);
 * other modules add their sessions to a device's group (slot `agents.device.sessions`: Orca / Rex /
 * herdr). A group folds; the choice is remembered in this browser.
 */
export function AgentSessionsSection() {
  const { user } = useSession();
  const qc = useQueryClient();
  const runs = useActiveRuns();
  const devices = useRunnerDevices();
  const localDeviceId = useLocalDeviceId();
  const [isFolded, toggle] = useSidebarExpandedSet('agents.device-folded');
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  // a device going on- or offline changes what is listed
  useWsEvent('runner.device.changed', () => void qc.invalidateQueries({ queryKey: ['runners', 'devices', 'picker'] }));

  const groups = useMemo(() => sessionGroups(runs.data ?? [], devices.data ?? [], { userId: user.id, localDeviceId }), [runs.data, devices.data, user.id, localDeviceId]);

  if (runs.isLoading || devices.isLoading) return null;
  return (
    <div>
      <SidebarHeading>{t('heading')}</SidebarHeading>
      {groups.length === 0 && <p className="px-2 py-1 text-sm text-sidebar-muted">{t('empty')}</p>}
      <div className="space-y-1">
        {groups.map((g) => {
          const folded = isFolded(g.id);
          const name = groupName(g);
          const offline = g.kind === 'device' && g.device !== null && !g.device.online;
          return (
            <div key={g.id} data-testid={`sessions-group-${g.id}`}>
              <button
                type="button"
                aria-expanded={!folded}
                onClick={() => toggle(g.id)}
                className="flex w-full items-center gap-1.5 min-h-control-md rounded-lg px-2 py-0.5 text-left text-sm text-sidebar-fg transition-colors hover:bg-hover focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
              >
                <ChevronRight className={cn('size-3.5 shrink-0 text-sidebar-muted transition-transform motion-reduce:transition-none', !folded && 'rotate-90')} aria-hidden />
                <span className="flex size-5 shrink-0 items-center justify-center text-sidebar-muted">
                  <GroupIcon g={g} />
                </span>
                <span className="min-w-0 flex-1 truncate font-medium">{name}</span>
                {offline && <span className="shrink-0 text-xs text-sidebar-muted">{t('offline')}</span>}
                {g.runs.length > 0 && (
                  <>
                    <span aria-hidden>
                      <CountBadge count={g.runs.length} tone="quiet" />
                    </span>
                    <span className="sr-only">{t('count', { count: g.runs.length })}</span>
                  </>
                )}
              </button>
              {!folded && (
                <div className="ml-3 space-y-px border-l border-sidebar-ink/10 pl-1.5">
                  {g.runs.map((run) => (
                    <RunRow key={run.id} run={run} active={pathname === `/agents/runs/${run.id}`} />
                  ))}
                  {g.kind === 'device' && <ModuleSlot name="agents.device.sessions" props={{ deviceId: g.id }} />}
                  {/* shown only while nothing above rendered a row */}
                  <p className="hidden px-2 py-0.5 text-xs text-sidebar-muted only:block">{t('nothing')}</p>
                </div>
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
}
