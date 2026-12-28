import { useState } from 'react';
import { CheckCircle2, RotateCcw, SearchCheck } from 'lucide-react';
import type { Id } from '@hive/contracts';
import { useSession } from '@/shell';
import { Badge, Button, Textarea, toast } from '@/ui';
import { useReviewStep } from '../api';
import { STEP_STATUS_META } from '../meta';
import { workflowsMessages } from '../messages';
import type { RunDetail, RunStep } from '../types';
import { runPageMessages } from './run-page.messages';
import { errorMessage } from '@hive/contracts';

const { t: tr } = workflowsMessages;

export function ReviewBox({ runId, nodeId, step, run }: { runId: Id; nodeId: string; step: RunStep; run: RunDetail['run'] }) {
  const { user, hasRole } = useSession();
  const review = useReviewStep(runId);
  const [comment, setComment] = useState('');
  const [rejecting, setRejecting] = useState(false);
  const mayDecide = hasRole('admin') || (run.startedBy.kind === 'user' && run.startedBy.id === user.id);
  const submit = async (decision: 'accept' | 'retry' | 'reject') => {
    try {
      await review.mutateAsync({ nodeId, decision, ...(comment.trim() ? { comment: comment.trim() } : {}) });
      toast.success(decision === 'accept' ? tr('markedAsDone') : decision === 'retry' ? tr('retryingTheStep') : tr('stepRejected'));
      setComment('');
      setRejecting(false);
    } catch (err) {
      toast.error(tr('couldNotSaveTheDecision'), { description: errorMessage(err) });
    }
  };
  return (
    <section className="card-quiet space-y-3 p-3" data-testid="review-box">
      <div className="flex items-center gap-2">
        <span className="card-quiet-icon" aria-hidden>
          <SearchCheck />
        </span>
        <span className="min-w-0 flex-1 font-medium">{tr('reviewManually2')}</span>
        <Badge tone={STEP_STATUS_META.needs_review.tone}>{STEP_STATUS_META.needs_review.label}</Badge>
      </div>
      {step.review?.reason && <p className="text-sm whitespace-pre-wrap">{step.review.reason}</p>}
      {step.idempotencyKey && (
        <details className="text-xs text-muted">
          <summary className="w-fit cursor-pointer py-1 hover:text-ink">{runPageMessages.t('actionKey')}</summary>
          <code className="font-mono break-all">{step.idempotencyKey}</code>
        </details>
      )}
      {mayDecide ? (
        <div className="space-y-2 border-t border-border-faint pt-3">
          <Textarea aria-label={tr('comment')} rows={2} placeholder={rejecting ? tr('whyReject') : tr('whatWasCheckedOptional')} value={comment} onChange={(e) => setComment(e.target.value)} />
          <div className="flex flex-wrap justify-end gap-2">
            {rejecting ? (
              <>
                <Button size="sm" variant="ghost" onClick={() => setRejecting(false)}>
                  {tr('back')}
                </Button>
                <Button size="sm" variant="danger" disabled={!comment.trim()} loading={review.isPending} onClick={() => void submit('reject')}>
                  {tr('rejectStep')}
                </Button>
              </>
            ) : (
              <>
                <Button size="sm" variant="ghost" onClick={() => setRejecting(true)}>
                  {tr('reject2')}
                </Button>
                <Button size="sm" variant="outline" icon={<RotateCcw className="size-4" />} loading={review.isPending} onClick={() => void submit('retry')}>
                  {tr('retry')}
                </Button>
                <Button size="sm" variant="primary" icon={<CheckCircle2 className="size-4" />} loading={review.isPending} onClick={() => void submit('accept')}>
                  {tr('markAsDone')}
                </Button>
              </>
            )}
          </div>
          <p className="text-xs text-muted">{tr('retryRunsTheStepAgain')}</p>
        </div>
      ) : (
        <p className="text-xs text-muted">{tr('thePersonWhoStartedThe2')}</p>
      )}
    </section>
  );
}
