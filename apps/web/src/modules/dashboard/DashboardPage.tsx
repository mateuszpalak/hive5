import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate, useRouter, useRouterState } from '@tanstack/react-router';
import { Activity, AlertTriangle, Bot, CheckCircle2, Inbox, LayoutDashboard, MoreHorizontal, Rocket, SlidersHorizontal, Users, Workflow, XCircle } from 'lucide-react';
import { PREVIEW_FEATURE_IDS, type DashboardActivityItem, type DashboardData, type DashboardSettings, type HiveEventType } from '@hive/contracts';
import { AddDeviceCard, api, ModuleSlot, useFeature, useSession, ws, detectMac, isEditableTarget, isModalOpen, matchesShortcut } from '@/shell';
import { Button, Card, CardHeader, Dialog, EmptyState, Menu, NavTabs, PageHeader, Spinner, toast } from '@/ui';
import { DashboardCustomizePanel } from './CustomizePanel';
import { InboxView } from './InboxView';
import { relativeTime } from './inbox-logic';
import { dashboardMessages } from './messages';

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

const IS_MAC = detectMac();

const when = (iso: string) => relativeTime(iso);

function useDashboard(projectId: string | null) {
  const { org } = useSession();
  const qc = useQueryClient();
  const key = useMemo(() => ['dashboard', org.id, projectId ?? ''] as const, [org.id, projectId]);
  const query = useQuery({ queryKey: key, queryFn: () => api.get<DashboardData>('/api/dashboard', { query: projectId ? { projectId } : {} }), refetchInterval: 120_000 });
  // live: any relevant WS event refreshes the dashboard (debounced: events come in bursts)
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

/** Start page (PLAN §14): what needs me now, counters, my limits, recent activity. */
export function DashboardPage() {
  const { t, rich } = dashboardMessages.useT();
  const { user, settings, updateSettings, project } = useSession();
  const dash = (settings['dashboard'] ?? {}) as DashboardSettings;
  // the dashboard follows the app's project context (top bar); null = all projects, org-wide view
  const projectId = project?.id ?? null;
  const saved = resolveWidgets(dash);
  const q = useDashboard(projectId);
  const widgets = saved;
  // "Customize the dashboard" (PLQ-443): a dialog from the header's "…" menu (D61); the all-hidden
  // empty state opens it too
  const [customizing, setCustomizing] = useState(false);
  const openCustomize = () => setCustomizing(true);
  const inboxOn = useFeature(PREVIEW_FEATURE_IDS.inbox);
  // the view is in the URL (D59): /dashboard is the Overview, `?tab=inbox` the Inbox (tab bar, links from
  // notifications and the status bar, back / forward)
  const tabParam = useRouterState({ select: (s) => (s.location.search as Record<string, unknown>)['tab'] });
  const tab: DashboardTab = dashboardTab(tabParam, inboxOn);
  const navigate = useNavigate();
  const openInbox = () => void navigate({ to: '/dashboard', search: { tab: 'inbox' } as never });
  const data = q.data;
  // what the decision hero already lists is not repeated by the counters (one signal per problem)
  const heroOn = widgets.some((w) => w.id === 'decisions' && w.visible);
  const heroShows = useMemo(
    () => (heroOn && data ? { failedRuns: failedRuns(data.activity).length > 0, workflowDecisions: splitDecisions(data.decisions).decide.some((d) => WORKFLOW_DECISION_KINDS.includes(d.kind)) } : {}),
    [heroOn, data],
  );

  const saveDash = (patch: Partial<DashboardSettings>) =>
    void updateSettings({ dashboard: { ...dash, ...patch } }).catch((err: unknown) => toast.error(t('saveFailed'), { description: (err as Error).message }));

  // "/" on the dashboard puts the cursor in "Ask an agent" (outside text fields and dialogs)
  const askInput = useRef<HTMLTextAreaElement | null>(null);
  const askOn = tab === 'overview' && widgets.some((w) => w.id === 'ask' && w.visible);
  useEffect(() => {
    if (!askOn) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.isComposing || !matchesShortcut(e, '/', IS_MAC) || isEditableTarget(e.target) || isModalOpen()) return;
      if (!askInput.current) return;
      e.preventDefault();
      askInput.current.focus();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [askOn]);

  const render = (id: WidgetId): ReactNode => {
    if (!data) return null;
    switch (id) {
      case 'ask':
        return <AskAgentWidget key={id} settings={dash} onSave={saveDash} inputRef={askInput} />;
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
        // "Team limits" right below "My limits" (team module, D59)
        return (
          <div key={id} className="space-y-4 sm:space-y-5">
            <LimitsWidget limits={data.limits} team={data.teamLimits} />
            <ModuleSlot name="dashboard.limits" props={{}} />
          </div>
        );
      case 'activity':
        return <ActivityWidget key={id} items={data.activity} />;
    }
  };

  return (
    <div className="flex h-full flex-col">
      <PageHeader
        icon={<LayoutDashboard />}
        title={t('page.title', { name: user.name.split(' ')[0] || user.email })}
        description={t('page.description')}
        actions={
          <Menu
            align="end"
            items={[{ label: t('customize'), icon: <SlidersHorizontal />, onSelect: openCustomize }]}
            trigger={(p) => (
              <Button {...p} ref={p.ref as never} variant="ghost" size="icon" aria-label={t('more')} title={t('more')}>
                <MoreHorizontal className="size-4" />
              </Button>
            )}
          />
        }
      />
      <Dialog open={customizing} onClose={() => setCustomizing(false)} title={t('customize')} description={t('customize.hint')} size="md">
        <DashboardCustomizePanel />
      </Dialog>
      {inboxOn && (
        <NavTabs<DashboardTab>
          label={t('nav')}
          value={tab}
          items={[
            { id: 'overview', label: t('view.overview'), icon: <LayoutDashboard />, to: '/dashboard' },
            { id: 'inbox', label: t('view.inbox'), icon: <Inbox />, to: '/dashboard', search: { tab: 'inbox' }, count: data ? splitDecisions(data.decisions).decide.length : 0 },
          ]}
        />
      )}
      <div className="min-h-0 flex-1 overflow-y-auto p-4 sm:p-6">
        <OnboardingBar />
        {/* PLQ-577 (D60): agents run only on the person's own devices; without one, say how to add one */}
        <AddDeviceCard />
        {tab === 'inbox' ? (
          <InboxView />
        ) : (
          <>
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
                after={
                  <>
                    {!widgets.some((w) => w.visible) && (
                      <p className="text-sm text-muted lg:col-span-2">
                        {rich('page.allHidden', {
                          link: (
                            <button type="button" className="text-link underline underline-offset-2 hover:text-link-hover" onClick={openCustomize}>
                              {t('customize')}
                            </button>
                          ),
                        })}
                      </p>
                    )}
                    {data && data.unavailable.length > 0 && <p className="text-xs text-muted lg:col-span-2">{t('page.unavailable', { list: data.unavailable.join(', ') })}</p>}
                  </>
                }
              />
            )}
          </>
        )}
      </div>
    </div>
  );
}

