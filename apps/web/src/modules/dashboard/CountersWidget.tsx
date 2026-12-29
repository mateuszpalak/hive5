import { Fragment, useState, type ReactNode } from 'react';
import { Link } from '@tanstack/react-router';
import { AlertTriangle, Bot, CheckCircle2, ChevronDown, GitPullRequest, KanbanSquare, Laptop, Signpost, Sparkles, Workflow, Zap } from 'lucide-react';
import type { DashboardData } from '@hive/contracts';
import { Badge, cn, ListGroup, ListRow, type BadgeTone } from '@/ui';
import { HomeFold } from './HomeFold';
import { homeMessages } from './home.messages';
import { blockedElsewhere, countersHealth, type HealthIssue, type ShownElsewhere } from './logic';
import { dashboardMessages } from './messages';

type Tone = 'neutral' | 'warning' | 'danger';
type Metric = { value: number; caption: string };

const openCount = (r: Record<string, number> | undefined) =>
  Object.entries(r ?? {})
    .filter(([k]) => k !== 'done')
    .reduce((s, [, n]) => s + n, 0);

const CHIP_TONE: Record<Exclude<Tone, 'neutral'>, BadgeTone> = { warning: 'waiting', danger: 'danger' };

function PrimaryTile({ icon, label, metric, tone = 'neutral', footer, to }: { icon: ReactNode; label: string; metric: Metric; tone?: Tone; footer?: ReactNode; to: string }) {
  return (
    <ListRow
      to={to}
      leading={<span className="text-muted [&>svg]:size-4">{icon}</span>}
      title={label}
      titleExtra={tone === 'neutral' ? undefined : <Badge tone={CHIP_TONE[tone]}>{metric.caption}</Badge>}
      description={footer ?? (tone === 'neutral' ? metric.caption : undefined)}
      meta={
        <span className="flex items-baseline gap-1.5">
          <span className="text-lg font-semibold text-fg tabular-nums">{metric.value}</span>
          {tone === 'neutral' && footer && <span className="max-sm:hidden">{metric.caption}</span>}
        </span>
      }
    />
  );
}

export function agentDecisionsTarget(c: { latestRunId: string | null } | null, inboxOn: boolean): string | null {
  if (!c) return null;
  if (inboxOn) return '/dashboard?tab=inbox&filter=agent_decisions';
  return c.latestRunId ? `/agents/runs/${c.latestRunId}` : null;
}

function ErrorTrend({ values }: { values: number[] }) {
  const { t } = dashboardMessages.useT();
  const total = values.reduce((s, v) => s + v, 0);
  if (total === 0) return <span>{t('counters.noNewErrors')}</span>;
  const max = Math.max(1, ...values);
  return (
    <span className="flex items-end gap-2">
      <span className="flex h-5 items-end gap-0.5" role="img" aria-label={t('counters.errorTrend', { values: values.join(', ') })}>
        {values.map((v, i) => (
          <span key={i} className={cn('w-1.5 rounded-[2px]', v ? 'bg-danger/75' : 'bg-border')} style={{ height: v ? `${Math.max(25, (v / max) * 100)}%` : '2px' }} />
        ))}
      </span>
      <span className="tabular-nums">{t('counters.errorTotal', { count: total })}</span>
    </span>
  );
}

const WAITING_ISSUES = new Set(['agents', 'wf-blocked', 'waiting']);

function HealthIssues({ issues }: { issues: HealthIssue[] }) {
  return (
    <span className="relative flex min-w-0 flex-wrap items-center gap-1.5">
      {issues.map((i) => {
        const tone: BadgeTone = i.tone === 'danger' ? 'danger' : WAITING_ISSUES.has(i.key) ? 'waiting' : 'warning';
        return (
          <Link key={i.key} to={i.to as never} className="rounded-md transition-opacity hover:opacity-80">
            <Badge tone={tone} className="h-control-sm px-2.5 pointer-coarse:h-control-md">
              {i.label}
            </Badge>
          </Link>
        );
      })}
    </span>
  );
}

