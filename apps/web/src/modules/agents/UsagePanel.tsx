import { useState } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { ChevronDown, Coins } from 'lucide-react';
import type { RunTriggerKind } from '@hive/contracts';
import { formatDate, formatNumber } from '@/shell';
import { Card, CardHeader, cn, Collapse, Select, Spinner } from '@/ui';
import { useAgentUsage, useRunUsage } from './api';
import { formatCost, formatTokens, formatTotals, preview, relativeTime, RUN_TRIGGER_LABEL, totalTokens } from './format';
import type { AgentDetails, UsageTotals } from './types';
import { profileMessages } from './profile.messages';

const { t: tr } = profileMessages;

/** PLAN §15.1 p.8. Token use and cost: per agent (per day, per run) and per run (per turn). */

const triggerLabel = (k: string | null | undefined): string | null => (k && k in RUN_TRIGGER_LABEL ? RUN_TRIGGER_LABEL[k as RunTriggerKind] : null);

/** One bar per UTC day; height by cost (tokens when there is no cost data). */
export function DailyBars({ days }: { days: { day: string; totals: UsageTotals }[] }) {
  const byCost = days.some((d) => d.totals.costUsd > 0);
  const value = (t: UsageTotals) => (byCost ? t.costUsd : totalTokens(t));
  const max = Math.max(...days.map((d) => value(d.totals)), 0);
  return (
    <div className="flex h-20 items-end gap-0.5" role="img" aria-label={tr('usage.daily', { kind: byCost ? tr('usage.cost') : tr('usage.tokens') })}>
      {days.map((d) => {
        const v = value(d.totals);
        const pct = max > 0 ? Math.max(v > 0 ? 4 : 0, Math.round((v / max) * 100)) : 0;
        const date = formatDate(`${d.day}T12:00:00Z`, { day: 'numeric', month: 'short' });
        return (
          <div key={d.day} className="flex h-full min-w-0 flex-1 items-end" title={`${date}: ${formatTotals(d.totals)}`}>
            <div className={cn('w-full rounded-t-sm', v > 0 ? 'bg-accent' : 'bg-surface-3')} style={{ height: `${v > 0 ? pct : 3}%` }} />
          </div>
        );
      })}
    </div>
  );
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="min-w-0">
      <p className="text-xs text-muted">{label}</p>
      <p className="truncate font-semibold tabular-nums">{value}</p>
    </div>
  );
}

/**
 * PLQ-414: the agent is shared, the caller pays: whose Claude limit the turns used, per person
 * (owner and admins; everyone else sees only their own usage).
 */
export function PerPersonUsage({ people }: { people: { userId: string; name: string; totals: UsageTotals }[] }) {
  const byCost = people.some((p) => p.totals.costUsd > 0);
  const value = (t: UsageTotals) => (byCost ? t.costUsd : totalTokens(t));
  const max = Math.max(...people.map((p) => value(p.totals)), 0);
  return (
    <div>
      <p className="mb-1 text-xs font-medium text-muted">{tr('usage.byPayer')}</p>
      <ul className="space-y-1.5">
        {people.map((p) => {
          const pct = max > 0 ? Math.max(2, Math.round((value(p.totals) / max) * 100)) : 0;
          return (
            <li key={p.userId} className="grid grid-cols-[minmax(0,9rem)_1fr_auto] items-center gap-3 text-sm">
              <span className="truncate">{p.name || tr('usage.unknownPerson')}</span>
              <span className="h-1.5 overflow-hidden rounded-full bg-surface-3" aria-hidden>
                <span className="block h-full rounded-full bg-accent" style={{ width: `${pct}%` }} />
              </span>
              <span className="text-xs tabular-nums text-muted">{formatTotals(p.totals)}</span>
            </li>
          );
        })}
      </ul>
    </div>
  );
}