// ---- activity -------------------------------------------------------------------------------------

const ACTIVITY_ICON: Record<DashboardActivityItem['kind'], ReactNode> = {
  deploy: <Rocket />,
  workflow_finished: <Workflow />,
  agent_finished: <Bot />,
  artifact: <Inbox />,
  knowledge: <Inbox />,
  task_done: <CheckCircle2 />,
  handoff: <Users />,
};

function ActivityWidget({ items }: { items: DashboardActivityItem[] }) {
  const { t } = dashboardMessages.useT();
  const router = useRouter();
  return (
    <Card>
      <CardHeader title={t('widget.activity')} />
      {items.length === 0 ? (
        <p className="flex items-center gap-2 p-4 text-sm text-muted">
          <Activity className="size-4" /> {t('activity.empty')}
        </p>
      ) : (
        <ol className="space-y-0 p-2">
          {items.map((a) => (
            <li key={a.key}>
              <button type="button" onClick={() => router.history.push(a.link)} className="flex w-full items-start gap-2 rounded-lg px-2 py-1.5 text-left text-sm hover:bg-surface-2">
                <span className={`mt-0.5 [&>svg]:size-4 ${a.status === 'failed' ? 'text-danger' : a.status === 'succeeded' ? 'text-success' : 'text-muted'}`}>
                  {a.status === 'failed' ? <XCircle /> : ACTIVITY_ICON[a.kind]}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="block truncate">{a.title}</span>
                  {a.detail && <span className="block truncate text-xs text-muted">{a.detail}</span>}
                </span>
                <span className="shrink-0 text-xs text-muted">{when(a.at)}</span>
              </button>
            </li>
          ))}
        </ol>
      )}
    </Card>
  );
}
