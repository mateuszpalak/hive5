import { useId, useMemo, useState } from 'react';
import { Link } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { ChevronRight, GitPullRequest } from 'lucide-react';
import {
  FACTORY_MEASURES,
  FACTORY_MIN_SAMPLE,
  FACTORY_PERIOD_DAYS,
  factoryResultListSchema,
  factoryResultsSchema,
  type FactoryMeasure,
  type FactoryPeriodDays,
  type FactoryResultPullRequest,
  type FactoryResults,
  type Id,
} from '@hive/contracts';
import { api, formatDate, useSession } from '@/shell';
import { Badge, cn, EmptyState, ErrorState, ExternalAnchor, SectionToolbar, Select, Spinner } from '@/ui';
import { useCatalog, useWorkflows, wfKeys } from './api';
import { formatDateTime } from './meta';
import { measureView, periodStart, pullRequestFigure } from './results-logic';
import { resultsMessages } from './results.messages';
import { runShortId } from './RunsList';

const { t } = resultsMessages;

const DEFAULT_PERIOD: FactoryPeriodDays = 30;

type ResultsFilter = { from: string; projectId?: Id | 'none'; workflowId?: Id; agentId?: Id };

function useResults(filter: ResultsFilter) {
  const { org } = useSession();
  return useQuery({ queryKey: wfKeys.results(org.id, filter), queryFn: () => api.get('/api/workflows/results', factoryResultsSchema, { query: filter }) });
}

function useResultList(filter: ResultsFilter, measure: FactoryMeasure) {
  const { org } = useSession();
  const query = { ...filter, measure };
  return useQuery({ queryKey: wfKeys.results(org.id, query), queryFn: () => api.get('/api/workflows/results/runs', factoryResultListSchema, { query }) });
}

function PullRequestRow({ measure, pr }: { measure: FactoryMeasure; pr: FactoryResultPullRequest }) {
  const label = `${pr.repo} #${pr.number}`;
  return (
    <li className="border-b border-line py-2.5 last:border-b-0" data-testid="result-pull-request">
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <span className="min-w-0 truncate text-sm font-medium">
          {pr.url ? (
            <ExternalAnchor href={pr.url} className="hover:underline">
              {label}
            </ExternalAnchor>
          ) : (
            label
          )}
        </span>
        {pr.state === 'closed' && <Badge>{t('stateClosed')}</Badge>}
        <span className="text-xs text-muted">{t('endedAt', { when: formatDateTime(pr.endedAt) })}</span>
        <span className="ml-auto font-mono text-small tabular-nums">{pullRequestFigure(measure, pr)}</span>
      </div>
      <ul className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-small">
        {pr.runs.map((run) => (
          <li key={run.id} className="min-w-0">
            <Link to="/workflows/runs/$runId" params={{ runId: run.id }} className="inline-flex min-h-6 max-w-full items-center gap-1.5 rounded-sm text-muted hover:text-ink pointer-coarse:min-h-11">
              <span className="truncate">{run.workflowName}</span>
              <span className="font-mono text-xs text-subtle">{runShortId(run.id)}</span>
              {run.link === 'trigger' && <span className="text-xs text-subtle">({t('link.trigger')})</span>}
            </Link>
          </li>
        ))}
        {pr.hiddenRuns > 0 && <li className="self-center text-xs text-subtle">{t('runsHidden', { count: pr.hiddenRuns })}</li>}
      </ul>
    </li>
  );
}

function PullRequestList({ filter, measure }: { filter: ResultsFilter; measure: FactoryMeasure }) {
  const list = useResultList(filter, measure);
  if (list.isPending) {
    return (
      <div className="grid place-items-center py-6">
        <Spinner />
      </div>
    );
  }
  if (!list.data) return <ErrorState size="sm" title={t('listFailed')} error={list.error} onRetry={() => void list.refetch()} />;
  const { pullRequests, more, hiddenPullRequests } = list.data;
  return (
    <>
      {pullRequests.length > 0 && (
        <ul aria-label={t(`measure.${measure}`)}>
          {pullRequests.map((pr) => (
            <PullRequestRow key={pr.id} measure={measure} pr={pr} />
          ))}
        </ul>
      )}
      {more > 0 && <p className="py-2 text-small text-muted">{t('listMore', { count: more })}</p>}
      {hiddenPullRequests > 0 && <p className="py-2 text-small text-muted">{t('listHidden', { count: hiddenPullRequests })}</p>}
    </>
  );
}

