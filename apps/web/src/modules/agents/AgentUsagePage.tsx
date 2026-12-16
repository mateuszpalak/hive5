import { useState } from 'react';
import { Link, useParams } from '@tanstack/react-router';
import { ArrowLeft, Bot, ShieldCheck } from 'lucide-react';
import { formatNumber, useBreadcrumbTail } from '@/shell';
import { Badge, cn, EmptyState, ListEmpty, PageHeader, Select, Spinner } from '@/ui';
import { useAgent, useAgentUsage } from './api';
import { DailyBars } from './UsagePanel';
import { formatCost, formatTokens, formatTotals, preview, relativeTime, RUN_TRIGGER_LABEL, totalTokens } from './format';
import type { AgentUsageResponse, UsageTotals } from './types';
import { profileMessages } from './profile.messages';
import { usageMessages } from './usage.messages';
import { optionalErrorMessage } from '@hive/contracts';

const { t: tr } = profileMessages;
const { t: tu } = usageMessages;

const PERIODS = [7, 30, 90] as const;

const triggerLabel = (k: string | null | undefined): string | null => (k && k in RUN_TRIGGER_LABEL ? RUN_TRIGGER_LABEL[k as keyof typeof RUN_TRIGGER_LABEL] : null);

function StatTile({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0 rounded-lg border border-line px-3.5 py-3">
      <dt className="truncate text-small text-muted">{label}</dt>
      <dd className="mt-0.5 truncate font-mono text-lg leading-[26px] text-ink tabular-nums">{value}</dd>
    </div>
  );
}

function Heading({ children }: { children: string }) {
  return <h2 className="border-b border-line pb-2 font-semibold">{children}</h2>;
}

