import { useEffect, useId, useState } from 'react';
import { Link } from '@tanstack/react-router';
import { Check, ExternalLink, GitBranch, GitCompare, GitPullRequest, PencilLine } from 'lucide-react';
import { canMergeResult, type DiffComment, type ResultReview, type ResultReviewStatus, type ResultVersion } from '@hive/contracts';
import { lazyRecord, useSession } from '@/shell';
import { Badge, Button, cn, Spinner, Tabs, toast, type BadgeTone } from '@/ui';
import { relativeTime } from '../format';
import { useAcceptResult, useMergeResult, useReviewDiff } from './api';
import { useDiffComments, useSendReviewComments, type CommentScope } from './comments-api';
import { filesLabel } from './diff-rows';
import { AgentComposer, CommentableDiff, DiffFileList, EarlierComments } from './DiffComments';
import type { DiffMode } from './ResultDiffView';
import { reviewMessages } from './messages';
import { VersionModels } from './CodeReview';

const { t, rich } = reviewMessages;

/**
 * PLQ-429. The review of an agent's result on the run page: versions (v1, v2 …), the diff of the
 * chosen version against the base or against the previous version, and the person's decision on
 * the latest version: "Accept this version", "Revise" (feedback → the agent's next turn on the
 * caller's limit) and, only after acceptance, "Create commit and PR". PLQ-431: line comments in the
 * diff become tokens of the "Revise" composer and go to the agent with its text.
 */

/** the review status in the active language (the web translation of `RESULT_REVIEW_STATUS_LABELS`) */
export const REVIEW_STATUS_LABEL: Readonly<Record<ResultReviewStatus, string>> = lazyRecord(['pending', 'revising', 'accepted', 'merged'], (s) => t(`status.${s}`));

export const REVIEW_STATUS_TONE = {
  pending: 'waiting',
  revising: 'info',
  accepted: 'success',
  merged: 'success',
} as const satisfies Record<ResultReviewStatus, BadgeTone>;

const MODE_KEY = 'hive.agents.reviewDiffMode';

function initialMode(): DiffMode {
  try {
    return localStorage.getItem(MODE_KEY) === 'split' ? 'split' : 'unified';
  } catch {
    return 'unified';
  }
}

function useWide(query = '(min-width: 768px)'): boolean {
  const [wide, setWide] = useState(() => (typeof window !== 'undefined' && typeof window.matchMedia === 'function' ? window.matchMedia(query).matches : true));
  useEffect(() => {
    if (typeof window.matchMedia !== 'function') return;
    const mq = window.matchMedia(query);
    const on = () => setWide(mq.matches);
    mq.addEventListener('change', on);
    return () => mq.removeEventListener('change', on);
  }, [query]);
  return wide;
}

const shortSha = (sha: string) => sha.slice(0, 7);
const personName = (p: { name: string | null } | null) => p?.name ?? t('someone');

