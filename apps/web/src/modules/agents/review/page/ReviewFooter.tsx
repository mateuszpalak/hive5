import { useId, useState } from 'react';
import { Check, CornerUpLeft, GitPullRequest } from 'lucide-react';
import { canMergeResult, errorMessage, type DiffComment, type ResultReview, type ReviewBrief } from '@hive/contracts';
import { Button, ConfirmDialog, Dialog, Textarea, toast } from '@/ui';
import { useAcceptResult, useMergeResult } from '../api';
import { useSendReviewComments } from '../comments-api';
import { reviewMessages } from '../messages';
import { reviewPageMessages } from './page.messages';

const { t } = reviewPageMessages;
const { t: tr } = reviewMessages;

const failed = (title: string) => (err: unknown) => toast.error(title, { description: errorMessage(err) });

function SendBackDialog({ review, drafts, open, onClose }: { review: ResultReview; drafts: readonly DiffComment[]; open: boolean; onClose: () => void }) {
  const [text, setText] = useState('');
  const [requestId, setRequestId] = useState(() => crypto.randomUUID());
  const send = useSendReviewComments(review.id);
  const id = useId();
  const ready = text.trim().length > 0 || drafts.length > 0;
  const submit = () =>
    send.mutate(
      { version: review.latestVersion, feedback: text.trim(), commentIds: drafts.map((c) => c.id), requestId },
      {
        onSuccess: () => {
          setText('');
          setRequestId(crypto.randomUUID());
          onClose();
        },
        onError: failed(t('send.failed')),
      },
    );
  return (
    <Dialog
      open={open}
      onClose={onClose}
      title={t('send.title')}
      description={t('send.hint')}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {tr('cancel')}
          </Button>
          <Button variant="primary" disabled={!ready} loading={send.isPending} onClick={submit}>
            {t('send.go')}
          </Button>
        </>
      }
    >
      <div className="space-y-2">
        {drafts.length > 0 && <p className="text-sm text-muted">{t('send.comments', { count: drafts.length })}</p>}
        <label htmlFor={id} className="block text-sm font-medium">
          {t('send.label')}
        </label>
        <Textarea id={id} rows={4} maxLength={10_000} value={text} onChange={(e) => setText(e.target.value)} />
      </div>
    </Dialog>
  );
}

function AcceptAction({ review, brief }: { review: ResultReview; brief: ReviewBrief | undefined }) {
  const [asking, setAsking] = useState(false);
  const accept = useAcceptResult();
  const unchecked = brief?.keyChanges.filter((k) => !k.checked).length ?? 0;
  const send = () => accept.mutate({ reviewId: review.id, version: review.latestVersion }, { onError: failed(tr('panel.acceptFailed')), onSettled: () => setAsking(false) });
  const reasons = [unchecked > 0 && t('confirm.keys', { count: unchecked }), brief?.truncated && t('confirm.truncated')].filter(Boolean);
  return (
    <>
      <Button variant="primary" icon={<Check className="size-4" />} disabled={!brief} loading={accept.isPending && !asking} onClick={() => (reasons.length ? setAsking(true) : send())}>
        {t('foot.accept')}
      </Button>
      <ConfirmDialog
        open={asking}
        onClose={() => setAsking(false)}
        onConfirm={send}
        title={t('confirm.title')}
        description={reasons.join(' ')}
        confirmLabel={t('confirm.accept')}
        loading={accept.isPending}
      />
    </>
  );
}

function SaveAction({ review }: { review: ResultReview }) {
  const merge = useMergeResult();
  const save = () =>
    merge.mutate(
      { reviewId: review.id, version: review.latestVersion },
      { onSuccess: (r) => toast.success(r.merge?.pushed ? tr('panel.pushed') : tr('panel.committed')), onError: failed(tr('panel.mergeFailed')) },
    );
  return (
    <Button variant="primary" icon={<GitPullRequest className="size-4" />} loading={merge.isPending} onClick={save}>
      {tr('panel.commitPr')}
    </Button>
  );
}

export function ReviewFooter({ review, brief, drafts, inWorkflow }: { review: ResultReview; brief: ReviewBrief | undefined; drafts: readonly DiffComment[]; inWorkflow: boolean }) {
  const [sending, setSending] = useState(false);
  if (inWorkflow || !review.canDecide || review.status === 'revising' || review.status === 'merged') return null;
  const keys = brief?.keyChanges ?? [];
  return (
    <div className="shrink-0 border-t border-line bg-bg px-4 py-3 sm:px-6" data-testid="review-footer">
      <div className="mx-auto flex w-full max-w-5xl flex-wrap items-center gap-2">
        {keys.length > 0 && <p className="text-sm text-muted max-sm:basis-full">{t('foot.keys', { done: keys.filter((k) => k.checked).length, count: keys.length })}</p>}
        <div className="flex flex-wrap items-center gap-2 sm:ml-auto">
          <Button variant="outline" icon={<CornerUpLeft className="size-4" />} onClick={() => setSending(true)}>
            {drafts.length > 0 ? t('foot.sendBackCount', { count: drafts.length }) : t('foot.sendBack')}
          </Button>
          {review.canAccept && review.status === 'pending' && <AcceptAction review={review} brief={brief} />}
          {canMergeResult(review) && <SaveAction review={review} />}
        </div>
      </div>
      <SendBackDialog review={review} drafts={drafts} open={sending} onClose={() => setSending(false)} />
    </div>
  );
}
