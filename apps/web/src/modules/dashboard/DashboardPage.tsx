import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate, useRouterState } from '@tanstack/react-router';
import { AlertTriangle, Bot, CheckCircle2, Inbox, LayoutDashboard, MoreHorizontal, Rocket, SlidersHorizontal, Users, Workflow, XCircle } from 'lucide-react';
import { dashboardDataSchema, PREVIEW_FEATURE_IDS, type DashboardActivityItem, type DashboardSettings, type HiveEventType } from '@hive/contracts';
import { AddDeviceCard, api, useFeature, useSession, ws } from '@/shell';
import { Button, cn, Dialog, EmptyState, ListGroup, ListRow, Menu, NavTabs, PageHeader, Spinner, toast } from '@/ui';
import { DashboardCustomizePanel } from './CustomizePanel';
import { InboxView } from './InboxView';
import { relativeTime } from './inbox-logic';
import { useInboxCount } from './inbox-count';
import { activityMessages } from './activity.messages';
import { dashboardMessages } from './messages';
import { useSpaLinks } from './spa-links';

import { CountersWidget } from './CountersWidget';
import { DASHBOARD_EVENTS, failedRuns, resolveWidgets, splitDecisions, WORKFLOW_DECISION_KINDS, type WidgetId } from './logic';
import { DashboardGrid } from './DashboardGrid';
import { DecisionsWidget } from './DecisionsWidget';
import { AgentsWidget } from './AgentsWidget';
import { RemindersWidget, UsageWidget } from './V3Widgets';
import { LimitsWidget } from './LimitsWidget';
import { AskAgentWidget } from './AskAgentWidget';
import { RecapWidget } from './RecapWidget';
import { OnboardingBar } from './OnboardingBar';
import { dashboardTab, type DashboardTab } from './tab';
import { HOME_CONTENT } from './layout';
import { HomeGreeting } from './HomeGreeting';
import { HOME_LIST, HOME_ROW, HomeEmpty, HomeSection } from './HomeSection';

const when = (iso: string) => relativeTime(iso);

function useDashboard(projectId: string | null) {
  const { org } = useSession();
  const qc = useQueryClient();
  const key = useMemo(() => ['dashboard', org.id, projectId ?? ''] as const, [org.id, projectId]);
  const query = useQuery({ queryKey: key, queryFn: () => api.get('/api/dashboard', dashboardDataSchema, { query: projectId ? { projectId } : {} }), refetchInterval: 120_000 });
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    const refresh = () => {
      if (timer.current) return;
      timer.current = setTimeout(() => {
        timer.current = null;
        void qc.invalidateQueries({ queryKey: ['dashboard', org.id] });
      }, 600);
    };
    const offs = DASHBOARD_EVENTS.map((type) => ws.on(type as HiveEventType, refresh));
    return () => {
      offs.forEach((off) => off());
      if (timer.current) clearTimeout(timer.current);
      timer.current = null;
    };
  }, [qc, org.id]);
  return query;
}