function SecondaryItem({ icon, label, children, to, tone }: { icon: ReactNode; label: string; children: ReactNode; to?: string; tone?: 'ok' | 'warning' | 'danger' }) {
  const body = (
    <>
      <span className="text-subtle [&>svg]:size-4">{icon}</span>
      <span className="text-muted">{label}</span>
      <span className={cn('ml-auto truncate pl-2 font-medium tabular-nums sm:ml-0', tone === 'danger' ? 'text-danger' : tone === 'warning' ? 'text-waiting-ink' : 'text-fg')}>{children}</span>
    </>
  );
  const cls = 'flex min-w-0 items-center gap-2 rounded-lg px-2 py-1.5 text-sm';
  return to ? (
    <Link to={to as never} className={cn(cls, 'transition-colors hover:bg-hover')}>
      {body}
    </Link>
  ) : (
    <div className={cls}>{body}</div>
  );
}

interface CounterTiles {
  tiles: ReactNode[];
  facts: string[];
  calm: string[];
}

function counterTiles(c: DashboardData['counters'], shownElsewhere: ShownElsewhere, inboxOn: boolean): CounterTiles {
  const { t } = dashboardMessages;
  const tiles: ReactNode[] = [];
  const facts: string[] = [];
  const calm: string[] = [];
  const add = (fact: string | null, tile: ReactNode) => {
    if (fact) facts.push(fact);
    tiles.push(tile);
  };

  if (c.errors) {
    const open = c.errors.open;
    if (open)
      add(
        null,
        <PrimaryTile
          key="errors"
          icon={<AlertTriangle />}
          label={t('counters.errors')}
          to="/tasks"
          tone="danger"
          metric={{ value: open, caption: t('counters.openErrors', { count: open }) }}
          footer={<ErrorTrend values={c.errors.perDay} />}
        />,
      );
    else calm.push(t('counters.noErrors'));
  }
  if (c.workflows) {
    const w = c.workflows;
    const blocked = blockedElsewhere(c, shownElsewhere);
    if (blocked || w.running)
      add(
        blocked ? null : `${w.running} ${t('counters.runningRuns', { count: w.running })}`,
        <PrimaryTile
          key="workflows"
          icon={<Workflow />}
          label={t('counters.workflows')}
          to="/workflows"
          tone={blocked ? 'warning' : 'neutral'}
          metric={blocked ? { value: blocked, caption: t('counters.blockedRuns', { count: blocked }) } : { value: w.running, caption: t('counters.runningRuns', { count: w.running }) }}
          footer={<span className="tabular-nums">{t('counters.workflowFooter', { running: w.running, blocked: w.blocked })}</span>}
        />,
      );
    else if (!w.blocked) calm.push(t('counters.nothingStuck'));
  }
  if (c.tasks) {
    const mine = openCount(c.tasks.mine);
    const team = openCount(c.tasks.team);
    if (mine)
      add(
        `${mine} ${t('counters.openTasks', { count: mine })}`,
        <PrimaryTile
          key="tasks"
          icon={<KanbanSquare />}
          label={t('counters.myTasks')}
          to="/tasks"
          metric={{ value: mine, caption: t('counters.openTasks', { count: mine }) }}
          footer={<span className="tabular-nums">{t('counters.teamTasks', { count: team })}</span>}
        />,
      );
    else calm.push(t('counters.nothingOnYou'));
  }
  if (c.reviews) {
    const total = c.reviews.pullRequests + c.reviews.tasksInReview;
    if (total)
      add(
        `${total} ${t('counters.toReview')}`,
        <PrimaryTile
          key="reviews"
          icon={<GitPullRequest />}
          label={t('counters.review')}
          to="/tasks"
          metric={{ value: total, caption: t('counters.toReview') }}
          footer={<span className="tabular-nums">{t('counters.reviewFooter', { prs: c.reviews.pullRequests, tasks: c.reviews.tasksInReview })}</span>}
        />,
      );
    else calm.push(t('counters.nothingToReview'));
  }

  if (c.autoDecided?.today)
    add(
      `${t('counters.autoDecided')}: ${c.autoDecided.today}`,
      <PrimaryTile
        key="auto-decided"
        icon={<Sparkles />}
        label={t('counters.autoDecided')}
        to="/agents/decided"
        metric={{ value: c.autoDecided.today, caption: t('counters.autoDecidedCaption', { count: c.autoDecided.today }) }}
        footer={<span>{t('counters.autoDecidedFooter')}</span>}
      />,
    );

  const agentDecisionsLink = agentDecisionsTarget(c.agentDecisions ?? null, inboxOn);
  if (c.agentDecisions?.unreviewed && agentDecisionsLink)
    add(
      `${t('counters.agentDecisions')}: ${c.agentDecisions.unreviewed}`,
      <PrimaryTile
        key="agent-decisions"
        icon={<Signpost />}
        label={t('counters.agentDecisions')}
        to={agentDecisionsLink}
        metric={{ value: c.agentDecisions.unreviewed, caption: t('counters.agentDecisionsCaption', { count: c.agentDecisions.unreviewed }) }}
        footer={<span>{t('counters.agentDecisionsFooter')}</span>}
      />,
    );
  return { tiles, facts, calm };
}

