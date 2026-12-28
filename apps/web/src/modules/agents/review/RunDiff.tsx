import type { ResultReview } from '@hive/contracts';
import type { RunDiffSlotProps } from '@/shell';
import { ErrorState, Skeleton } from '@/ui';
import { useReviewDiff, useRunReviewsBatched } from './api';
import { DiffFileList } from './DiffComments';
import { reviewMessages } from './messages';
import { ResultDiffView } from './ResultDiffView';
import { ChatReviewCard, reviewRunId } from './ReviewCards';

const { t } = reviewMessages;

function LatestVersionDiff({ review, version }: { review: ResultReview; version: number }) {
  const diff = useReviewDiff(review.id, version, null);
  if (diff.isPending) return <Skeleton className="h-24" />;
  if (diff.isError) return <ErrorState title={t('loadFailed')} error={diff.error} onRetry={() => void diff.refetch()} />;
  return (
    <div className="space-y-3">
      <div>
        <DiffFileList files={diff.data.files} truncated={diff.data.truncated} note={t('panel.againstStart')} />
      </div>
      <ResultDiffView files={diff.data.files} mode="unified" />
    </div>
  );
}

export function RunDiff({ agentRunIds }: RunDiffSlotProps) {
  const reviews = useRunReviewsBatched(agentRunIds);
  if (reviews.some((r) => r.isPending)) return <Skeleton className="h-24" />;
  const review = reviews.find((r) => r.data?.versions.length)?.data;
  const latest = review?.versions.at(-1);
  if (!review || !latest) return <p className="text-sm text-muted">{t('card.nothing')}</p>;
  return (
    <div className="space-y-3" data-testid="run-diff">
      <ChatReviewCard runId={reviewRunId(review) ?? latest.runId} />
      <LatestVersionDiff review={review} version={latest.version} />
    </div>
  );
}
