import { useEffect, useId, useState } from 'react';
import { Link } from '@tanstack/react-router';
import { Check, ExternalLink, GitPullRequest, PencilLine } from 'lucide-react';
import { canMergeResult, type DiffComment, type ResultMerge, type ResultReview, type ResultReviewStatus, type ResultVersion, errorMessage, optionalErrorMessage } from '@hive/contracts';
import { lazyRecord } from '@/shell';
import { Badge, Button, cn, Spinner, Tabs, toast, type BadgeTone, ExternalAnchor } from '@/ui';
import { relativeTime } from '../format';
import { useAcceptResult, useMergeResult, useReviewDiff } from './api';
import { useDiffComments, type CommentScope } from './comments-api';
import { filesLabel } from './diff-rows';
import { CommentableDiff, DiffFileList, EarlierComments } from './DiffComments';
import type { DiffMode } from './ResultDiffView';
import { pageMessages } from '../run/page.messages';
import { reviewMessages } from './messages';
import { useDiffMode } from './use-diff-mode';
import { VersionModels } from './CodeReview';

const { t, rich } = reviewMessages;

export const REVIEW_STATUS_LABEL: Readonly<Record<ResultReviewStatus, string>> = lazyRecord(['pending', 'revising', 'accepted', 'merged'], (s) => t(`status.${s}`));

export const REVIEW_STATUS_TONE = {
  pending: 'waiting',
  revising: 'info',
  accepted: 'success',
  merged: 'success',
} as const satisfies Record<ResultReviewStatus, BadgeTone>;

const shortSha = (sha: string) => sha.slice(0, 7);
const personName = (p: { name: string | null } | null) => p?.name ?? t('someone');

export function ResultReviewPanel({ review, onRevise, className }: { review: ResultReview; onRevise: () => void; className?: string }) {
  const [selected, setSelected] = useState(review.latestVersion);
  const [compare, setCompare] = useState(false);
  const { mode, picker } = useDiffMode();
  const scope: CommentScope = { kind: 'review', reviewId: review.id };
  const comments = useDiffComments(scope).data ?? [];

  useEffect(() => setSelected(review.latestVersion), [review.latestVersion]);

  const version = review.versions.find((v) => v.version === selected) ?? review.versions.at(-1);
  if (!version) return null;
  const against = compare && version.version > 1 ? version.version - 1 : null;

  return (
    <section aria-label={pageMessages.t('tab.changes')} className={cn('space-y-3', className)} data-testid="result-review">
      <DecisionBar review={review} version={version} onRevise={onRevise} onShowLatest={() => setSelected(review.latestVersion)} />

      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        {review.versions.length > 1 && (
          <Tabs<string>
            variant="pill"
            items={review.versions.map((v) => ({
              id: String(v.version),
              label: `v${v.version}`,
              ...(v.status === 'accepted' ? { badge: <Check className="size-3.5 text-done" aria-label={t('panel.accepted')} /> } : {}),
            }))}
            value={String(version.version)}
            onChange={(id) => setSelected(Number(id))}
          />
        )}
        {version.version > 1 && (
          <label className="flex min-h-control-sm cursor-pointer items-center gap-2 text-sm text-muted pointer-coarse:min-h-control-md">
            <input type="checkbox" className="size-4 accent-accent" checked={compare} onChange={(e) => setCompare(e.target.checked)} />
            {t('panel.compare', { version: version.version - 1 })}
          </label>
        )}
        <VersionModels version={version} />
        <span className="ml-auto">{picker}</span>
      </div>

      {version.feedback && (
        <figure className="rounded-lg border border-border bg-surface px-3 py-2 text-sm">
          <figcaption className="text-xs text-muted">{t('panel.feedbackFrom', { version: version.version, name: personName(version.feedbackBy) })}</figcaption>
          <blockquote className="mt-1 line-clamp-6 whitespace-pre-wrap">{version.feedback}</blockquote>
        </figure>
      )}

      <EarlierComments comments={comments.filter((c) => c.version !== null && c.version < version.version)} scope={scope} />

      <VersionDiff review={review} version={version} against={against} mode={mode} comments={comments.filter((c) => c.version === version.version)} />
    </section>
  );
}

function commentsReadOnly(review: ResultReview, against: number | null): string | null {
  if (review.merge) return t('panel.mergedNoComments');
  if (!review.canDecide) return t('panel.humanComments');
  if (against !== null) return t('panel.compareOff');
  return null;
}

function VersionDiff({ review, version, against, mode, comments }: { review: ResultReview; version: ResultVersion; against: number | null; mode: DiffMode; comments: DiffComment[] }) {
  const diff = useReviewDiff(review.id, version.version, against);
  if (diff.isLoading)
    return (
      <p className="flex items-center gap-2 text-sm text-muted">
        <Spinner className="size-4" /> {t('loadingChanges')}
      </p>
    );
  if (diff.isError || !diff.data)
    return (
      <p role="alert" className="text-sm text-danger">
        {optionalErrorMessage(diff.error) ?? t('loadFailed')}
      </p>
    );
  return (
    <div className="grid gap-4 lg:grid-cols-[minmax(12rem,17rem)_minmax(0,1fr)]">
      <DiffFileList files={diff.data.files} truncated={diff.data.truncated} note={diff.data.from !== null ? t('panel.againstVersion', { version: diff.data.from }) : t('panel.againstStart')} />
      <CommentableDiff
        files={diff.data.files}
        mode={mode}
        scope={{ kind: 'review', reviewId: review.id }}
        version={version.version}
        comments={against === null ? comments : []}
        readOnly={commentsReadOnly(review, against)}
      />
    </div>
  );
}

