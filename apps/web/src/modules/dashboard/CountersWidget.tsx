import { useState, type ReactNode } from 'react';
import { Link } from '@tanstack/react-router';
import { AlertTriangle, Bot, CheckCircle2, ChevronDown, GitPullRequest, KanbanSquare, Laptop, Workflow, Zap } from 'lucide-react';
import type { DashboardCounters, DashboardData } from '@hive/contracts';
import { cn } from '@/ui';
import { countersHealth, plural, type HealthTone } from './logic';

/**
 * „Liczniki i stan”: one health line, up to four primary metrics (big, tabular numerals) and a
 * quieter secondary strip with the rest (+ „Więcej” with tasks per column). Zero / healthy values
 * render as a calm status, attention values (errors, blocked workflows …) are tinted.
 */

type Tone = 'neutral' | 'warning' | 'danger';
type Metric = { kind: 'value'; value: number; suffix?: ReactNode; caption: string } | { kind: 'calm'; text: string };

const openCount = (r: Record<string, number> | undefined) =>
  Object.entries(r ?? {})
    .filter(([k]) => k !== 'done')
    .reduce((s, [, n]) => s + n, 0);

const TILE_TONE: Record<Tone, string> = {
  neutral: 'border-border bg-surface hover:border-subtle/60',
  warning: 'border-warning/35 bg-accent-soft/60 hover:border-warning/60 dark:bg-accent-soft/40',
  danger: 'border-danger/35 bg-danger-soft/60 hover:border-danger/60 dark:bg-danger-soft/50',
};
const VALUE_TONE: Record<Tone, string> = { neutral: 'text-fg', warning: 'text-warning', danger: 'text-danger' };

function PrimaryTile({ icon, label, metric, tone = 'neutral', footer, to }: { icon: ReactNode; label: string; metric: Metric; tone?: Tone; footer?: ReactNode; to: string }) {
  return (
    <Link
      to={to as never}
      className={cn('group flex min-h-[8.25rem] min-w-0 flex-col rounded-xl border p-3.5 transition-colors sm:p-4', TILE_TONE[tone])}
    >
      <p className={cn('flex items-center gap-1.5 text-xs font-medium [&>svg]:size-3.5 [&>svg]:shrink-0', tone === 'neutral' ? 'text-muted' : VALUE_TONE[tone])}>
        {icon}
        <span className="truncate">{label}</span>
      </p>
      <div className="flex flex-1 flex-col justify-center py-2">
        {metric.kind === 'value' ? (
          <>
            <p className={cn('text-3xl font-semibold leading-none tracking-tight tabular-nums sm:text-[2.5rem]', VALUE_TONE[tone])}>
              {metric.value}
              {metric.suffix && <span className="ml-1 text-base font-medium tracking-normal text-muted sm:text-lg">{metric.suffix}</span>}
            </p>
            <p className="mt-1.5 text-xs leading-snug text-muted">{metric.caption}</p>
          </>
        ) : (
          <p className="flex items-center gap-1.5 text-sm font-medium text-fg">
            <CheckCircle2 className="size-4 shrink-0 text-success" />
            <span className="min-w-0">{metric.text}</span>
          </p>
        )}
      </div>
      {footer && <div className="min-w-0 text-xs text-muted">{footer}</div>}
    </Link>
  );
}

/** new errors per day (7 days); hidden when there were none — an all-zero row used to render as a red dashed line */
function ErrorTrend({ values }: { values: number[] }) {
  const total = values.reduce((s, v) => s + v, 0);
  if (total === 0) return <span>7 dni bez nowych</span>;
  const max = Math.max(1, ...values);
  return (
    <span className="flex items-end gap-2">
      <span className="flex h-5 items-end gap-0.5" role="img" aria-label={`Nowe błędy w ostatnich dniach: ${values.join(', ')}`}>
        {values.map((v, i) => (
          <span key={i} className={cn('w-1.5 rounded-[2px]', v ? 'bg-danger/75' : 'bg-border')} style={{ height: v ? `${Math.max(25, (v / max) * 100)}%` : '2px' }} />
        ))}
      </span>
      <span className="tabular-nums">
        +{total} w 7 dni
      </span>
    </span>
  );
}