export function ResultReviewPanel({ review, className }: { review: ResultReview; className?: string }) {
  const [selected, setSelected] = useState(review.latestVersion);
  const [compare, setCompare] = useState(false);
  const [mode, setMode] = useState<DiffMode>(initialMode);
  const [composing, setComposing] = useState(false);
  const wide = useWide();
  const headingId = useId();
  const { user } = useSession();
  const scope: CommentScope = { kind: 'review', reviewId: review.id };
  const comments = useDiffComments(scope).data ?? [];
  const drafts = comments.filter((c) => c.state === 'draft' && c.author.id === user.id);

  // a new version arrives (the agent finished a "Revise" turn): show it
  useEffect(() => setSelected(review.latestVersion), [review.latestVersion]);

  const version = review.versions.find((v) => v.version === selected) ?? review.versions.at(-1);
  if (!version) return null;
  const against = compare && version.version > 1 ? version.version - 1 : null;
  const changeMode = (m: DiffMode) => {
    setMode(m);
    try {
      localStorage.setItem(MODE_KEY, m);
    } catch {
      /* per-viewer convenience only */
    }
  };

  return (
    <section aria-labelledby={headingId} className={cn('space-y-3', className)} data-testid="result-review">
      <div className="flex flex-wrap items-center gap-2">
        <GitCompare className="size-4 text-muted" aria-hidden />
        <h3 id={headingId} className="text-base font-semibold">
          {t('panel.title')}
        </h3>
        <Badge tone={REVIEW_STATUS_TONE[review.status]}>{REVIEW_STATUS_LABEL[review.status]}</Badge>
        {review.branch && (
          <Badge className="font-mono">
            <GitBranch aria-hidden />
            {review.branch}
          </Badge>
        )}
      </div>

      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <Tabs<string>
          variant="pill"
          items={review.versions.map((v) => ({
            id: String(v.version),
            label: `v${v.version}`,
            ...(v.status === 'accepted' ? { badge: <Check className="size-3.5 text-success" aria-label={t('panel.accepted')} /> } : {}),
          }))}
          value={String(version.version)}
          onChange={(id) => setSelected(Number(id))}
        />
        {version.version > 1 && (
          <label className="flex min-h-control-sm cursor-pointer items-center gap-2 text-sm text-muted pointer-coarse:min-h-control-md">
            <input type="checkbox" className="size-4 accent-accent" checked={compare} onChange={(e) => setCompare(e.target.checked)} />
            {t('panel.compare', { version: version.version - 1 })}
          </label>
        )}
        {wide && (
          <Tabs<DiffMode>
            variant="pill"
            className="ml-auto"
            items={[
              { id: 'unified', label: t('panel.unified') },
              { id: 'split', label: t('panel.split') },
            ]}
            value={mode}
            onChange={changeMode}
          />
        )}
      </div>

      {/* PLQ-542 (D28, D52): which model wrote this version and which ones reviewed it */}
      <VersionModels version={version} />

      <DecisionBar review={review} version={version} drafts={drafts} composing={composing || drafts.length > 0} onCompose={setComposing} onShowLatest={() => setSelected(review.latestVersion)} />

      {version.feedback && (
        <figure className="rounded-lg border border-border bg-surface px-3 py-2 text-sm">
          <figcaption className="text-xs text-muted">{t('panel.feedbackFrom', { version: version.version, name: personName(version.feedbackBy) })}</figcaption>
          <blockquote className="mt-1 line-clamp-6 whitespace-pre-wrap">{version.feedback}</blockquote>
        </figure>
      )}

      <EarlierComments comments={comments.filter((c) => c.version !== null && c.version < version.version)} scope={scope} />

      <VersionDiff
        review={review}
        version={version}
        against={against}
        mode={wide ? mode : 'unified'}
        comments={comments.filter((c) => c.version === version.version)}
        onDrafted={() => setComposing(true)}
      />
    </section>
  );
}

function commentsReadOnly(review: ResultReview, against: number | null): string | null {
  if (review.merge) return t('panel.mergedNoComments');
  if (!review.canDecide) return t('panel.humanComments');
  if (against !== null) return t('panel.compareOff');
  return null;
}

function VersionDiff({
  review,
  version,
  against,
  mode,
  comments,
  onDrafted,
}: {
  review: ResultReview;
  version: ResultVersion;
  against: number | null;
  mode: DiffMode;
  comments: DiffComment[];
  onDrafted: () => void;
}) {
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
        {(diff.error as Error | null)?.message ?? t('loadFailed')}
      </p>
    );
  return (
    <div className="grid gap-3 lg:grid-cols-[minmax(12rem,16rem)_minmax(0,1fr)]">
      <DiffFileList files={diff.data.files} truncated={diff.data.truncated} note={diff.data.from !== null ? t('panel.againstVersion', { version: diff.data.from }) : t('panel.againstStart')} />
      <CommentableDiff
        files={diff.data.files}
        mode={mode}
        scope={{ kind: 'review', reviewId: review.id }}
        version={version.version}
        comments={against === null ? comments : []}
        readOnly={commentsReadOnly(review, against)}
        onDrafted={onDrafted}
      />
    </div>
  );
}

