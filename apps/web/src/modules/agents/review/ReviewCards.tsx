import { Link } from '@tanstack/react-router';
import { ArrowUpRight, GitCompare } from 'lucide-react';
import type { ResultReview } from '@hive/contracts';
import type { AgentReplySlotProps, WorkflowRunChangesSlotProps } from '@/shell';
import { Badge } from '@/ui';
import { useReviewRealtime, useRunReview, useRunReviewBatched } from './api';
import { filesLabel } from './diff-rows';
import { REVIEW_STATUS_LABEL, REVIEW_STATUS_TONE } from './ResultReviewPanel';
import { reviewMessages } from './messages';

const { t } = reviewMessages;

export function reviewRunId(review: ResultReview): string | null {
  return review.revisionRunId ?? review.versions.at(-1)?.runId ?? null;
}

function Summary({ review }: { review: ResultReview }) {
  const latest = review.versions.at(-1);
  if (!latest) return null;
  return (
    <span className="min-w-0 flex-1 truncate">
      {t('card.result', { version: latest.version })} {filesLabel(latest.files.length)} · <span className="text-done">+{latest.additions}</span>{' '}
      <span className="text-danger">−{latest.deletions}</span>
    </span>
  );
}

export function ChatReviewCard({ runId }: Pick<AgentReplySlotProps, 'runId'> & Partial<AgentReplySlotProps>) {
  const review = useRunReviewBatched(runId ?? null).data ?? null;
  if (!runId || !review) return null;
  const target = reviewRunId(review);
  return (
    <div className="card-quiet mt-1 flex max-w-2xl flex-wrap items-center gap-2 px-3 py-1.5 text-xs" data-testid="chat-review-card">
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

export function WorkflowRunChanges({ agentRunId }: WorkflowRunChangesSlotProps) {
  const review = useRunReviewBatched(agentRunId);
  if (review.isPending) return null;
  return review.data ? <ChatReviewCard runId={agentRunId} /> : <p className="text-sm text-muted">{t('card.unreadable')}</p>;
}

export function useRunPageReview(runId: string, enabled = true): ResultReview | null {
  return useRunReview(runId, enabled).data ?? null;
}

export function ReviewRealtime() {
  useReviewRealtime();
  return null;
}