function MergedLine({ merge: m }: { merge: ResultMerge }) {
  return (
    <div role="status" className="flex flex-wrap items-center gap-2 text-sm">
      <Badge tone="success">{t('saved')}</Badge>
      <span className="min-w-0 flex-1 max-sm:basis-full">
        {rich('panel.commit', {
          sha: <span className="font-mono">{shortSha(m.commitSha)}</span>,
          branch: <span className="font-mono">{m.branch}</span>,
          by: personName(m.by),
          when: relativeTime(m.at),
        })}
        {m.pushError && <span className="block text-xs text-danger">{m.pushError}</span>}
        {!m.pushed && !m.pushError && <span className="block text-xs text-muted">{t('panel.noRemote')}</span>}
      </span>
      {m.pullRequestUrl && (
        <ExternalAnchor
          href={m.pullRequestUrl}
          className="inline-flex h-control-sm items-center gap-1.5 rounded-md border border-line px-3 text-sm font-medium hover:bg-selected pointer-coarse:h-touch"
        >
          <ExternalLink className="size-3.5" aria-hidden /> {t('panel.openPr')}
        </ExternalAnchor>
      )}
    </div>
  );
}

function DecisionState({ review, version, onShowLatest }: { review: ResultReview; version: ResultVersion; onShowLatest: () => void }) {
  if (version.version !== review.latestVersion)
    return (
      <>
        {t('panel.viewing', { version: version.version, latest: review.latestVersion })}{' '}
        <button type="button" onClick={onShowLatest} className="font-medium text-link underline-offset-2 hover:underline">
          {t('panel.showLatest', { version: review.latestVersion })}
        </button>
      </>
    );
  if (review.status === 'revising')
    return (
      <span className="inline-flex flex-wrap items-center gap-2">
        <Spinner className="size-4" /> {t('panel.revising', { version: version.version })}
        {review.revisionRunId && (
          <Link to="/agents/runs/$runId" params={{ runId: review.revisionRunId }} className="font-medium text-link underline-offset-2 hover:underline">
            {t('panel.revisionRun')}
          </Link>
        )}
      </span>
    );
  return (
    <span className="inline-flex flex-wrap items-center gap-x-2 gap-y-1">
      <Badge tone={REVIEW_STATUS_TONE[review.status]}>{REVIEW_STATUS_LABEL[review.status]}</Badge>
      {review.status === 'accepted' ? (
        <span>
          {rich('panel.acceptedBy', { name: <span className="font-medium">{personName(review.acceptedBy)}</span> })}
          {review.acceptedAt && <span className="text-muted"> · {relativeTime(review.acceptedAt)}</span>}
        </span>
      ) : (
        <span>
          v{version.version} · {filesLabel(version.files.length)} · <span className="text-done">+{version.additions}</span> <span className="text-danger">−{version.deletions}</span>
        </span>
      )}
    </span>
  );
}

function DecisionBar({ review, version, onRevise, onShowLatest }: { review: ResultReview; version: ResultVersion; onRevise: () => void; onShowLatest: () => void }) {
  const accept = useAcceptResult();
  const merge = useMergeResult();
  const afterAcceptId = useId();
  if (review.merge) return <MergedLine merge={review.merge} />;
  const latest = version.version === review.latestVersion;
  const mergeable = canMergeResult(review);
  const fail = (title: string) => (err: unknown) => toast.error(title, { description: errorMessage(err) });

  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <div className="min-w-0 flex-1 text-sm max-sm:basis-full" role="status">
          <DecisionState review={review} version={version} onShowLatest={onShowLatest} />
        </div>
        {latest && review.canDecide && review.status !== 'revising' && (
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="outline" size="sm" icon={<PencilLine className="size-4" />} onClick={onRevise}>
              {t('panel.revise')}
            </Button>
            {review.canAccept && (
              <Button
                variant={mergeable ? 'primary' : 'outline'}
                size="sm"
                icon={<GitPullRequest className="size-4" />}
                disabled={!mergeable}
                title={mergeable ? undefined : t('panel.afterAccept')}
                aria-describedby={mergeable ? undefined : afterAcceptId}
                loading={merge.isPending}
                onClick={() =>
                  merge.mutate(
                    { reviewId: review.id, version: version.version },
                    { onSuccess: (r) => toast.success(r.merge?.pushed ? t('panel.pushed') : t('panel.committed')), onError: fail(t('panel.mergeFailed')) },
                  )
                }
              >
                {t('panel.commitPr')}
              </Button>
            )}
            {review.canAccept && !mergeable && (
              <span id={afterAcceptId} className="sr-only">
                {t('panel.afterAccept')}
              </span>
            )}
            {review.canAccept && review.status === 'pending' && (
              <Button
                variant="primary"
                size="sm"
                icon={<Check className="size-4" />}
                loading={accept.isPending}
                onClick={() => accept.mutate({ reviewId: review.id, version: version.version }, { onError: fail(t('panel.acceptFailed')) })}
              >
                {t('panel.accept')}
              </Button>
            )}
          </div>
        )}
      </div>
      {!review.canDecide && latest && <p className="text-xs text-muted">{t('panel.humanDecides')}</p>}
      {review.canDecide && !review.canAccept && latest && <p className="text-xs text-muted">{t('panel.starterAccepts')}</p>}
    </div>
  );
}