/** Agent page: usage of the last N days (owner and admins; `agent.usage30d` is null for others). */
export function AgentUsageCard({ agent }: { agent: AgentDetails }) {
  const navigate = useNavigate();
  const [days, setDays] = useState(30);
  const visible = agent.usage30d !== null && agent.usage30d !== undefined;
  const usage = useAgentUsage(agent.id, days, visible);
  if (!visible) return null;
  const report = usage.data;
  return (
    <Card>
      <CardHeader
        title={tr('usage.title')}
        description={tr('usage.description')}
        actions={
          <Select value={String(days)} onChange={(e) => setDays(Number(e.target.value))} className="w-auto" aria-label={tr('usage.period')}>
            <option value="7">{tr('usage.days', { n: 7 })}</option>
            <option value="30">{tr('usage.days', { n: 30 })}</option>
            <option value="90">{tr('usage.days', { n: 90 })}</option>
          </Select>
        }
      />
      <div className="space-y-4 p-4">
        {usage.isLoading || !report ? (
          <Spinner />
        ) : (
          <>
            <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
              <Stat label={tr('usage.costLabel')} value={formatCost(report.totals.costUsd, report.totals.costPartial)} />
              <Stat label={tr('usage.turns')} value={formatNumber(report.totals.turns)} />
              <Stat label={tr('usage.io')} value={`${formatTokens(report.totals.inputTokens)} / ${formatTokens(report.totals.outputTokens)}`} />
              <Stat label={tr('usage.cache')} value={formatTokens(report.totals.cacheReadTokens + report.totals.cacheWriteTokens)} />
            </div>
            <DailyBars days={report.perDay} />
            {report.totals.costPartial && <p className="text-xs text-muted">{tr('usage.partial')}</p>}
            {(report.perUser?.length ?? 0) > 0 && <PerPersonUsage people={report.perUser} />}
            {report.perRun.length > 0 && (
              <div>
                <p className="mb-1 text-xs font-medium text-muted">{tr('usage.runs')}</p>
                <ul className="divide-y divide-border rounded-lg border border-border">
                  {report.perRun.slice(0, 10).map((r) => (
                    <li key={r.runId}>
                      <button
                        type="button"
                        onClick={() => void navigate({ to: '/agents/runs/$runId', params: { runId: r.runId } })}
                        className="flex w-full flex-col gap-0.5 px-3 py-2 text-left text-sm hover:bg-surface-2 sm:flex-row sm:items-start sm:gap-3"
                      >
                        <span className="min-w-0 flex-1">
                          <span className={cn('line-clamp-2 break-words', r.private && 'italic text-muted')}>{r.private ? tr('usage.privateRun') : preview(r.prompt, 160)}</span>
                          <span className="block truncate text-xs text-muted">
                            {relativeTime(r.startedAt)}
                            {triggerLabel(r.trigger) ? ` · ${triggerLabel(r.trigger)}` : ''}
                            {r.payer?.name ? tr('row.onLimit', { name: r.payer.name }) : ''}
                          </span>
                        </span>
                        <span className="text-xs tabular-nums text-muted sm:max-w-[45%] sm:shrink-0 sm:text-right">{formatTotals(r.totals)}</span>
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            )}
          </>
        )}
      </div>
    </Card>
  );
}

/** Run page: totals and the per-turn breakdown (hidden when the viewer may not see the cost). */
export function RunUsageSummary({ runId }: { runId: string }) {
  const usage = useRunUsage(runId);
  const [open, setOpen] = useState(false);
  const data = usage.data;
  if (!data || data.turns.length === 0) return null;
  return (
    <div className="rounded-lg border border-border bg-surface text-sm">
      <button type="button" onClick={() => setOpen((o) => !o)} aria-expanded={open} className="flex w-full items-center gap-2 px-3 py-2 text-left">
        <Coins className="size-4 shrink-0 text-muted" aria-hidden />
        <span className="min-w-0 flex-1 truncate">
          <span className="font-medium">{tr('usage.summary')}</span> {formatTotals(data.totals)}
        </span>
        <ChevronDown className={cn('size-4 shrink-0 text-subtle transition-transform', open && 'rotate-180')} aria-hidden />
      </button>
      <Collapse open={open}>
        <div className="overflow-x-auto border-t border-border">
          <table className="w-full text-xs tabular-nums">
            <thead className="text-muted">
              <tr>
                <th className="px-3 py-1.5 text-left font-medium">{tr('usage.turn')}</th>
                <th className="px-3 py-1.5 text-right font-medium">{tr('usage.input')}</th>
                <th className="px-3 py-1.5 text-right font-medium">{tr('usage.output')}</th>
                <th className="px-3 py-1.5 text-right font-medium">{tr('usage.cacheRw')}</th>
                <th className="px-3 py-1.5 text-right font-medium">{tr('usage.costLabel')}</th>
              </tr>
            </thead>
            <tbody>
              {data.turns.map((u) => (
                <tr key={u.id} className="border-t border-border">
                  <td className="px-3 py-1.5">{u.turn}</td>
                  <td className="px-3 py-1.5 text-right">{formatTokens(u.inputTokens)}</td>
                  <td className="px-3 py-1.5 text-right">{formatTokens(u.outputTokens)}</td>
                  <td className="px-3 py-1.5 text-right">
                    {formatTokens(u.cacheReadTokens)} / {formatTokens(u.cacheWriteTokens)}
                  </td>
                  <td className="px-3 py-1.5 text-right">{u.costUsd === null ? '–' : formatCost(u.costUsd)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </Collapse>
    </div>
  );
}