const HEALTH_PILL: Record<HealthTone, string> = {
  ok: 'bg-success-soft text-success',
  warning: 'bg-accent-soft text-warning',
  danger: 'bg-danger-soft text-danger',
};

function HealthLine({ counters }: { counters: Partial<DashboardCounters> }) {
  const h = countersHealth(counters);
  if (h.tone === 'ok') {
    return (
      <span className={cn('inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium', HEALTH_PILL.ok)}>
        <CheckCircle2 className="size-3.5" /> Wszystko działa
      </span>
    );
  }
  return (
    <span className="flex min-w-0 flex-wrap items-center gap-1.5">
      <span className={cn('inline-flex items-center gap-1.5 rounded-full px-2.5 py-1 text-xs font-medium', HEALTH_PILL[h.tone])}>
        <AlertTriangle className="size-3.5" /> Wymaga uwagi
      </span>
      {h.issues.map((i) => (
        <Link key={i.key} to={i.to as never} className={cn('rounded-full border px-2.5 py-0.5 text-xs font-medium tabular-nums transition-colors', i.tone === 'danger' ? 'border-danger/30 text-danger hover:bg-danger-soft' : 'border-warning/30 text-warning hover:bg-accent-soft')}>
          {i.label}
        </Link>
      ))}
    </span>
  );
}

