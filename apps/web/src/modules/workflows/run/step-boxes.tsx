import { useState, type ReactNode } from 'react';
import { Link } from '@tanstack/react-router';
import { CheckCircle2, ClipboardCheck, ExternalLink, Pencil, RotateCcw } from 'lucide-react';
import type { Id, RunnerHold } from '@hive/contracts';
import { DeviceWaitNotice } from '@/shell';
import { Button, Input, Textarea, toast } from '@/ui';
import { useCompleteHumanTask, useRetryRunnerHold, useSkipReviewer } from '../api';
import { workflowsMessages } from '../messages';
import type { RunStep } from '../types';
import { errorMessage } from '@hive/contracts';

const { t: tr } = workflowsMessages;

export function ManualResultBox({ runId, nodeId, hasArtifact }: { runId: Id; nodeId: string; hasArtifact: boolean }) {
  const complete = useCompleteHumanTask(runId);
  const [open, setOpen] = useState(false);
  const [output, setOutput] = useState('');
  const [comment, setComment] = useState('');
  if (!open) {
    return (
      <div className="card-quiet flex flex-wrap items-center justify-between gap-2 px-3 py-2 text-sm">
        <span className="text-muted">{tr('youCanFillInThe')}</span>
        <Button size="sm" variant="outline" icon={<Pencil className="size-4" />} onClick={() => setOpen(true)}>
          {tr('fillInManually')}
        </Button>
      </div>
    );
  }
  const submit = async () => {
    try {
      await complete.mutateAsync({ nodeId, output, ...(comment.trim() ? { comment: comment.trim() } : {}) });
      toast.success(tr('stepFilledIn'), { description: tr('theRunContinues') });
      setOpen(false);
      setOutput('');
    } catch (err) {
      toast.error(tr('couldNotFillInThe'), { description: errorMessage(err) });
    }
  };
  return (
    <div className="card-quiet space-y-2 p-3">
      <div className="text-sm font-medium">{tr('stepResultMarkdown')}</div>
      <Textarea aria-label={tr('stepResult')} rows={8} value={output} onChange={(e) => setOutput(e.target.value)} placeholder={tr('eGThePrdOr')} />
      {hasArtifact && <p className="text-xs text-muted">{tr('theTextIsSavedAs')}</p>}
      <Input aria-label={tr('comment')} placeholder={tr('commentOptional')} value={comment} onChange={(e) => setComment(e.target.value)} />
      <div className="flex justify-end gap-2">
        <Button size="sm" variant="ghost" onClick={() => setOpen(false)}>
          {tr('cancel')}
        </Button>
        <Button size="sm" variant="primary" icon={<CheckCircle2 className="size-4" />} disabled={!output.trim()} loading={complete.isPending} onClick={() => void submit()}>
          {tr('saveAndContinue')}
        </Button>
      </div>
    </div>
  );
}

