import { useState, type ReactNode } from 'react';
import { Link } from '@tanstack/react-router';
import { AlertTriangle, Bot, CheckCircle2, ChevronDown, GitPullRequest, KanbanSquare, Laptop, Signpost, Sparkles, Workflow, Zap } from 'lucide-react';
import type { DashboardData } from '@hive/contracts';
import { Badge, cn, type BadgeTone } from '@/ui';
import { countersHealth, type HealthIssue } from './logic';
import { dashboardMessages } from './messages';

/**
 * "Counters and status": one chip per problem, tiles only for metrics that have something (big, tabular
 * numerals) and a quieter strip with the rest (+ tasks per column). When no tile has anything to say
 * the section is a single calm "All good" line. What the decision hero already lists
 * (failed runs, workflow gates) is not repeated here.
 */

type Tone = 'neutral' | 'warning' | 'danger';
type Metric = { value: number; caption: string };

const openCount = (r: Record<string, number> | undefined) =>
  Object.entries(r ?? {})
    .filter(([k]) => k !== 'done')
    .reduce((s, [, n]) => s + n, 0);

/** W3: tiles stay neutral surfaces; a problem shows only as a chip with an icon (amber = waits for a human) */
const CHIP_TONE: Record<Exclude<Tone, 'neutral'>, BadgeTone> = { warning: 'waiting', danger: 'danger' };

function PrimaryTile({ icon, label, metric, tone = 'neutral', footer, to }: { icon: ReactNode; label: string; metric: Metric; tone?: Tone; footer?: ReactNode; to: string }) {
  return (
    <Link to={to as never} className="group flex min-h-[8.25rem] min-w-0 flex-col rounded-xl border border-border bg-surface p-3.5 transition-colors hover:border-subtle/60 sm:p-4">
      {tone === 'neutral' ? (
        <p className="flex items-center gap-1.5 text-xs font-medium text-muted [&>svg]:size-3.5 [&>svg]:shrink-0">
          {icon}
          <span className="truncate">{label}</span>
        </p>
      ) : (
        <Badge tone={CHIP_TONE[tone]} className="max-w-full self-start">
          {icon}
          <span className="truncate">{label}</span>
        </Badge>
      )}
      <div className="flex flex-1 flex-col justify-center py-2">
        <p className="text-3xl leading-none font-semibold tracking-tight text-fg tabular-nums sm:text-[2.5rem]">{metric.value}</p>
        <p className="mt-1.5 text-xs leading-snug text-muted">{metric.caption}</p>
      </div>
      {footer && <div className="min-w-0 text-xs text-muted">{footer}</div>}
    </Link>
  );
}

/** where "Agents decided for you" leads: the Inbox filter, else the run of the newest unreviewed decision */
export function agentDecisionsTarget(c: { latestRunId: string | null } | null, inboxOn: boolean): string | null {
  if (!c) return null;
  if (inboxOn) return '/dashboard?tab=inbox&filter=agent_decisions';
  return c.latestRunId ? `/agents/runs/${c.latestRunId}` : null;
}

/** new errors per day (7 days); hidden when there were none: an all-zero row used to render as a red dashed line */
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

/** One chip per problem (no extra "Needs attention" pill: the chips already say it). Amber only when a person is awaited. */
const WAITING_ISSUES = new Set(['agents', 'wf-blocked']);

function HealthIssues({ issues }: { issues: HealthIssue[] }) {
  return (
    <span className="flex min-w-0 flex-wrap items-center gap-1.5">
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
    <Link to={to as never} className={cn(cls, 'transition-colors hover:bg-surface-2')}>
      {body}
    </Link>
  ) : (
    <div className={cls}>{body}</div>
  );
}