export function DashboardPage() {
  const { t, rich } = dashboardMessages.useT();
  const { user, settings, updateSettings, project } = useSession();
  const dash = (settings['dashboard'] ?? {}) as DashboardSettings;
  const projectId = project?.id ?? null;
  const saved = resolveWidgets(dash);
  const q = useDashboard(projectId);
  const widgets = saved;
  const [customizing, setCustomizing] = useState(false);
  const openCustomize = () => setCustomizing(true);
  const inboxOn = useFeature(PREVIEW_FEATURE_IDS.inbox);
  const inboxCount = useInboxCount(projectId, inboxOn);
  const tabParam = useRouterState({ select: (s) => (s.location.search as Record<string, unknown>)['tab'] });
  const tab: DashboardTab = dashboardTab(tabParam, inboxOn);
  const navigate = useNavigate();
  const openInbox = () => void navigate({ to: '/dashboard', search: { tab: 'inbox' } as never });
  const data = q.data;
  const heroOn = widgets.some((w) => w.id === 'decisions' && w.visible);
  const heroShows = useMemo(
    () => (heroOn && data ? { failedRuns: failedRuns(data.activity).length > 0, workflowDecisions: splitDecisions(data.decisions).decide.some((d) => WORKFLOW_DECISION_KINDS.includes(d.kind)) } : {}),
    [heroOn, data],
  );

  const saveDash = (patch: Partial<DashboardSettings>) =>
    void updateSettings({ dashboard: { ...dash, ...patch } }).catch((err: unknown) => toast.error(t('saveFailed'), { description: (err as Error).message }));

  const render = (id: WidgetId): ReactNode => {
    if (!data) return null;
    switch (id) {
      case 'ask':
        return <AskAgentWidget key={id} settings={dash} onSave={saveDash} />;
      case 'recap':
        return <RecapWidget key={id} data={data} settings={dash} onSave={saveDash} />;
      case 'reminders':
        return <RemindersWidget key={id} />;
      case 'usage':
        return <UsageWidget key={id} />;
      case 'decisions':
        return <DecisionsWidget key={id} decisions={data.decisions} activity={data.activity} {...(inboxOn ? { onOpenInbox: openInbox } : {})} />;
      case 'counters':
        return <CountersWidget key={id} data={data} shownElsewhere={heroShows} inboxOn={inboxOn} />;
      case 'agents':
        return <AgentsWidget key={id} data={data} />;
      case 'limits':
        return <LimitsWidget key={id} limits={data.limits} team={data.teamLimits} />;
      case 'activity':
        return <ActivityWidget key={id} items={data.activity} />;
    }
  };

  const lead = (
    <>
      <OnboardingBar />
      <AddDeviceCard />
    </>
  );
  const moreMenu = (
    <Menu
      align="end"
      items={[{ label: t('customize'), icon: <SlidersHorizontal />, onSelect: openCustomize }]}
      trigger={(p) => (
        <Button {...p} ref={p.ref as never} variant="ghost" size="icon" aria-label={t('more')} title={t('more')}>
          <MoreHorizontal className="size-4" />
        </Button>
      )}
    />
  );
  const firstName = user.name.split(' ')[0] || user.email;
  return (
    <div className="flex h-full flex-col">
      {tab === 'inbox' && <PageHeader title={t('view.inbox')} actions={moreMenu} />}
      <Dialog open={customizing} onClose={() => setCustomizing(false)} title={t('customize')} description={t('customize.hint')} size="md">
        <DashboardCustomizePanel />
      </Dialog>
      {inboxOn && (
        <NavTabs<DashboardTab>
          label={t('nav')}
          className="md:hidden"
          value={tab}
          items={[
            { id: 'overview', label: t('view.overview'), icon: <LayoutDashboard />, to: '/dashboard' },
            { id: 'inbox', label: t('view.inbox'), icon: <Inbox />, to: '/dashboard', search: { tab: 'inbox' }, count: inboxCount },
          ]}
        />
      )}
      {tab === 'inbox' ? (
        <InboxView lead={lead} />
      ) : (
        <div className="min-h-0 flex-1 overflow-y-auto">
          <div className={HOME_CONTENT}>
            <HomeGreeting name={firstName} actions={moreMenu} />
            {!data && <div className="mx-auto w-full max-w-5xl empty:hidden">{lead}</div>}
            {q.isLoading ? (
              <div className="flex justify-center p-10">
                <Spinner />
              </div>
            ) : q.error ? (
              <EmptyState icon={<AlertTriangle />} title={t('page.loadFailed')} description={(q.error as Error).message} action={<Button onClick={() => void q.refetch()}>{t('retry')}</Button>} />
            ) : (
              <DashboardGrid
                widgets={widgets}
                render={render}
                lead={lead}
                after={
                  <>
                    {!widgets.some((w) => w.visible) && (
                      <p className="text-sm text-muted">
                        {rich('page.allHidden', {
                          link: (
                            <button type="button" className="text-link underline underline-offset-2 hover:text-link-hover" onClick={openCustomize}>
                              {t('customize')}
                            </button>
                          ),
                        })}
                      </p>
                    )}
                    {data && data.unavailable.length > 0 && <p className="text-xs text-muted">{t('page.unavailable', { list: data.unavailable.join(', ') })}</p>}
                  </>
                }
              />
            )}
          </div>
        </div>
      )}
    </div>
  );
}

const ACTIVITY_ICON: Record<DashboardActivityItem['kind'], ReactNode> = {
  deploy: <Rocket />,
  workflow_finished: <Workflow />,
  agent_finished: <Bot />,
  artifact: <Inbox />,
  knowledge: <Inbox />,
  task_done: <CheckCircle2 />,
  handoff: <Users />,
};

export const ACTIVITY_STEP = 8;

export function ActivityWidget({ items }: { items: DashboardActivityItem[] }) {
  const { t } = dashboardMessages.useT();
  const spa = useSpaLinks();
  const [shown, setShown] = useState(ACTIVITY_STEP);
  return (
    <HomeSection title={t('widget.activity')}>
      {items.length === 0 ? (
        <HomeEmpty>{t('activity.empty')}</HomeEmpty>
      ) : (
        <ListGroup onClick={spa} className={HOME_LIST}>
          {items.slice(0, shown).map((a) => (
            <ListRow
              key={a.key}
              className={HOME_ROW}
              href={a.link}
              leading={<span className={cn('[&>svg]:size-4', a.status === 'failed' ? 'text-danger' : 'text-muted')}>{a.status === 'failed' ? <XCircle /> : ACTIVITY_ICON[a.kind]}</span>}
              title={a.title}
              {...(a.detail ? { description: a.detail } : {})}
              meta={<span className="font-mono text-xs">{when(a.at)}</span>}
            />
          ))}
        </ListGroup>
      )}
      {items.length > shown && (
        <Button size="sm" variant="ghost" className="mt-2" onClick={() => setShown((n) => n + ACTIVITY_STEP)}>
          {activityMessages.t('more', { count: Math.min(ACTIVITY_STEP, items.length - shown) })}
        </Button>
      )}
    </HomeSection>
  );
}