export function HumanTaskBox({ runId, nodeId, step, canComplete }: { runId: Id; nodeId: string; step: RunStep; canComplete: boolean }) {
  const complete = useCompleteHumanTask(runId);
  const [comment, setComment] = useState('');
  const output = step.output ?? {};
  const taskNumber = typeof output['taskNumber'] === 'number' ? output['taskNumber'] : null;
  const taskId = typeof output['taskId'] === 'string' ? output['taskId'] : null;
  return (
    <section className="card-quiet space-y-3 p-3">
      <div className="flex items-center gap-2">
        <span className="card-quiet-icon" aria-hidden>
          <ClipboardCheck />
        </span>
        <span className="min-w-0 flex-1 font-medium">{typeof output['title'] === 'string' ? output['title'] : tr('taskForAPerson')}</span>
      </div>
      {taskNumber !== null && taskId ? (
        <Link to="/tasks/$taskId" params={{ taskId }} className="inline-flex items-center gap-1 text-sm text-info hover:underline">
          {tr('taskOnBoard', { number: taskNumber })} <ExternalLink className="size-3.5" />
        </Link>
      ) : (
        <p className="text-sm text-muted">{tr('theStepDidNotCreate')}</p>
      )}
      {canComplete && (
        <div className="space-y-2 border-t border-border-faint pt-3">
          <Input aria-label={tr('comment')} placeholder={tr('commentOptional')} value={comment} onChange={(e) => setComment(e.target.value)} />
          <div className="flex flex-wrap justify-end gap-2">
            <Button
              size="sm"
              variant="outline"
              loading={complete.isPending}
              onClick={() =>
                void complete
                  .mutateAsync({ nodeId, failed: true, ...(comment.trim() ? { comment: comment.trim() } : {}) })
                  .catch((err: Error) => toast.error(tr('error'), { description: err.message }))
              }
            >
              {tr('cannotBeDone')}
            </Button>
            <Button
              size="sm"
              variant="primary"
              icon={<CheckCircle2 className="size-4" />}
              loading={complete.isPending}
              onClick={() =>
                void complete.mutateAsync({ nodeId, ...(comment.trim() ? { comment: comment.trim() } : {}) }).catch((err: Error) => toast.error(tr('error'), { description: err.message }))
              }
            >
              {tr('markAsDone')}
            </Button>
          </div>
        </div>
      )}
    </section>
  );
}

interface BlockedReviewer {
  index: number;
  provider: string;
  model: string | null;
  error?: string | null;
}

export const blockedReviewersOf = (value: unknown): BlockedReviewer[] => value as BlockedReviewer[];

export function BlockedReviewers({ runId, nodeId, reviewers }: { runId: Id; nodeId: string; reviewers: BlockedReviewer[] }) {
  const skip = useSkipReviewer(runId);
  return (
    <ul className="basis-full space-y-1.5">
      {reviewers.map((r) => (
        <li key={r.index} className="flex flex-wrap items-center justify-between gap-2">
          <span className="min-w-0 flex-1 text-muted">
            {tr('blockedReviewer', { n: r.index + 1, model: [r.provider, r.model].filter(Boolean).join(' ') })}
            {r.error ? `: ${r.error}` : ''}
          </span>
          <Button
            size="sm"
            variant="outline"
            loading={skip.isPending}
            onClick={() => skip.mutate({ nodeId, index: r.index }, { onError: (err) => toast.error(tr('skipReviewerFailed'), { description: errorMessage(err) }) })}
          >
            {tr('skipReviewer')}
          </Button>
        </li>
      ))}
    </ul>
  );
}

export function RunnerHoldBox({ runId, nodeId, hold, handoff }: { runId: Id; nodeId: string; hold: RunnerHold; handoff: ReactNode }) {
  const retry = useRetryRunnerHold(runId);
  const text = hold.state === 'waiting' ? tr('runnerHold.waitingShort') : tr(`runnerHold.${hold.reason}`);
  return (
    <DeviceWaitNotice
      state={hold.state}
      deadline={hold.state === 'waiting' ? hold.deadline : null}
      noDevice={hold.state === 'blocked' && hold.reason === 'no_device'}
      data-testid="runner-hold"
      actions={
        <>
          {hold.state === 'blocked' && (
            <Button
              variant="ghost"
              size="sm"
              icon={<RotateCcw className="size-4" />}
              loading={retry.isPending}
              onClick={() =>
                retry.mutate(nodeId, {
                  onSuccess: () => toast.success(tr('runnerHold.retried')),
                  onError: (err) => toast.error(errorMessage(err)),
                })
              }
            >
              {tr('runnerHold.retry')}
            </Button>
          )}
          {handoff}
        </>
      }
    >
      {text}
      {hold.state === 'waiting' && hold.coalesced ? <span className="block text-xs text-muted">{tr('runnerHold.coalesced', { count: hold.coalesced })}</span> : null}
    </DeviceWaitNotice>
  );
}