function PayerMeters({ people }: { people: AgentUsageResponse['perUser'] }) {
  const byCost = people.some((p) => p.totals.costUsd > 0);
  const value = (t: UsageTotals) => (byCost ? t.costUsd : totalTokens(t));
  const total = people.reduce((sum, p) => sum + value(p.totals), 0);
  return (
    <section aria-label={tr('usage.byPayer')}>
      <Heading>{tr('usage.byPayer')}</Heading>
      {people.length === 0 ? (
        <p className="py-3 text-small text-muted">{tu('noPayers')}</p>
      ) : (
        <ul>
          {people.map((p, i) => {
            const pct = total > 0 ? Math.round((value(p.totals) / total) * 100) : 0;
            return (
              <li key={p.userId} className="py-2.5">
                <div className="flex justify-between gap-3 text-small">
                  <span className="min-w-0 truncate">{p.name || tr('usage.unknownPerson')}</span>
                  <span className="shrink-0 font-mono text-xs text-muted tabular-nums">{byCost ? formatCost(p.totals.costUsd, p.totals.costPartial) : formatTokens(totalTokens(p.totals))}</span>
                </div>
                <div
                  className="mt-1.5 h-[3px] overflow-hidden rounded-full bg-raised"
                  role="meter"
                  aria-valuemin={0}
                  aria-valuemax={100}
                  aria-valuenow={pct}
                  aria-label={p.name || tr('usage.unknownPerson')}
                >
                  <span className={cn('block h-full rounded-full', i === 0 ? 'bg-honey' : 'bg-subtle')} style={{ width: `${pct}%` }} />
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}

function RunRow({ run }: { run: AgentUsageResponse['perRun'][number] }) {
  const meta = [relativeTime(run.startedAt), triggerLabel(run.trigger), run.payer?.name ? tu('onLimit', { name: run.payer.name }) : null].filter(Boolean).join(' · ');
  const body = (
    <>
      <span className={cn('block truncate', run.private ? 'text-muted italic' : 'text-ink')}>{run.private ? tr('usage.privateRun') : preview(run.prompt, 160)}</span>
      <span className="block truncate text-small text-subtle">{meta}</span>
      <span className="block truncate font-mono text-xs text-subtle tabular-nums">{formatTotals(run.totals)}</span>
    </>
  );
  return (
    <li className="border-b border-line last:border-b-0">
      {run.private ? (
        <div className="py-2.5 leading-snug">{body}</div>
      ) : (
        <Link
          to="/agents/runs/$runId"
          params={{ runId: run.runId }}
          className="-mx-2 block rounded-sm px-2 py-2.5 leading-snug transition-colors hover:bg-selected focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none"
        >
          {body}
        </Link>
      )}
    </li>
  );
}

function UsageReportView({ report }: { report: AgentUsageResponse }) {
  const totals = report.totals;
  return (
    <div className="space-y-5">
      <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
        <StatTile label={tr('usage.costLabel')} value={formatCost(totals.costUsd, totals.costPartial)} />
        <StatTile label={tr('usage.turns')} value={formatNumber(totals.turns)} />
        <StatTile label={tr('usage.io')} value={`${formatTokens(totals.inputTokens)} / ${formatTokens(totals.outputTokens)}`} />
        <StatTile label={tr('usage.cache')} value={formatTokens(totals.cacheReadTokens + totals.cacheWriteTokens)} />
      </dl>
      <div className="border-b border-line pb-1.5">
        <DailyBars days={report.perDay} />
      </div>
      <div className="grid items-start gap-6 md:grid-cols-[minmax(0,1fr)_minmax(0,1.4fr)]">
        <PayerMeters people={report.perUser} />
        <section aria-label={tr('usage.runs')}>
          <Heading>{tr('usage.runs')}</Heading>
          {report.perRun.length === 0 ? (
            <p className="py-3 text-small text-muted">{tu('noRuns')}</p>
          ) : (
            <ul>
              {report.perRun.map((r) => (
                <RunRow key={r.runId} run={r} />
              ))}
            </ul>
          )}
        </section>
      </div>
      {totals.costPartial && <p className="text-small text-muted">{tu('partial')}</p>}
    </div>
  );
}

export function AgentUsagePage() {
  const { agentId } = useParams({ strict: false }) as { agentId: string };
  const [days, setDays] = useState<number>(7);
  const { data, isLoading, error } = useAgent(agentId);
  const agent = data?.agent;
  const visible = agent?.usage30d !== null && agent?.usage30d !== undefined;
  const usage = useAgentUsage(agentId, days, visible);
  useBreadcrumbTail(agent && { label: agent.name, to: '/agents/$agentId', params: { agentId } }, tr('usage.title'));

  if (isLoading)
    return (
      <div className="grid h-full place-items-center">
        <Spinner className="size-6" />
      </div>
    );
  if (error || !agent) return <EmptyState className="h-full" icon={<Bot />} title={tu('notFound')} description={optionalErrorMessage(error)} />;

  return (
    <div className="flex h-full flex-col">
      <PageHeader
        width="medium"
        back={
          <Link to="/agents/$agentId" params={{ agentId }} aria-label={tu('back', { name: agent.name })} title={tu('back', { name: agent.name })}>
            <ArrowLeft />
          </Link>
        }
        title={tr('usage.title')}
        description={tu('description', { name: agent.name })}
        actions={
          visible && (
            <>
              <Badge tone="tag">
                <ShieldCheck className="size-3" aria-hidden />
                {tu('audience')}
              </Badge>
              <Select value={String(days)} onChange={(e) => setDays(Number(e.target.value))} className="w-auto" aria-label={tr('usage.period')}>
                {PERIODS.map((n) => (
                  <option key={n} value={n}>
                    {tr('usage.days', { n })}
                  </option>
                ))}
              </Select>
            </>
          )
        }
      />
      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto w-full max-w-5xl px-4 pb-8 sm:px-6">
          {!visible ? (
            <ListEmpty icon={<ShieldCheck />}>{tu('ownerOnly')}</ListEmpty>
          ) : usage.isLoading ? (
            <div className="grid place-items-center py-16">
              <Spinner />
            </div>
          ) : usage.error || !usage.data ? (
            <ListEmpty>{tu('loadFailed')}</ListEmpty>
          ) : (
            <UsageReportView report={usage.data} />
          )}
        </div>
      </div>
    </div>
  );
}
