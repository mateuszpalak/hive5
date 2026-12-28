import { useState, type ReactNode } from 'react';
import { CircleAlert, ExternalLink, GitPullRequest } from 'lucide-react';
import { isServerMessageKey, type CiCheck, type PullRequestDetails, type PullRequestReviews, type RunPullRequest } from '@hive/contracts';
import { serverMessageText, type TaskSlotProps } from '@/shell';
import { Badge, Button, ExternalAnchor, type BadgeTone } from '@/ui';
import { formatDateTime } from '../meta';
import { usePullRequests, type PullRequestSource } from './api';
import { MergeDialog } from './MergeDialog';
import { pullRequestMessages } from './messages';

const { t } = pullRequestMessages;

const STATE_TONE: Record<RunPullRequest['state'], BadgeTone> = { open: 'neutral', merged: 'success', closed: 'neutral' };
const CHECK_STATES = ['failure', 'pending', 'success'] as const;
const SHORT_SHA = 10;

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="grid gap-x-3 sm:grid-cols-[7rem_1fr]">
      <dt className="text-muted">{label}</dt>
      <dd className="min-w-0 break-words">{children}</dd>
    </div>
  );
}

function Checks({ checks }: { checks: CiCheck[] | null }) {
  if (!checks) return t('checks.unread');
  if (!checks.length) return t('checks.none');
  const notPassed = checks.filter((c) => c.state !== 'success');
  const counts = CHECK_STATES.map((state) => ({ state, count: checks.filter((c) => c.state === state).length })).filter((c) => c.count > 0);
  return (
    <>
      {counts.map(({ state, count }) => t(`checks.${state}`, { count })).join(' · ')}
      {notPassed.length > 0 && (
        <ul className="mt-0.5 text-muted">
          {notPassed.map((c) => (
            <li key={c.name}>
              {c.url ? (
                <ExternalAnchor href={c.url} className="underline hover:text-ink">
                  {c.name}
                </ExternalAnchor>
              ) : (
                c.name
              )}
              : {c.state === 'failure' ? t('check.failure') : t('check.pending')}
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

function reviewLines({ approvedBy, changesRequestedBy, waitingFor }: PullRequestReviews): string[] {
  const lines = [
    ...(changesRequestedBy.length ? [t('review.changes', { names: changesRequestedBy.join(', ') })] : []),
    ...(approvedBy.length ? [t('review.approved', { names: approvedBy.join(', ') })] : []),
    ...(waitingFor.length ? [t('review.waiting', { names: waitingFor.join(', ') })] : []),
  ];
  return lines.length ? lines : [t('review.none')];
}

function Facts({ details }: { details: PullRequestDetails }) {
  return (
    <dl className="space-y-1 text-sm">
      <Fact label={t('checks')}>
        <Checks checks={details.checks} />
      </Fact>
      <Fact label={t('review')}>
        {reviewLines(details.reviews).map((line) => (
          <span key={line} className="block">
            {line}
          </span>
        ))}
      </Fact>
      <Fact label={t('commit')}>
        <span className="font-mono text-xs" title={details.headSha}>
          {details.headSha.slice(0, SHORT_SHA)}
        </span>{' '}
        <span className="text-muted">{t('branches', { head: details.headRef, base: details.baseRef })}</span>
      </Fact>
    </dl>
  );
}

function mergedText({ byName, githubAccount, at }: NonNullable<RunPullRequest['merged']>): string {
  const date = formatDateTime(at);
  if (!byName) return t('mergedOutside', { date });
  return githubAccount ? t('mergedBy', { name: byName, date, account: githubAccount }) : t('mergedByNoAccount', { name: byName, date });
}

function Notice({ children }: { children: ReactNode }) {
  return (
    <p className="flex min-w-0 flex-1 items-start gap-2 text-sm">
      <CircleAlert aria-hidden className="mt-0.5 size-4 shrink-0 text-muted" />
      <span className="min-w-0 break-words">{children}</span>
    </p>
  );
}

function PullRequestCard({ pr }: { pr: RunPullRequest }) {
  const [asked, setAsked] = useState<{ pr: RunPullRequest; details: PullRequestDetails } | null>(null);
  const { details, block, merged } = pr;
  const name = `${pr.repo}#${pr.number}`;
  return (
    <article className="card-quiet space-y-2.5 p-3" aria-label={name} data-testid="pull-request">
      <div className="flex items-start gap-2">
        <span className="card-quiet-icon" aria-hidden>
          <GitPullRequest />
        </span>
        <ExternalAnchor href={pr.url} className="min-w-0 flex-1 text-sm break-words hover:underline">
          <span className="font-medium">{details?.title ?? name}</span>
          {details && <span className="text-muted"> {name}</span>}
          <ExternalLink aria-hidden className="ml-1 inline size-3.5 text-subtle" />
        </ExternalAnchor>
        <Badge tone={STATE_TONE[pr.state]}>{t(`state.${pr.state}`)}</Badge>
      </div>
      {details && <Facts details={details} />}
      {merged && (
        <p className="text-sm">
          {mergedText(merged)} {merged.commit && <span className="font-mono text-xs text-muted">{t('mergedCommit', { commit: merged.commit.slice(0, SHORT_SHA) })}</span>}
        </p>
      )}
      {details?.changedAfterGate && <Notice>{t('changedAfterGate')}</Notice>}
      {block && isServerMessageKey(block.key) && <Notice>{serverMessageText(block.key, block.params, block.key)}</Notice>}
      {details && !block && pr.state === 'open' && (
        <div className="flex justify-end">
          <Button size="sm" variant="secondary" onClick={() => setAsked({ pr, details })}>
            {t('merge')}
          </Button>
        </div>
      )}
      {asked && <MergeDialog pr={asked.pr} details={asked.details} onClose={() => setAsked(null)} />}
    </article>
  );
}

export function PullRequests({ source, className, heading }: { source: PullRequestSource; className?: string; heading: string }) {
  const q = usePullRequests(source);
  const pullRequests = q.data ?? [];
  if (!pullRequests.length && !q.isError) return null;
  return (
    <section className={className} aria-label={t('title')}>
      <h2 className={heading}>{t('title')}</h2>
      {q.isError && !pullRequests.length ? (
        <p className="flex flex-wrap items-center gap-2 text-sm text-muted">
          {t('loadFailed')}
          <Button size="sm" variant="ghost" loading={q.isFetching} onClick={() => void q.refetch()}>
            {t('retry')}
          </Button>
        </p>
      ) : (
        pullRequests.map((pr) => <PullRequestCard key={pr.id} pr={pr} />)
      )}
    </section>
  );
}

export function TaskPullRequests({ taskId }: TaskSlotProps) {
  return <PullRequests source={{ taskId }} className="space-y-2 border-t border-line pt-3" heading="text-xs font-medium text-subtle" />;
}