function secondaryCounters(c: DashboardData['counters']): { secondary: ReactNode[]; facts: string[] } {
  const { t } = dashboardMessages;
  const facts: string[] = [];
  if (c.agents?.working) facts.push(`${t('counters.agentsNow')}: ${t('counters.agentsWorking', { working: c.agents.working })}`);
  if (c.devices?.total && !c.devices.online) facts.push(`${t('counters.devices')}: 0 / ${c.devices.total}`);
  const secondary: ReactNode[] = [];
  if (c.autoDecided && !c.autoDecided.today)
    secondary.push(
      <SecondaryItem key="auto-decided" icon={<Sparkles />} label={t('counters.decidedForYou')} to="/agents/decided">
        <span className="font-normal text-muted">{t('counters.noneToday')}</span>
      </SecondaryItem>,
    );
  if (c.agents)
    secondary.push(
      <SecondaryItem key="agents" icon={<Bot />} label={t('counters.agentsNow')} to="/agents" tone={c.agents.blocked ? 'warning' : undefined}>
        {c.agents.blocked ? (
          t('counters.agentsBlocked', { working: c.agents.working, blocked: c.agents.blocked })
        ) : c.agents.working ? (
          t('counters.agentsWorking', { working: c.agents.working })
        ) : (
          <span className="font-normal text-muted">{t('counters.nobodyWorking')}</span>
        )}
      </SecondaryItem>,
    );
  if (c.automations)
    secondary.push(
      <SecondaryItem key="automations" icon={<Zap />} label={t('counters.automations')} to="/automations" tone={c.automations.failing ? 'danger' : 'ok'}>
        {c.automations.failing ? `${t('counters.automationsFailing', { count: c.automations.failing })}${c.automations.items[0] ? ` · ${c.automations.items[0].name}` : ''}` : t('counters.allRunning')}
      </SecondaryItem>,
    );
  if (c.devices)
    secondary.push(
      <SecondaryItem key="devices" icon={<Laptop />} label={t('counters.devices')}>
        {c.devices.total ? `${c.devices.online} / ${c.devices.total}` : <span className="font-normal text-muted">{t('counters.noDevices')}</span>}
      </SecondaryItem>,
    );
  return { secondary, facts };
}

