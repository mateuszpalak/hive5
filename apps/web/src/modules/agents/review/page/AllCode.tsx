import { ArrowLeft } from 'lucide-react';
import type { ReadingStep, ResultFileDiff, ResultReview, ReviewBrief } from '@hive/contracts';
import { Badge, Button, ErrorState, Skeleton } from '@/ui';
import { useReviewDiff } from '../api';
import { CommentableDiff, PageFileList } from '../DiffComments';
import { fileAnchor, filesLabel } from '../diff-rows';
import { reviewMessages } from '../messages';
import { useDiffMode } from '../use-diff-mode';
import type { ReviewActions } from './KeyChanges';
import { reviewPageMessages } from './page.messages';
import { reviewTalkMessages } from './talk.messages';

const { t } = reviewPageMessages;
const { t: tt } = reviewTalkMessages;

interface Step {
  step: ReadingStep;
  files: ResultFileDiff[];
}

export function orderedSteps(files: readonly ResultFileDiff[], order: ReviewBrief['readingOrder']): Step[] {
  const byPath = new Map(files.map((f) => [f.path, f]));
  const steps = order.map(({ step, paths }) => ({ step, files: paths.flatMap((path) => byPath.get(path) ?? []) })).filter((s) => s.files.length > 0);
  const placed = new Set(steps.flatMap((s) => s.files));
  const rest = files.filter((f) => !placed.has(f));
  return rest.length ? [...steps, { step: 'code', files: rest }] : steps;
}

interface AllCodeProps {
  review: ResultReview;
  brief: ReviewBrief | undefined;
  actions: ReviewActions;
  startAt: string;
  onBack: () => void;
}

export function AllCode({ review, brief, actions, startAt, onBack }: AllCodeProps) {
  const diff = useReviewDiff(review.id, review.latestVersion, null);
  const { mode, picker } = useDiffMode();
  const showStart = (node: HTMLElement | null) => {
    if (node && startAt) document.getElementById(fileAnchor(startAt))?.scrollIntoView({ block: 'start' });
  };
  const steps = diff.data ? orderedSteps(diff.data.files, brief?.readingOrder ?? []) : [];
  const keyPaths = new Set(brief?.keyChanges.map((k) => k.file.path));
  const comments = actions.comments.filter((c) => c.version === review.latestVersion);
  return (
    <section aria-label={t('code.title')} className="space-y-3">
      <div className="flex flex-wrap items-center gap-3">
        <Button size="sm" variant="outline" icon={<ArrowLeft className="size-4" />} onClick={onBack}>
          {t('code.back')}
        </Button>
        {picker && <span className="ml-auto">{picker}</span>}
      </div>
      <p className="text-sm text-muted">{tt('order.hint')}</p>
      {diff.isPending && <Skeleton className="h-64" />}
      {diff.isError && <ErrorState title={reviewMessages.t('loadFailed')} error={diff.error} onRetry={() => void diff.refetch()} />}
      {diff.data && (
        <div ref={showStart} className="grid gap-4 lg:grid-cols-[minmax(12rem,17rem)_minmax(0,1fr)]">
          <PageFileList files={steps.flatMap((s) => s.files)} truncated={diff.data.truncated} note={reviewMessages.t('panel.againstStart')} />
          <ol className="min-w-0 space-y-6">
            {steps.map(({ step, files }, i) => {
              const paths = new Set(files.map((f) => f.path));
              const onStep = (x: { path: string }) => paths.has(x.path);
              return (
                <li key={`${step}${i}`} className="space-y-2" data-testid="reading-step">
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="text-base font-semibold">
                      {i + 1}. {tt(`step.${step}`)}
                    </h2>
                    <span className="text-sm text-muted">{filesLabel(files.length)}</span>
                    {files.some((f) => keyPaths.has(f.path)) && <Badge tone="warning">{tt('order.key')}</Badge>}
                  </div>
                  <CommentableDiff
                    quiet
                    files={files}
                    mode={mode}
                    scope={actions.scope}
                    version={review.latestVersion}
                    comments={comments.filter(onStep)}
                    readOnly={actions.readOnly}
                    talk={{ ...actions.talk, questions: actions.talk.questions.filter(onStep) }}
                  />
                </li>
              );
            })}
          </ol>
        </div>
      )}
    </section>
  );
}
