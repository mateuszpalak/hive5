import { useMemo, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate, useRouterState } from '@tanstack/react-router';
import { ChevronRight, Laptop } from 'lucide-react';
import type { AgentRunDetails, AgentStatus, AgentWorkItem, Device } from '@hive/contracts';
import { collapseList, formatTime, ModuleSlot, platform, SidebarAddButton, SidebarDetailLink, SidebarHeading, useSession, useSidebarExpandedSet, useWsEvent } from '@/shell';
import { Button, CountBadge, cn } from '@/ui';
import { useActiveRuns, useAgents, useAgentWork, useMyRecentRuns, useRunnerDevices } from './api';
import { workChip } from './at-work';
import { AgentAvatar } from './components';
import { RUN_STATUS, runTitle } from './format';
import { deviceGroups, deviceIdOfRun, finishedToday, runWorktree, sessionStateGroups, worktreeText, type DeviceGroup, type SessionState, type SessionStateGroup, type WorkByRun } from './sessions';
import { sessionsMessages } from './sessions.messages';
import { workMessages } from './work.messages';

const { t } = sessionsMessages;

const SHOWN_FIRST = 5;

function useLocalDeviceId(): string | null {
  const { data } = useQuery({
    queryKey: ['agents', 'local-device'],
    enabled: platform.kind === 'desktop',
    queryFn: async () => (await platform.localDevice())?.deviceId ?? null,
    staleTime: 60_000,
  });
  return data ?? null;
}

interface PlaceNames {
  devices: readonly Device[];
  localDeviceId: string | null;
}

function placeName(run: AgentRunDetails, { devices, localDeviceId }: PlaceNames): string | null {
  const id = deviceIdOfRun(run);
  if (id === null) return run.runner === 'server' ? t('server') : null;
  return id === localDeviceId ? null : (devices.find((d) => d.id === id)?.name ?? t('unknownDevice'));
}

function stateWord(run: AgentRunDetails, state: SessionState, item: AgentWorkItem | undefined): string | null {
  switch (state) {
    case 'waiting':
      return null;
    case 'working':
      return run.status === 'running' ? null : RUN_STATUS.queued.label;
    case 'stuck':
      return item?.state === 'stuck' ? workChip(item).label : RUN_STATUS[run.status].label;
    case 'finished':
      return run.status === 'succeeded' ? null : RUN_STATUS[run.status].label;
  }
}

function avatarDot(run: AgentRunDetails, state: SessionState): AgentStatus {
  if (state === 'waiting') return 'blocked';
  return run.status === 'running' ? 'working' : 'idle';
}

function RunRow({ run, state, item, places, active }: { run: AgentRunDetails; state: SessionState; item: AgentWorkItem | undefined; places: PlaceNames; active: boolean }) {
  const agents = useAgents().data;
  const agent = agents?.find((a) => a.id === run.agentId);
  const name = agent?.name ?? '…';
  const w = runWorktree(run);
  const title = runTitle(run);
  const word = stateWord(run, state, item);
  const place = placeName(run, places);
  const where = state === 'finished' ? [run.finishedAt ? formatTime(run.finishedAt, { hour: '2-digit', minute: '2-digit' }) : null] : [place, worktreeText(w, t('temporary'))];
  return (
    <SidebarDetailLink
      to={`/agents/runs/${run.id}`}
      active={active}
      icon={<AgentAvatar agent={{ name, avatar: agent?.avatar ?? null, status: avatarDot(run, state), ...(agent?.slug ? { slug: agent.slug } : {}) }} size="xs" withStatus={state !== 'finished'} />}
      label={title || name}
      detail={[name, word, ...where].filter(Boolean).join(' · ')}
      title={[title, name, word ?? RUN_STATUS[run.status].label, place, w.path, w.branch].filter(Boolean).join('\n')}
    />
  );
}

function StateSection({ group: { state, runs }, work, places, pathname }: { group: SessionStateGroup; work: WorkByRun; places: PlaceNames; pathname: string }) {
  const [all, setAll] = useState(false);
  const name = state === 'finished' ? t('finished') : workMessages.t(`group.${state}`);
  const { shown, hidden } = collapseList(runs, SHOWN_FIRST, (r) => pathname === `/agents/runs/${r.id}`);
  return (
    <section aria-label={name} data-testid={`sessions-${state}`}>
      <SidebarHeading>{name}</SidebarHeading>
      <div className="space-y-px">
        {(all ? runs : shown).map((run) => (
          <RunRow key={run.id} run={run} state={state} item={work.get(run.id)} places={places} active={pathname === `/agents/runs/${run.id}`} />
        ))}
      </div>
      {hidden > 0 && (
        <Button size="sm" variant="ghost" aria-expanded={all} onClick={() => setAll(!all)} className="text-sidebar-muted">
          {all ? workMessages.t('less') : workMessages.t('more', { count: hidden })}
        </Button>
      )}
    </section>
  );
}

function deviceName(g: DeviceGroup): string {
  const name = g.device?.name ?? t('unknownDevice');
  return g.local ? t('thisComputer', { name }) : name;
}

export function AgentSessionsSection() {
  const { user } = useSession();
  const qc = useQueryClient();
  const runs = useActiveRuns();
  const { data: recent } = useMyRecentRuns();
  const { data: work } = useAgentWork();
  const devices = useRunnerDevices();
  const localDeviceId = useLocalDeviceId();
  const [isFolded, toggle] = useSidebarExpandedSet('agents.device-folded');
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const navigate = useNavigate();
  useWsEvent('runner.device.changed', () => void qc.invalidateQueries({ queryKey: ['runners', 'devices', 'picker'] }));

  const groups = useMemo(() => deviceGroups(runs.data ?? [], devices.data ?? [], { userId: user.id, localDeviceId }), [runs.data, devices.data, user.id, localDeviceId]);
  const workByRun = useMemo<WorkByRun>(() => new Map((work ?? []).map((w) => [w.runId, w])), [work]);
  const states = useMemo(() => sessionStateGroups(runs.data ?? [], finishedToday(recent ?? [], user.id), workByRun), [runs.data, recent, user.id, workByRun]);
  const places: PlaceNames = { devices: devices.data ?? [], localDeviceId };

  if (runs.isLoading || devices.isLoading) return null;
  return (
    <div className="space-y-4">
      {states.length === 0 && <p className="px-2 py-1 text-sm text-sidebar-muted">{t('empty')}</p>}
      {states.map((group) => (
        <StateSection key={group.state} group={group} work={workByRun} places={places} pathname={pathname} />
      ))}
      <section aria-label={t('devices')}>
        <SidebarHeading action={<SidebarAddButton label={t('addMachine')} onClick={() => void navigate({ to: '/settings', search: { tab: 'devices' } as never })} />}>{t('devices')}</SidebarHeading>
        {groups.length === 0 && <p className="px-2 py-1 text-sm text-sidebar-muted">{t('noDevices')}</p>}
        <div className="space-y-1">
          {groups.map((g) => {
            const folded = isFolded(g.id);
            const name = deviceName(g);
            const offline = g.device !== null && !g.device.online;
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
                    <Laptop className="size-4" aria-hidden />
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
                    <ModuleSlot name="agents.device.sessions" props={{ deviceId: g.id }} />
                    <p className="hidden px-2 py-0.5 text-xs text-sidebar-muted only:block">{t(g.runs.length > 0 ? 'above' : 'nothing')}</p>
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </section>
    </div>
  );
}