function SecondaryItem({ icon, label, children, to, tone }: { icon: ReactNode; label: string; children: ReactNode; to?: string; tone?: 'ok' | 'warning' | 'danger' }) {
  const body = (
    <>
      <span className="text-subtle [&>svg]:size-4">{icon}</span>
      <span className="text-muted">{label}</span>
      <span className={cn('ml-auto truncate pl-2 font-medium tabular-nums sm:ml-0', tone === 'danger' ? 'text-danger' : tone === 'warning' ? 'text-warning' : tone === 'ok' ? 'text-success' : 'text-fg')}>{children}</span>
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

export function CountersWidget({ data }: { data: DashboardData }) {
  const c = data.counters;
  const [more, setMore] = useState(false);
  const tiles: ReactNode[] = [];

  if (c.errors) {
    const open = c.errors.open;
    tiles.push(
      <PrimaryTile
        key="errors"
        icon={<AlertTriangle />}
        label="Błędy do naprawy"
        to="/tasks"
        tone={open ? 'danger' : 'neutral'}
        metric={open ? { kind: 'value', value: open, caption: `${plural(open, 'otwarty błąd', 'otwarte błędy', 'otwartych błędów')}` } : { kind: 'calm', text: 'Brak błędów' }}
        footer={<ErrorTrend values={c.errors.perDay} />}
      />,
    );
  }
  if (c.workflows) {
    const w = c.workflows;
    const metric: Metric = w.blocked
      ? { kind: 'value', value: w.blocked, caption: plural(w.blocked, 'zablokowany przebieg', 'zablokowane przebiegi', 'zablokowanych przebiegów') }
      : w.failed
        ? { kind: 'value', value: w.failed, caption: `${plural(w.failed, 'nieudany przebieg', 'nieudane przebiegi', 'nieudanych przebiegów')} (7 dni)` }
        : w.running
          ? { kind: 'value', value: w.running, caption: 'w toku' }
          : { kind: 'calm', text: 'Nic nie utknęło' };
    tiles.push(
      <PrimaryTile
        key="workflows"
        icon={<Workflow />}
        label="Workflow"
        to="/workflows"
        tone={w.blocked ? 'danger' : w.failed ? 'warning' : 'neutral'}
        metric={metric}
        footer={<span className="tabular-nums">w toku {w.running} · zablokowane {w.blocked} · nieudane {w.failed}</span>}
      />,
    );
  }
  if (c.tasks) {
    const mine = openCount(c.tasks.mine);
    const team = openCount(c.tasks.team);
    tiles.push(
      <PrimaryTile
        key="tasks"
        icon={<KanbanSquare />}
        label="Moje zadania"
        to="/tasks"
        metric={mine ? { kind: 'value', value: mine, caption: plural(mine, 'otwarte zadanie', 'otwarte zadania', 'otwartych zadań') } : { kind: 'calm', text: 'Nic na Tobie' }}
        footer={<span className="tabular-nums">Zespół: {team} {plural(team, 'otwarte', 'otwarte', 'otwartych')}</span>}
      />,
    );
  }
  if (c.reviews) {
    const total = c.reviews.pullRequests + c.reviews.tasksInReview;
    tiles.push(
      <PrimaryTile
        key="reviews"
        icon={<GitPullRequest />}
        label="Czeka na review"
        to="/tasks"
        metric={total ? { kind: 'value', value: total, caption: 'do przejrzenia' } : { kind: 'calm', text: 'Nic do przejrzenia' }}
        footer={<span className="tabular-nums">PR: {c.reviews.pullRequests} · zadania: {c.reviews.tasksInReview}</span>}
      />,
    );
  }

  const secondary: ReactNode[] = [];
  if (c.agents)
    secondary.push(
      <SecondaryItem key="agents" icon={<Bot />} label="Agenci teraz" to="/agents" tone={c.agents.blocked ? 'warning' : undefined}>
        {c.agents.blocked ? `${c.agents.working} pracuje · ${c.agents.blocked} czeka` : c.agents.working ? `${c.agents.working} pracuje` : <span className="font-normal text-muted">nikt nie pracuje</span>}
      </SecondaryItem>,
    );
  if (c.automations)
    secondary.push(
      <SecondaryItem key="automations" icon={<Zap />} label="Automatyzacje" to="/automations" tone={c.automations.failing ? 'danger' : 'ok'}>
        {c.automations.failing ? `${c.automations.failing} z błędami${c.automations.items[0] ? ` · ${c.automations.items[0].name}` : ''}` : 'wszystkie działają'}
      </SecondaryItem>,
    );
  if (c.devices)
    secondary.push(
      <SecondaryItem key="devices" icon={<Laptop />} label="Urządzenia online">
        {c.devices.total ? `${c.devices.online} / ${c.devices.total}` : <span className="font-normal text-muted">brak podłączonych</span>}
      </SecondaryItem>,
    );

  const tasks = c.tasks;
  return (
    <section aria-labelledby="dash-counters" className="min-w-0">
      <div className="mb-3 flex flex-wrap items-center gap-x-3 gap-y-2">
        <h2 id="dash-counters" className="text-sm font-semibold">
          Liczniki i stan
        </h2>
        <HealthLine counters={c} />
      </div>
      {tiles.length > 0 && <div className={cn('grid grid-cols-2 gap-3', tiles.length >= 4 ? 'lg:grid-cols-4' : tiles.length === 3 ? 'lg:grid-cols-3' : '')}>{tiles}</div>}
      {(secondary.length > 0 || tasks) && (
        <div className="mt-3 rounded-xl border border-border bg-surface/60 px-2 py-1.5">
          <div className="flex flex-col gap-x-4 sm:flex-row sm:flex-wrap sm:items-center">
            {secondary}
            {tasks && (
              <button
                type="button"
                aria-expanded={more}
                onClick={() => setMore((v) => !v)}
                className="flex items-center gap-1 self-start rounded-lg px-2 py-1.5 text-sm text-muted transition-colors hover:bg-surface-2 hover:text-fg sm:ml-auto sm:self-auto"
              >
                Więcej
                <ChevronDown className={cn('size-4 transition-transform', more && 'rotate-180')} />
              </button>
            )}
          </div>
          {more && tasks && (
            <div className="border-t border-border px-2 pb-1 pt-2.5">
              <p className="mb-1.5 text-xs font-medium text-muted">Zadania wg kolumn (moje / zespołu)</p>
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
