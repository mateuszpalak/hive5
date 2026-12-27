import { Link } from '@tanstack/react-router';
import { Laptop, Server } from 'lucide-react';
import type { RunStatus } from '@hive/contracts';
import { runnerLabel, useRunnerDeviceList } from '@/shell';
import { cn, ListEmpty } from '@/ui';
import { duration, relativeTime, RUN_STATUS, RUN_TRIGGER_LABEL, runTitle } from '../format';
import { profileMessages } from '../profile.messages';
import type { AgentRunDetails } from '../types';

const { t: tr } = profileMessages;

const RUN_DOT: Record<RunStatus, string> = {
  queued: 'bg-idle',
  running: 'bg-working',
  blocked: 'bg-honey',
  waiting_for_runner: 'bg-idle',
  succeeded: 'bg-done',
  failed: 'bg-danger',
  cancelled: 'bg-idle',
};

function origin(run: AgentRunDetails): string {
  if (run.provenance) return `${RUN_TRIGGER_LABEL[run.provenance.kind]}${run.context.channelId ? tr('row.chat') : ''}`;
  if (run.context.channelId) return tr('history.fromChat');
  if (run.context.workflowRunId) return tr('history.fromWorkflow');
  if (run.context.automationId) return tr('history.fromAutomation');
  return '';
}

function Runner({ run }: { run: AgentRunDetails }) {
  const devices = useRunnerDeviceList();
  const onDevice = run.runner.startsWith('device:');
  const label = onDevice ? runnerLabel(run.runner, devices.data ?? []) : run.runtime === 'core' ? tr('runner.serverCore') : tr('runner.server');
  const Icon = onDevice ? Laptop : Server;
  return (
    <span title={label} className="inline-flex shrink-0 items-center gap-1 text-xs text-subtle">
      <Icon className="size-3.5" aria-hidden />
      <span className="sr-only @lg:not-sr-only">{onDevice ? tr('runner.device') : tr('runner.serverShort')}</span>
    </span>
  );
}

function HistoryRow({ run }: { run: AgentRunDetails }) {
  const from = origin(run);
  const who = [from, run.payer?.name ? tr('history.onLimit', { name: run.payer.name }) : ''].filter(Boolean).join(' · ');
  const state = RUN_STATUS[run.status];
  return (
    <li className="relative flex min-h-9 items-center gap-3 px-1 py-1.5 text-sm hover:bg-selected">
      <span aria-hidden className={cn('size-2 shrink-0 rounded-full', RUN_DOT[run.status])} title={state.label} />
      <span className="min-w-0 flex-1">
        <Link
          to="/agents/runs/$runId"
          params={{ runId: run.id }}
          className="block text-ink outline-none after:absolute after:inset-0 focus-visible:after:rounded-sm focus-visible:after:ring-2 focus-visible:after:ring-ring focus-visible:after:ring-inset"
        >
          <span className="block truncate">{runTitle(run)}</span>
          <span className="sr-only">, {state.label}</span>
        </Link>
        {who && <span className="block truncate text-small text-muted @3xl:hidden">{who}</span>}
      </span>
      {who && <span className="hidden w-56 shrink-0 truncate text-small text-muted @3xl:block">{who}</span>}
      <span className="hidden w-28 shrink-0 truncate text-small text-muted @xl:block">{run.status === 'succeeded' ? '' : state.label}</span>
      <Runner run={run} />
      <span className="w-20 shrink-0 text-right font-mono text-xs whitespace-nowrap text-subtle tabular-nums" title={duration(run.startedAt, run.finishedAt)}>
        {relativeTime(run.startedAt)}
      </span>
    </li>
  );
}

export function WorkHistory({ runs, projectName }: { runs: AgentRunDetails[]; projectName: string | null }) {
  return (
    <section aria-labelledby="agent-history-heading" className="@container space-y-1">
      <div className="flex items-baseline gap-3 border-b border-line pb-1.5">
        <h2 id="agent-history-heading" className="min-w-0 flex-1 text-sm font-semibold">
          {tr('page.history')}
        </h2>
        <span className="truncate text-small text-muted">{projectName ? tr('history.inProject', { name: projectName, count: runs.length }) : tr('history.all', { count: runs.length })}</span>
      </div>
      {runs.length > 0 ? (
        <ul role="list" aria-label={tr('page.history')} className="divide-y divide-line">
          {runs.map((r) => (
            <HistoryRow key={r.id} run={r} />
          ))}
        </ul>
      ) : (
        <ListEmpty>{projectName ? tr('page.noHistoryInProject', { name: projectName }) : tr('page.noHistory')}</ListEmpty>
      )}
    </section>
  );
}