function CountersSummary({ issues, facts, status, calm }: { issues: HealthIssue[]; facts: string[]; status: string; calm: boolean }) {
  if (issues.length > 0)
    return (
      <>
        <HealthIssues issues={issues} />
        {facts.length > 0 && <span className="text-small text-muted">{facts.join(' · ')}</span>}
      </>
    );
  return (
    <span className="flex min-w-0 items-start gap-1.5 text-small text-muted">
      <CheckCircle2 aria-hidden className={cn('mt-0.5 size-4 shrink-0', calm && 'text-success')} />
      <span>
        <span className="text-ink">{status}</span>
        {facts.map((fact) => (
          <Fragment key={fact}> · {fact}</Fragment>
        ))}
      </span>
    </span>
  );
}

function TasksByColumn({ tasks }: { tasks: NonNullable<DashboardData['counters']['tasks']> }) {
  const { t } = dashboardMessages.useT();
  return (
    <div className="mt-1.5 rounded-xl bg-fill px-4 pt-2.5 pb-2">
      <p className="mb-1.5 text-xs font-medium text-muted">{t('counters.mineTeam')}</p>
      <dl className="grid grid-cols-2 gap-x-6 gap-y-1 text-sm sm:grid-cols-3 lg:grid-cols-6">
        {tasks.columns.map((col) => (
          <div key={col.key} className="flex min-w-0 items-baseline justify-between gap-2">
            <dt className="truncate text-muted">{col.label}</dt>
            <dd className="font-medium tabular-nums">
              {tasks.mine[col.key] ?? 0}
              <span className="text-subtle"> / {tasks.team[col.key] ?? 0}</span>
            </dd>
          </div>
        ))}
      </dl>
    </div>
  );
}

export interface CountersWidgetProps {
  data: DashboardData;
  shownElsewhere?: ShownElsewhere;
  waitingUnlisted?: number;
  inboxOn?: boolean;
}

export function CountersWidget({ data, shownElsewhere = {}, waitingUnlisted = 0, inboxOn = false }: CountersWidgetProps) {
  const { t } = dashboardMessages.useT();
  const home = homeMessages.useT();
  const [more, setMore] = useState(false);
  const c = data.counters;
  const { issues } = countersHealth(c, shownElsewhere, waitingUnlisted);
  const allFine = !shownElsewhere.waiting && !shownElsewhere.failedRuns;
  const { tiles, facts, calm } = counterTiles(c, shownElsewhere, inboxOn);
  const { secondary, facts: secondaryFacts } = secondaryCounters(c);
  const tasks = c.tasks;
  const status = allFine ? t('counters.allGood') : shownElsewhere.waiting ? home.t('counters.restIsFine') : t('counters.allGoodExceptFailed');
  return (
    <HomeFold
      title={t('counters.title')}
      openByDefault={issues.length > 0}
      summary={(open) => <CountersSummary issues={issues} facts={open ? [] : [...facts, ...secondaryFacts]} status={status} calm={allFine} />}
    >
      {tiles.length > 0 && <ListGroup className="mt-3">{tiles}</ListGroup>}
      {tiles.length === 0 && issues.length === 0 && calm.length > 0 && <p className="pt-2.5 text-small text-muted first-letter:uppercase">{calm.join(', ')}.</p>}
      {(secondary.length > 0 || tasks) && (
        <div className="-mx-2 mt-1.5 flex flex-col gap-x-4 sm:flex-row sm:flex-wrap sm:items-center">
          {secondary}
          {tasks && (
            <button
              type="button"
              aria-expanded={more}
              onClick={() => setMore((v) => !v)}
              className="flex items-center gap-1 self-start rounded-lg px-2 py-1.5 text-sm text-muted transition-colors hover:bg-hover hover:text-fg sm:ml-auto sm:self-auto"
            >
              {t('counters.tasksByColumn')}
              <ChevronDown className={cn('size-4 transition-transform motion-reduce:transition-none', more && 'rotate-180')} />
            </button>
          )}
        </div>
      )}
      {more && tasks && <TasksByColumn tasks={tasks} />}
    </HomeFold>
  );
}
