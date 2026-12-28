import { useState } from 'react';
import { CircleAlert } from 'lucide-react';
import { errorMessage, MERGE_METHODS, type MergeMethod, type PullRequestDetails, type RunPullRequest } from '@hive/contracts';
import { Button, Dialog, Field, Select, toast } from '@/ui';
import { useMergePullRequest } from './api';
import { pullRequestMessages } from './messages';

const { t } = pullRequestMessages;

const methodOf = (value: string): MergeMethod | undefined => MERGE_METHODS.find((m) => m === value);

interface MergeDialogProps {
  pr: RunPullRequest;
  details: PullRequestDetails;
  onClose: () => void;
}

export function MergeDialog({ pr, details, onClose }: MergeDialogProps) {
  const merge = useMergePullRequest(pr);
  const [method, setMethod] = useState<MergeMethod | undefined>(details.methods[0]);
  const [completeStep, setCompleteStep] = useState(false);
  const { completes } = pr;
  const count = (state: 'failure' | 'pending') => details.checks?.filter((c) => c.state === state).length ?? 0;
  const failed = count('failure');
  const pending = count('pending');
  const submit = () => {
    if (!method) return;
    merge.mutate(
      { headSha: details.headSha, method, ...(completes && completeStep ? { completeNodeId: completes.nodeId } : {}) },
      {
        onSuccess: ({ stepCompleted }) => {
          toast.success(t('merged'), completeStep && !stepCompleted ? { description: t('stepNotCompleted') } : {});
          onClose();
        },
      },
    );
  };
  return (
    <Dialog
      open
      onClose={onClose}
      persistent={merge.isPending}
      title={t('mergeTitle', { repo: pr.repo, number: pr.number })}
      size="form"
      footer={
        merge.isError ? (
          <Button variant="secondary" onClick={onClose}>
            {t('close')}
          </Button>
        ) : (
          <>
            <Button variant="ghost" disabled={merge.isPending} onClick={onClose}>
              {t('cancel')}
            </Button>
            <Button variant="primary" disabled={!method} loading={merge.isPending} onClick={submit}>
              {t('confirm')}
            </Button>
          </>
        )
      }
    >
      <div className="space-y-4 text-sm">
        <div className="space-y-1">
          <p>{t('mergeCommit', { base: details.baseRef })}</p>
          <p className="font-mono text-xs break-all" data-testid="merge-head-sha">
            {details.headSha}
          </p>
          <p className="text-muted">{t('mergeOnlyThis')}</p>
        </div>
        {(failed > 0 || pending > 0) && (
          <p className="flex items-start gap-2">
            <CircleAlert aria-hidden className="mt-0.5 size-4 shrink-0 text-muted" />
            <span>{[...(failed ? [t('failedChecks', { count: failed })] : []), ...(pending ? [t('pendingChecks', { count: pending })] : [])].join(' ')}</span>
          </p>
        )}
        <Field label={t('method')}>
          {(p) => (
            <Select {...p} value={method} disabled={merge.isPending} onChange={(e) => setMethod(methodOf(e.target.value))}>
              {details.methods.map((m) => (
                <option key={m} value={m}>
                  {t(`method.${m}`)}
                </option>
              ))}
            </Select>
          )}
        </Field>
        <p className="text-muted">{details.githubAccount ? t('asAccount', { account: details.githubAccount }) : t('asApp')}</p>
        {completes && (
          <label className="flex min-h-control-md items-start gap-2 pointer-coarse:min-h-touch">
            <input type="checkbox" className="mt-0.5 size-4 shrink-0 accent-accent" disabled={merge.isPending} checked={completeStep} onChange={(e) => setCompleteStep(e.target.checked)} />
            <span>
              {t('completeStep', { step: completes.label })}
              <span className="block text-muted">{t('completeStepHelp')}</span>
            </span>
          </label>
        )}
        {merge.isError && (
          <p role="alert" className="flex items-start gap-2">
            <CircleAlert aria-hidden className="mt-0.5 size-4 shrink-0 text-danger" />
            <span className="min-w-0 break-words">{errorMessage(merge.error)}</span>
          </p>
        )}
      </div>
    </Dialog>
  );
}
