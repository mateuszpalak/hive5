import type { ReactNode } from 'react';
import { Link } from '@tanstack/react-router';
import { ExternalLink, Rocket } from 'lucide-react';
import { DEPLOY_MIN_SESSIONS, errorMessage, type DeployCheck, type DeployCheckState, type DeployFigures, type DeployTraffic } from '@hive/contracts';
import { formatNumber, type DecisionDetailsSlotProps, type TaskSlotProps } from '@/shell';
import { Badge, Button, ExternalAnchor, toast, type BadgeTone } from '@/ui';
import { formatDateTime } from '../meta';
import { useCreateFixTask, useDeployChecks, useDismissRegression, type DeployCheckSource } from './api';
import { deployCheckMessages } from './messages';

const { t } = deployCheckMessages;

const STATE_TONE: Record<DeployCheckState, BadgeTone> = { waiting: 'neutral', watching: 'neutral', healthy: 'success', regression: 'danger', uncertain: 'warning', unchecked: 'neutral' };

const percent = ({ sessions, errored }: DeployTraffic) => formatNumber(sessions ? errored / sessions : 0, { style: 'percent', maximumFractionDigits: 2 });

function explanation({ state, reason, environment, release, until, figures }: DeployCheck): string {
  if (state === 'waiting') return t('waiting', { environment: environment ?? '' });
  if (state === 'watching') return t('watching', { deployed: formatDateTime(release?.deployedAt), until: formatDateTime(until) });
  if (state === 'healthy') return t('healthy');
  switch (reason) {
    case null:
      return t(`state.${state}`);
    case 'little_traffic':
    case 'no_comparison':
      return t(`reason.${reason}`, { count: DEPLOY_MIN_SESSIONS });
    case 'another_release':
      return t('reason.another_release', { releases: figures?.otherReleases.join(', ') ?? '' });
    case 'no_deploy':
      return t('reason.no_deploy', { environment: environment ?? '' });
    default:
      return t(`reason.${reason}`);
  }
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid gap-x-3 sm:grid-cols-[7rem_1fr]">
      <dt className="text-muted">{label}</dt>
      <dd className="min-w-0 break-words">{children}</dd>
    </div>
  );
}

function Traffic({ label, traffic }: { label: string; traffic: DeployTraffic }) {
  const { sessions, errored, from, to } = traffic;
  return (
    <Fact label={label}>
      {sessions > 0 && <span className="font-medium">{t('rate', { rate: percent(traffic) })}</span>}
      <span className="block text-muted">
        {t('counts', { count: sessions, errored: formatNumber(errored), sessions: formatNumber(sessions) })}, {t('period', { from: formatDateTime(from), to: formatDateTime(to) })}
      </span>
    </Fact>
  );
}

function NewErrors({ newIssues: { count, more, top } }: Pick<DeployFigures, 'newIssues'>) {
  const rest = count - top.length;
  if (!count) return t('none');
  return (
    <ul>
      {top.map((issue) => (
        <li key={issue.id}>
          <ExternalAnchor href={issue.url} className="underline hover:text-ink">
            {issue.title || issue.shortId || t('untitled')}
          </ExternalAnchor>{' '}
          <span className="text-muted">{t('events', { count: issue.events, shown: formatNumber(issue.events) })}</span>
        </li>
      ))}
      {rest > 0 && <li className="text-muted">{t('moreErrors', { count: rest, shown: `${rest}${more ? '+' : ''}` })}</li>}
    </ul>
  );
}

function Facts({ check: { figures, release, state } }: { check: DeployCheck }) {
  if (!release) return null;
  return (
    <dl className="space-y-1 text-sm">
      {figures && (
        <>
          <Traffic label={t('before')} traffic={figures.before} />
          <Traffic label={t(state === 'watching' ? 'soFar' : 'after')} traffic={figures.after} />
          <Fact label={t('newErrors')}>
            <NewErrors newIssues={figures.newIssues} />
          </Fact>
        </>
      )}
      <Fact label={t('release')}>
        <ExternalAnchor href={release.url} className="break-all underline hover:text-ink">
          {release.version}
        </ExternalAnchor>
        {release.commits ? <span className="text-muted"> {t('otherCommits', { count: release.commits })}</span> : null}
      </Fact>
    </dl>
  );
}

