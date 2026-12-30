import { useEffect, useId, useState } from 'react';
import { Link } from '@tanstack/react-router';
import { Check, ExternalLink, GitPullRequest, MoreHorizontal, PencilLine } from 'lucide-react';
import { canMergeResult, type DiffComment, type ResultMerge, type ResultReview, type ResultReviewStatus, type ResultVersion, errorMessage, optionalErrorMessage } from '@hive/contracts';
import { lazyRecord } from '@/shell';
import { Badge, Button, cn, Menu, Spinner, Tabs, toast, type BadgeTone, ExternalAnchor, type MenuItem } from '@/ui';
import { relativeTime } from '../format';
import { useAcceptResult, useMergeResult, useReviewDiff } from './api';
import { useDiffComments, type CommentScope } from './comments-api';
import { filesLabel } from './diff-rows';
import { CommentableDiff, PageFileList, EarlierComments } from './DiffComments';
import type { DiffMode } from './ResultDiffView';
import { pageMessages } from '../run/page.messages';
import { reviewMessages } from './messages';
import { useDiffMode } from './use-diff-mode';
import { usePhone } from './use-phone';
import { AuthorModel, VersionModels } from './CodeReview';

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
  const phone = usePhone();
  const scope: CommentScope = { kind: 'review', reviewId: review.id };
  const comments = useDiffComments(scope).data ?? [];

  useEffect(() => setSelected(review.latestVersion), [review.latestVersion]);

  const version = review.versions.find((v) => v.version === selected) ?? review.versions.at(-1);
  if (!version) return null;
  const against = compare && version.version > 1 ? version.version - 1 : null;

  return (
    <section aria-label={pageMessages.t('tab.changes')} className={cn('space-y-3', className)} data-testid="result-review">
      <DecisionBar review={review} version={version} onRevise={onRevise} onShowLatest={() => setSelected(review.latestVersion)} />

      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 empty:hidden">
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
        <VersionModels version={version} showAuthor={!phone} />
        {picker && <span className="ml-auto">{picker}</span>}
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
      <PageFileList
        files={diff.data.files}
        truncated={diff.data.truncated}
        note={diff.data.from !== null ? t('panel.againstVersion', { version: diff.data.from }) : t('panel.againstStart')}
        foldedExtra={<AuthorModel version={version} />}
      />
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
        <span className="max-sm:hidden">
          v{version.version} · {filesLabel(version.files.length)} · <span className="text-done">+{version.additions}</span> <span className="text-danger">−{version.deletions}</span>
        </span>
      )}
    </span>
  );
}

interface VersionActions {
  mergeable: boolean;
  accepting: boolean;
  merging: boolean;
  accept: () => void;
  commit: () => void;
  revise: () => void;
}

function useVersionActions(review: ResultReview, version: ResultVersion, onRevise: () => void): VersionActions {
  const accept = useAcceptResult();
  const merge = useMergeResult();
  const target = { reviewId: review.id, version: version.version };
  const fail = (title: string) => (err: unknown) => toast.error(title, { description: errorMessage(err) });
  return {
    mergeable: canMergeResult(review),
    accepting: accept.isPending,
    merging: merge.isPending,
    accept: () => accept.mutate(target, { onError: fail(t('panel.acceptFailed')) }),
    commit: () => merge.mutate(target, { onSuccess: (r) => toast.success(r.merge?.pushed ? t('panel.pushed') : t('panel.committed')), onError: fail(t('panel.mergeFailed')) }),
    revise: onRevise,
  };
}

interface ActionButtonsProps {
  review: ResultReview;
  actions: VersionActions;
}

function AcceptButton({ actions }: { actions: VersionActions }) {
  return (
    <Button variant="primary" size="sm" icon={<Check className="size-4" />} loading={actions.accepting} onClick={actions.accept}>
      {t('panel.accept')}
    </Button>
  );
}

function ReviseButton({ actions }: { actions: VersionActions }) {
  return (
    <Button variant="outline" size="sm" icon={<PencilLine className="size-4" />} onClick={actions.revise}>
      {t('panel.revise')}
    </Button>
  );
}

function CommitButton({ actions }: { actions: VersionActions }) {
  const afterAcceptId = useId();
  const { mergeable } = actions;
  return (
    <>
      <Button
        variant={mergeable ? 'primary' : 'outline'}
        size="sm"
        icon={<GitPullRequest className="size-4" />}
        disabled={!mergeable}
        title={mergeable ? undefined : t('panel.afterAccept')}
        aria-describedby={mergeable ? undefined : afterAcceptId}
        loading={actions.merging}
        onClick={actions.commit}
      >
        {t('panel.commitPr')}
      </Button>
      {!mergeable && (
        <span id={afterAcceptId} className="sr-only">
          {t('panel.afterAccept')}
        </span>
      )}
    </>
  );
}

function AllActions({ review, actions }: ActionButtonsProps) {
  return (
    <div className="flex flex-wrap items-center gap-2">
      <ReviseButton actions={actions} />
      {review.canAccept && <CommitButton actions={actions} />}
      {review.canAccept && review.status === 'pending' && <AcceptButton actions={actions} />}
    </div>
  );
}

function MainActionAndMenu({ review, actions }: ActionButtonsProps) {
  const main = !review.canAccept ? null : review.status === 'pending' ? <AcceptButton actions={actions} /> : actions.mergeable ? <CommitButton actions={actions} /> : null;
  if (!main) return <AllActions review={review} actions={actions} />;
  const commitLater: MenuItem = {
    icon: <GitPullRequest />,
    label: (
      <>
        {t('panel.commitPr')}
        <span className="block text-xs text-muted">{t('panel.afterAccept')}</span>
      </>
    ),
    disabled: true,
    onSelect: actions.commit,
  };
  const items: MenuItem[] = [{ icon: <PencilLine />, label: t('panel.revise'), onSelect: actions.revise }, ...(actions.mergeable ? [] : [commitLater])];
  return (
    <div className="flex items-center gap-2">
      {main}
      <Menu
        align="end"
        items={items}
        trigger={(p) => (
          <Button {...p} variant="outline" size="icon-sm" aria-label={t('panel.more')} title={t('panel.more')}>
            <MoreHorizontal className="size-4" />
          </Button>
        )}
      />
    </div>
  );
}

function DecisionBar({ review, version, onRevise, onShowLatest }: { review: ResultReview; version: ResultVersion; onRevise: () => void; onShowLatest: () => void }) {
  const actions = useVersionActions(review, version, onRevise);
  const phone = usePhone();
  if (review.merge) return <MergedLine merge={review.merge} />;
  const latest = version.version === review.latestVersion;
  const badgeOnly = latest && review.status === 'pending';
  const Actions = phone ? MainActionAndMenu : AllActions;

  return (
    <div className="space-y-1.5">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 max-sm:gap-x-2">
        <div className={cn('min-w-0 flex-1 text-sm', badgeOnly ? 'max-sm:min-w-max max-sm:basis-auto' : 'max-sm:basis-full')} role="status">
          <DecisionState review={review} version={version} onShowLatest={onShowLatest} />
        </div>
        {latest && review.canDecide && review.status !== 'revising' && <Actions review={review} actions={actions} />}
      </div>
      {!review.canDecide && latest && <p className="text-xs text-muted">{t('panel.humanDecides')}</p>}
      {review.canDecide && !review.canAccept && latest && <p className="text-xs text-muted">{t('panel.starterAccepts')}</p>}
    </div>
  );
}
