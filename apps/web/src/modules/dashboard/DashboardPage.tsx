import { useMemo, useState, type ReactNode } from 'react';
import { useRouterState } from '@tanstack/react-router';
import { AlertTriangle, Bot, Hand, CheckCircle2, Inbox, LayoutDashboard, MoreHorizontal, Rocket, SlidersHorizontal, Users, Workflow, XCircle } from 'lucide-react';
import { PREVIEW_FEATURE_IDS, type DashboardActivityItem, type DashboardSettings, errorMessage, waitingDecisions } from '@hive/contracts';
import { useFeature, useSession } from '@/shell';
import { Badge, Button, cn, Dialog, EmptyState, ListGroup, ListRow, Menu, NavTabs, PageHeader, Spinner, toast } from '@/ui';
import { DashboardCustomizePanel } from './CustomizePanel';
import { InboxView } from './InboxView';
import { relativeTime } from './inbox-logic';
import { useInboxCount } from './inbox-count';
import { activityMessages } from './activity.messages';
import { dashboardMessages } from './messages';
import { dashboardViewMessages } from './views.messages';
import { useSpaLinks } from './spa-links';

import { CountersWidget } from './CountersWidget';
import { dashboardSettingsOf, dashboardWrite, failedRuns, resolveWidgets, WORKFLOW_DECISION_KINDS, type WidgetId } from './logic';
import { DashboardGrid } from './DashboardGrid';
import { DecisionsWidget } from './DecisionsWidget';
import { AgentsWidget } from './AgentsWidget';
import { RemindersWidget, UsageWidget } from './V3Widgets';
import { LimitsWidget } from './LimitsWidget';
import { AskAgentWidget } from './AskAgentWidget';
import { RecapWidget } from './RecapWidget';
import { SetupCard } from './SetupCard';
import { dashboardTab, type DashboardTab } from './tab';
import { useDashboard } from './dashboard-query';
import { NeedsView } from './NeedsView';
import { HOME_CONTENT } from './layout';
import { HomeGreeting } from './HomeGreeting';
import { HomeFold } from './HomeFold';
import { HOME_LIST, HOME_ROW, HomeEmpty, HomeSection } from './HomeSection';

const when = (iso: string) => relativeTime(iso);

export function DashboardPage() {
  const { t, rich } = dashboardMessages.useT();
  const { user, settings, updateSettings, project } = useSession();
  const dash = dashboardSettingsOf(settings);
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
  const data = q.data;
  const heroOn = widgets.some((w) => w.id === 'decisions' && w.visible);
  const heroShows = useMemo(
    () =>
      heroOn && data
        ? {
            failedRuns: failedRuns(data.activity).length > 0,
            workflowDecisions: waitingDecisions(data.decisions).some((d) => WORKFLOW_DECISION_KINDS.includes(d.kind)),
            waiting: waitingDecisions(data.decisions).length > 0,
          }
        : {},
    [heroOn, data],
  );

  const saveDash = (patch: Partial<DashboardSettings>) =>
    void updateSettings({ dashboard: dashboardWrite(settings, patch) }).catch((err: unknown) => toast.error(t('saveFailed'), { description: errorMessage(err) }));

  const render = (id: WidgetId): ReactNode => {
    if (!data) return null;
    switch (id) {
      case 'ask':
        return <AskAgentWidget key={id} settings={dash} onSave={saveDash} />;
      case 'recap':
        return <RecapWidget key={id} data={data} settings={dash} waitingShownElsewhere={heroOn} onSave={saveDash} />;
      case 'reminders':
        return <RemindersWidget key={id} />;
      case 'usage':
        return <UsageWidget key={id} />;
      case 'decisions':
        return <DecisionsWidget key={id} decisions={data.decisions} activity={data.activity} />;
      case 'counters':
        return <CountersWidget key={id} data={data} shownElsewhere={heroShows} inboxOn={inboxOn} />;
      case 'agents':
        return <AgentsWidget key={id} />;
      case 'limits':
        return <LimitsWidget key={id} limits={data.limits} team={data.teamLimits} />;
      case 'activity':
        return <ActivityWidget key={id} items={data.activity} />;
    }
  };

  const lead = <SetupCard />;
  const waiting = data ? waitingDecisions(data.decisions).length : 0;
  const needsPerson = waiting > 0 || (data ? failedRuns(data.activity).length > 0 : false);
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
      <Dialog open={customizing} onClose={() => setCustomizing(false)} title={t('customize')} description={t('customize.hint')} size="md">
        <DashboardCustomizePanel />
      </Dialog>
      <NavTabs<DashboardTab>
        label={t('nav')}
        className="md:hidden"
        value={tab}
        items={[
          { id: 'overview', label: t('view.overview'), icon: <LayoutDashboard />, to: '/dashboard' },
          { id: 'needs', label: dashboardViewMessages.t('needs'), icon: <Hand />, to: '/dashboard', search: { tab: 'needs' }, count: waiting },
          ...(inboxOn ? [{ id: 'inbox' as const, label: t('view.inbox'), icon: <Inbox />, to: '/dashboard', search: { tab: 'inbox' }, count: inboxCount }] : []),
        ]}
      />
      {tab === 'inbox' && <PageHeader title={t('view.inbox')} actions={moreMenu} />}
      {tab === 'inbox' ? (
        <InboxView />
      ) : tab === 'needs' ? (
        <NeedsView data={data} error={q.error} onRetry={() => void q.refetch()} />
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
              <EmptyState icon={<AlertTriangle />} title={t('page.loadFailed')} description={errorMessage(q.error)} action={<Button onClick={() => void q.refetch()}>{t('retry')}</Button>} />
            ) : (
              <DashboardGrid
                widgets={widgets}
                render={render}
                lead={lead}
                leadAfterNeeds={needsPerson}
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
  if (items.length === 0)
    return (
      <HomeSection title={t('widget.activity')}>
        <HomeEmpty>{t('activity.empty')}</HomeEmpty>
      </HomeSection>
    );
  const failed = items.filter((a) => a.status === 'failed').length;
  return (
    <HomeFold
      title={t('widget.activity')}
      rememberAs="activity"
      summary={() => (
        <span className="flex items-center gap-2 text-xs text-muted">
          {t('recap.events', { count: items.length })}
          {failed > 0 && <Badge tone="danger">{activityMessages.t('failed', { count: failed })}</Badge>}
        </span>
      )}
    >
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
      {items.length > shown && (
        <Button size="sm" variant="ghost" className="mt-2" onClick={() => setShown((n) => n + ACTIVITY_STEP)}>
          {activityMessages.t('more', { count: Math.min(ACTIVITY_STEP, items.length - shown) })}
        </Button>
      )}
    </HomeFold>
  );
}