function handledText({ at, byName, taskId }: NonNullable<DeployCheck['handled']>): string {
  const date = formatDateTime(at);
  if (byName) return t(taskId ? 'handledTask' : 'dismissed', { name: byName, date });
  return t(taskId ? 'handledTaskNoName' : 'dismissedNoName', { date });
}

function Handled({ handled }: { handled: NonNullable<DeployCheck['handled']> }) {
  return (
    <p className="text-sm">
      {handledText(handled)}{' '}
      {handled.taskId && (
        <Link to="/tasks/$taskId" params={{ taskId: handled.taskId }} className="font-medium text-link hover:underline">
          {t('openTask')}
        </Link>
      )}
    </p>
  );
}

function RegressionActions({ checkId }: { checkId: string }) {
  const create = useCreateFixTask(checkId);
  const dismiss = useDismissRegression(checkId);
  const onError = (err: unknown) => toast.error(t('failed'), { description: errorMessage(err) });
  const busy = create.isPending || dismiss.isPending;
  return (
    <div className="flex flex-wrap items-center justify-end gap-2">
      <p className="mr-auto text-xs text-muted">{t('nothingStarts')}</p>
      <Button size="sm" variant="ghost" loading={dismiss.isPending} disabled={busy} onClick={() => dismiss.mutate(undefined, { onError })}>
        {t('dismiss')}
      </Button>
      <Button
        size="sm"
        variant="secondary"
        loading={create.isPending}
        disabled={busy}
        onClick={() => create.mutate(undefined, { onError, onSuccess: ({ reused }) => toast.success(t(reused ? 'taskReused' : 'taskCreated')) })}
      >
        {t('createTask')}
      </Button>
    </div>
  );
}

function DeployCheckCard({ check, readOnly }: { check: DeployCheck; readOnly: boolean }) {
  const name = `${check.repo}#${check.number}`;
  return (
    <article className="card-quiet space-y-2.5 p-3" aria-label={`${t('title')}: ${name}`} data-testid="deploy-check">
      <div className="flex items-start gap-2">
        <span className="card-quiet-icon" aria-hidden>
          <Rocket />
        </span>
        <ExternalAnchor href={check.url} className="min-w-0 flex-1 text-sm break-words hover:underline" aria-label={t('pullRequest', { name })}>
          <span className="font-medium">{name}</span>
          <ExternalLink aria-hidden className="ml-1 inline size-3.5 text-subtle" />
        </ExternalAnchor>
        <Badge tone={STATE_TONE[check.state]}>{t(`state.${check.state}`)}</Badge>
      </div>
      <p className="text-sm">{explanation(check)}</p>
      <Facts check={check} />
      {check.handled && <Handled handled={check.handled} />}
      {!readOnly && check.id && check.state === 'regression' && !check.handled && <RegressionActions checkId={check.id} />}
    </article>
  );
}

export function DeployChecks({ source, className, heading, readOnly = false }: { source: DeployCheckSource; className?: string; heading: string; readOnly?: boolean }) {
  const q = useDeployChecks(source);
  const checks = q.data ?? [];
  if (!checks.length && !q.isError) return null;
  return (
    <section className={className} aria-label={t('title')}>
      <h2 className={heading}>{t('title')}</h2>
      {q.isError && !checks.length ? (
        <p className="flex flex-wrap items-center gap-2 text-sm text-muted">
          {t('loadFailed')}
          <Button size="sm" variant="ghost" loading={q.isFetching} onClick={() => void q.refetch()}>
            {t('retry')}
          </Button>
        </p>
      ) : (
        checks.map((check) => <DeployCheckCard key={`${check.repo}#${check.number}`} check={check} readOnly={readOnly} />)
      )}
    </section>
  );
}

export function TaskDeployChecks({ taskId }: TaskSlotProps) {
  return <DeployChecks source={{ taskId }} className="space-y-2 border-t border-line pt-3" heading="text-xs font-medium text-subtle" />;
}

export function DeployRegressionDetailsSlot({ decision }: DecisionDetailsSlotProps) {
  const { runId } = decision.ref;
  if (decision.kind !== 'deploy_regression' || !runId) return null;
  return <DeployChecks source={{ runId }} className="space-y-2" heading="text-sm font-medium text-ink" readOnly />;
}
