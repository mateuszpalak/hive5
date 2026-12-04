import { Link } from '@tanstack/react-router';
import { ArrowUpRight, GitCompare } from 'lucide-react';
import type { ResultReview } from '@hive/contracts';
import type { AgentReplySlotProps } from '@/shell';
import { Badge } from '@/ui';
import { useReviewRealtime, useRunReview, useRunReviewBatched } from './api';
import { filesLabel } from './diff-rows';
import { REVIEW_STATUS_LABEL, REVIEW_STATUS_TONE, ResultReviewPanel } from './ResultReviewPanel';
import { reviewMessages } from './messages';

const { t } = reviewMessages;

/** the run page that holds the review: the latest version's run (or the revision being made) */
export function reviewRunId(review: ResultReview): string | null {
  return review.revisionRunId ?? review.versions.at(-1)?.runId ?? null;
}

function Summary({ review }: { review: ResultReview }) {
  const latest = review.versions.at(-1);
  if (!latest) return null;
  return (
    <span className="min-w-0 flex-1 truncate">
      {t('card.result', { version: latest.version })} {filesLabel(latest.files.length)} · <span className="text-success">+{latest.additions}</span>{' '}
      <span className="text-danger">−{latest.deletions}</span>
    </span>
  );
}

/**
 * Under an agent's chat reply (slot `chat.agent-reply`): the result of the turn as one line with its
 * state and "Open review". The decision itself is taken on the run page, next to the diff.
 */
export function ChatReviewCard({ runId }: AgentReplySlotProps) {
  const review = useRunReviewBatched(runId ?? null).data ?? null;
  if (!runId || !review) return null;
  const target = reviewRunId(review);
  return (
    <div className="mt-1 flex max-w-2xl flex-wrap items-center gap-2 rounded-lg border border-border bg-surface px-3 py-1.5 text-xs" data-testid="chat-review-card">
      <GitCompare className="size-4 shrink-0 text-muted" aria-hidden />
      <Summary review={review} />
      <Badge tone={REVIEW_STATUS_TONE[review.status]}>{REVIEW_STATUS_LABEL[review.status]}</Badge>
      {target && (
        <Link
          to="/agents/runs/$runId"
          params={{ runId: target }}
          hash="przeglad"
          className="inline-flex min-h-control-sm items-center gap-1 font-medium text-link underline-offset-2 hover:text-link-hover hover:underline pointer-coarse:min-h-control-md"
        >
          {t('card.open')}
          <ArrowUpRight className="size-3.5" aria-hidden />
        </Link>
      )}
    </div>
  );
}

/** The run page's review: a summary line above the tabs and the panel itself. */
export function useRunPageReview(runId: string, enabled = true): ResultReview | null {
  return useRunReview(runId, enabled).data ?? null;
}

export function RunReviewSummary({ review, onOpen }: { review: ResultReview; onOpen: () => void }) {
  return (
    <div className="flex flex-wrap items-center gap-2 rounded-lg border border-border bg-surface px-3 py-2 text-sm" data-testid="run-review-summary">
      <GitCompare className="size-4 shrink-0 text-muted" aria-hidden />
      <Summary review={review} />
      <Badge tone={REVIEW_STATUS_TONE[review.status]}>{REVIEW_STATUS_LABEL[review.status]}</Badge>
      <button type="button" onClick={onOpen} className="inline-flex min-h-control-sm items-center font-medium text-link underline-offset-2 hover:underline pointer-coarse:min-h-control-md">
        {t('card.review')}
      </button>
    </div>
  );
}

export { ResultReviewPanel };

/** Mounted once by the module: keeps every review on screen in sync with `agent.review.changed`. */
export function ReviewRealtime() {
  useReviewRealtime();
  return null;
}