export function CountersWidget({
  data,
  shownElsewhere = {},
  inboxOn = false,
}: {
  data: DashboardData;
  shownElsewhere?: { failedRuns?: boolean; workflowDecisions?: boolean };
  /** the Inbox preview feature is on: "Agents decided for you" opens its filter */
  inboxOn?: boolean;
}) {
  const { t } = dashboardMessages.useT();
  const c = data.counters;
  const [more, setMore] = useState(false);
  const health = countersHealth(c, shownElsewhere);
  // only tiles that have something to say; "nothing here" tiles collapse into one calm line
  const tiles: ReactNode[] = [];
  const calm: string[] = [];

  if (c.errors) {
    const open = c.errors.open;
    if (open)
      tiles.push(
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
    const blocked = shownElsewhere.workflowDecisions ? 0 : w.blocked;
    if (blocked || w.running)
      tiles.push(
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
    else calm.push(t('counters.nothingStuck'));
  }
  if (c.tasks) {
    const mine = openCount(c.tasks.mine);
    const team = openCount(c.tasks.team);
    if (mine)
      tiles.push(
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
      tiles.push(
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

  // PLQ-430: tool calls Hive5 allowed without asking me today (autonomy levels + "Always allow" rules)
  if (c.autoDecided?.today)
    tiles.push(
      <PrimaryTile
        key="auto-decided"
        icon={<Sparkles />}
        label={t('counters.autoDecided')}
        to="/agents/decided"
        metric={{ value: c.autoDecided.today, caption: t('counters.autoDecidedCaption', { count: c.autoDecided.today }) }}
        footer={<span>{t('counters.autoDecidedFooter')}</span>}
      />,
    );

  // PLQ-561 (D57): choices agents made on their own in "Decide and report" that nobody reviewed yet
  // (a neutral tile: nothing waits on them, they are reported)
  const agentDecisionsLink = agentDecisionsTarget(c.agentDecisions ?? null, inboxOn);
  if (c.agentDecisions?.unreviewed && agentDecisionsLink)
    tiles.push(
      <PrimaryTile
        key="agent-decisions"
        icon={<Signpost />}
        label={t('counters.agentDecisions')}
        to={agentDecisionsLink}
        metric={{ value: c.agentDecisions.unreviewed, caption: t('counters.agentDecisionsCaption', { count: c.agentDecisions.unreviewed }) }}
        footer={<span>{t('counters.agentDecisionsFooter')}</span>}
      />,
    );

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

  const tasks = c.tasks;
  const allCalm = tiles.length === 0 && health.issues.length === 0;
  return (
    <section aria-labelledby="dash-counters" className="min-w-0">
      <div className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-2">
        <h2 id="dash-counters" className="text-sm font-semibold">
          {t('counters.title')}
        </h2>
        {health.issues.length > 0 && <HealthIssues issues={health.issues} />}
      </div>
      {allCalm && (
        <p className="mb-1 flex items-start gap-2 text-sm">
          {/* failed runs are listed in the decision hero above: never call the whole page fine under them */}
          <CheckCircle2 className={cn('mt-0.5 size-4 shrink-0', shownElsewhere.failedRuns ? 'text-muted' : 'text-success')} />
          <span>
            <span className="font-medium">{shownElsewhere.failedRuns ? t('counters.allGoodExceptFailed') : t('counters.allGood')}</span>
            {calm.length > 0 && <span className="text-muted">: {calm.join(', ')}.</span>}
          </span>
        </p>
      )}
      {tiles.length > 0 && <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">{tiles}</div>}
      {(secondary.length > 0 || tasks) && (
        <div className={cn('border-t border-border pt-1.5', tiles.length > 0 || allCalm ? 'mt-3' : '')}>
          <div className="-mx-2 flex flex-col gap-x-4 sm:flex-row sm:flex-wrap sm:items-center">
            {secondary}
            {tasks && (
              <button
                type="button"
                aria-expanded={more}
                onClick={() => setMore((v) => !v)}
                className="flex items-center gap-1 self-start rounded-lg px-2 py-1.5 text-sm text-muted transition-colors hover:bg-surface-2 hover:text-fg sm:ml-auto sm:self-auto"
              >
                {t('counters.tasksByColumn')}
                <ChevronDown className={cn('size-4 transition-transform', more && 'rotate-180')} />
              </button>
            )}
          </div>
          {more && tasks && (
            <div className="mt-1.5 border-t border-border pt-2.5 pb-1">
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
          )}
        </div>
      )}
    </section>
  );
}