function MeasureRow({ measure, results, filter }: { measure: FactoryMeasure; results: FactoryResults; filter: ResultsFilter }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  const listId = `${id}-list`;
  const { value, notes } = measureView(measure, results);
  return (
    <li className="border-b border-line" data-testid={`result-${measure}`}>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={listId}
        aria-labelledby={`${id}-name ${id}-value`}
        aria-describedby={`${id}-definition`}
        onClick={() => setOpen(!open)}
        className="group grid w-full grid-cols-[1fr_auto] gap-x-4 gap-y-1 rounded-sm px-2 py-4 text-left transition-colors hover:bg-selected focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none motion-reduce:transition-none sm:grid-cols-[minmax(0,1fr)_minmax(0,17rem)_auto]"
      >
        <span className="min-w-0">
          <span id={`${id}-name`} className="block text-sm font-medium">
            {t(`measure.${measure}`)}
          </span>
          <span id={`${id}-definition`} className="mt-1 block max-w-prose text-small text-muted">
            {t(`definition.${measure}`)}
          </span>
        </span>
        <span className="min-w-0 max-sm:col-span-2 max-sm:row-start-2">
          <span id={`${id}-value`} className={cn('block text-lg leading-[26px] tabular-nums', value === null ? 'text-muted' : 'font-mono text-ink')}>
            {value ?? t('noValue')}
          </span>
          {notes.map((note) => (
            <span key={note} className="block text-small text-muted">
              {note}
            </span>
          ))}
        </span>
        <ChevronRight aria-hidden className={cn('mt-0.5 size-4 text-subtle transition-transform motion-reduce:transition-none max-sm:col-start-2 max-sm:row-start-1', open && 'rotate-90')} />
      </button>
      <div id={listId} hidden={!open} className="px-2 pb-3 sm:pl-6">
        {open && <PullRequestList filter={filter} measure={measure} />}
      </div>
    </li>
  );
}

function Footnotes({ results }: { results: FactoryResults }) {
  const notes = [
    ...(results.recordedSince > results.from ? [t('recordedSince', { date: formatDate(results.recordedSince) })] : []),
    results.scope === 'org' ? t('scopeOrg') : t('scopeMine'),
    ...(results.notCounted ? [t('notCounted', { count: results.notCounted })] : []),
    t('agentPrs'),
    t('timeZone', { zone: Intl.DateTimeFormat().resolvedOptions().timeZone }),
  ];
  return (
    <ul className="space-y-1 px-2 pt-4 text-small text-muted" data-testid="result-notes">
      {notes.map((note) => (
        <li key={note}>{note}</li>
      ))}
    </ul>
  );
}

function ResultsBody({ filter }: { filter: ResultsFilter }) {
  const query = useResults(filter);
  if (query.isPending) {
    return (
      <div className="grid place-items-center py-16">
        <Spinner />
      </div>
    );
  }
  if (!query.data) return <ErrorState title={t('loadFailed')} error={query.error} onRetry={() => void query.refetch()} />;
  const results = query.data;
  const ended = results.merged + results.closedUnmerged;
  return (
    <>
      {ended === 0 ? (
        <EmptyState icon={<GitPullRequest />} title={t('emptyTitle')} description={results.open ? t('emptyOpen', { count: results.open }) : t('emptyHint')} />
      ) : (
        <>
          {ended < FACTORY_MIN_SAMPLE && <p className="px-2 pb-3 text-small text-muted">{t('fewCases')}</p>}
          <ul role="list" aria-label={t('tab')} className="border-t border-line">
            {FACTORY_MEASURES.map((measure) => (
              <MeasureRow key={measure} measure={measure} results={results} filter={filter} />
            ))}
          </ul>
        </>
      )}
      <Footnotes results={results} />
    </>
  );
}

export function ResultsTab({ projectId }: { projectId: Id | 'none' | undefined }) {
  const [days, setDays] = useState<FactoryPeriodDays>(DEFAULT_PERIOD);
  const [workflowId, setWorkflowId] = useState('');
  const [agentId, setAgentId] = useState('');
  const workflows = useWorkflows().data ?? [];
  const agents = useCatalog().data?.agents ?? [];
  const from = periodStart(days).toISOString();
  const filter = useMemo<ResultsFilter>(
    () => ({ from, ...(projectId ? { projectId } : {}), ...(workflowId ? { workflowId } : {}), ...(agentId ? { agentId } : {}) }),
    [from, projectId, workflowId, agentId],
  );
  return (
    <>
      <SectionToolbar
        filters={
          <>
            <Select aria-label={t('period')} className="w-auto" value={days} onChange={(e) => setDays(FACTORY_PERIOD_DAYS.find((d) => d === Number(e.target.value)) ?? DEFAULT_PERIOD)}>
              {FACTORY_PERIOD_DAYS.map((d) => (
                <option key={d} value={d}>
                  {t('days', { count: d })}
                </option>
              ))}
            </Select>
            <Select aria-label={t('filterWorkflow')} data-filter-active={!!workflowId || undefined} className="w-auto max-w-56" value={workflowId} onChange={(e) => setWorkflowId(e.target.value)}>
              <option value="">{t('allWorkflows')}</option>
              {workflows.map((w) => (
                <option key={w.id} value={w.id}>
                  {w.name}
                </option>
              ))}
            </Select>
            <Select aria-label={t('filterAgent')} data-filter-active={!!agentId || undefined} className="w-auto max-w-56" value={agentId} onChange={(e) => setAgentId(e.target.value)}>
              <option value="">{t('allAgents')}</option>
              {agents.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </Select>
          </>
        }
      />
      <div className="mx-auto w-full max-w-6xl flex-1 px-4 pt-1 pb-6 sm:px-6">
        <ResultsBody filter={filter} />
      </div>
    </>
  );
}