function DecisionBar({
  review,
  version,
  drafts,
  composing,
  onCompose,
  onShowLatest,
}: {
  review: ResultReview;
  version: ResultVersion;
  drafts: DiffComment[];
  composing: boolean;
  onCompose: (open: boolean) => void;
  onShowLatest: () => void;
}) {
  const accept = useAcceptResult();
  const revise = useSendReviewComments(review.id);
  const merge = useMergeResult();
  const [requestId, setRequestId] = useState(() => crypto.randomUUID());
  const feedbackId = useId();
  const latest = version.version === review.latestVersion;
  const mergeable = canMergeResult(review);
  const fail = (title: string) => (err: unknown) => toast.error(title, { description: (err as Error).message });

  if (review.merge) {
    const m = review.merge;
    return (
      <div role="status" className="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-surface px-3 py-2 text-sm">
        <Badge tone="success">{t('saved')}</Badge>
        <span className="min-w-0 flex-1">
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
          <a
            href={m.pullRequestUrl}
            target="_blank"
            rel="noreferrer"
            className="inline-flex h-control-sm items-center gap-1.5 rounded-lg border border-border px-3 text-sm font-medium hover:bg-surface-2 pointer-coarse:h-control-md"
          >
            <ExternalLink className="size-3.5" aria-hidden /> {t('panel.openPr')}
          </a>
        )}
      </div>
    );
  }

  return (
    <div className="space-y-2 rounded-lg border border-border bg-surface px-3 py-2.5">
      <p className="text-sm" role="status">
        {!latest ? (
          <>
            {t('panel.viewing', { version: version.version, latest: review.latestVersion })}{' '}
            <button type="button" onClick={onShowLatest} className="font-medium text-link underline-offset-2 hover:underline">
              {t('panel.showLatest', { version: review.latestVersion })}
            </button>
          </>
        ) : review.status === 'revising' ? (
          <span className="inline-flex items-center gap-2">
            <Spinner className="size-4" /> {t('panel.revising', { version: version.version })}
            {review.revisionRunId && (
              <Link to="/agents/runs/$runId" params={{ runId: review.revisionRunId }} className="font-medium text-link underline-offset-2 hover:underline">
                {t('panel.revisionRun')}
              </Link>
            )}
          </span>
        ) : review.status === 'accepted' ? (
          <>
            {rich('panel.acceptedBy', { name: <span className="font-medium">{personName(review.acceptedBy)}</span> })}
            {review.acceptedAt && <span className="text-muted"> · {relativeTime(review.acceptedAt)}</span>}
          </>
        ) : (
          <>
            v{version.version} · {filesLabel(version.files.length)} · <span className="text-success">+{version.additions}</span> <span className="text-danger">−{version.deletions}</span>
            <span className="text-muted">{t('panel.reviewAndDecide')}</span>
          </>
        )}
      </p>

      {latest && review.canDecide && review.status !== 'revising' && (
        <div className="flex flex-wrap items-center gap-2">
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
          <Button variant="outline" size="sm" icon={<PencilLine className="size-4" />} aria-expanded={composing} aria-controls={feedbackId} onClick={() => onCompose(!composing)}>
            {t('panel.revise')}
          </Button>
          {review.canAccept && (
            <Button
              variant={mergeable ? 'primary' : 'secondary'}
              size="sm"
              icon={<GitPullRequest className="size-4" />}
              disabled={!mergeable}
              aria-describedby={mergeable ? undefined : `${feedbackId}-merge`}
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
            <span id={`${feedbackId}-merge`} className="text-xs text-muted">
              {t('panel.afterAccept')}
            </span>
          )}
        </div>
      )}

      {review.canDecide && composing && review.status !== 'revising' && (
        <div id={feedbackId}>
          <AgentComposer
            drafts={drafts}
            scope={{ kind: 'review', reviewId: review.id }}
            label={t('panel.whatToFix', { version: review.latestVersion })}
            placeholder={t('panel.fixPlaceholder')}
            hint={t('panel.fixHint')}
            sendLabel={t('panel.sendFix')}
            sending={revise.isPending}
            autoFocus={drafts.length === 0}
            onCancel={drafts.length ? undefined : () => onCompose(false)}
            onSend={(feedback, commentIds) =>
              revise
                .mutateAsync({ version: review.latestVersion, feedback, commentIds, requestId })
                .then(() => {
                  onCompose(false);
                  setRequestId(crypto.randomUUID());
                  toast.success(commentIds.length ? t('panel.sentWithComments') : t('panel.sent'));
                })
                .catch((err: unknown) => {
                  fail(t('panel.sendFailed'))(err);
                  throw err;
                })
            }
          />
        </div>
      )}

      {!review.canDecide && latest && <p className="text-xs text-muted">{t('panel.humanDecides')}</p>}
      {review.canDecide && !review.canAccept && latest && <p className="text-xs text-muted">{t('panel.starterAccepts')}</p>}
    </div>
  );
}
