import { useState } from 'react';
import { Link } from '@tanstack/react-router';
import { ExternalLink } from 'lucide-react';
import { errorMessage, type PrFix, type PrFixAttempt, type PrFixFeedback, type PrFixFeedbackState, type PrFixState } from '@hive/contracts';
import { type RunPanelSlotProps, type TaskSlotProps } from '@/shell';
import { Badge, Button, cn, Dialog, Field, Textarea, toast, type BadgeTone } from '@/ui';
import { useClosePrFix, usePrFixes } from './api';
import { prFixMessages } from './pr-fix.messages';

const STATE_TONE: Readonly<Record<PrFixState, BadgeTone>> = {
  waiting: 'info',
  fixing: 'working',
  checking: 'info',
  green: 'success',
  needs_person: 'waiting',
  stopped: 'neutral',
  closed: 'neutral',
};

const FEEDBACK_TONE: Readonly<Record<PrFixFeedbackState, BadgeTone>> = {
  open: 'warning',
  working: 'working',
  fixed: 'success',
  dismissed: 'neutral',
  needs_person: 'warning',
};

const LINK =
  'inline-flex min-h-control-sm items-center gap-1 rounded-sm text-small font-medium text-link hover:text-link-hover hover:underline focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none pointer-coarse:min-h-11';

export function PrFixCard({ fix }: { fix: PrFix }) {
  const { t } = prFixMessages.useT();
  const [closing, setClosing] = useState(false);
  const waitsForOther = fix.state === 'needs_person' && !fix.payer.isViewer;
  return (
    <section aria-label={t('title')} className="min-w-0 space-y-2 text-sm" data-testid="pr-fix">
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <a href={fix.url} target="_blank" rel="noreferrer" className="min-w-0 font-medium break-all text-ink hover:underline">
          {t('pull', { repo: fix.repo, number: fix.number })}
        </a>
        <Badge tone={waitsForOther ? 'warning' : STATE_TONE[fix.state]}>{waitsForOther ? t('state.needs_payer', { name: fix.payer.name }) : t(`state.${fix.state}`)}</Badge>
        <span className="text-small text-muted tabular-nums">{fix.attemptsUsed ? t('attempts', { used: fix.attemptsUsed, max: fix.maxAttempts }) : t('noAttempts', { max: fix.maxAttempts })}</span>
        {fix.canClose && (
          <Button size="sm" variant="ghost" className="ml-auto" onClick={() => setClosing(true)}>
            {fix.state === 'needs_person' ? t('close') : t('stop')}
          </Button>
        )}
      </div>
      {fix.reason && <p className="text-muted">{fix.reason}</p>}
      {fix.feedback.length > 0 && (
        <ul role="list" className="space-y-1.5">
          {fix.feedback.map((f) => (
            <FeedbackLine key={f.id} feedback={f} />
          ))}
        </ul>
      )}
      {fix.attempts.length > 0 && (
        <ul role="list" className="space-y-0.5">
          {fix.attempts.map((a) => (
            <AttemptLine key={a.number} attempt={a} />
          ))}
        </ul>
      )}
      <p className="text-small text-subtle">{t('paidBy', { name: fix.payer.name })}</p>
      {closing && <CloseDialog fix={fix} onClose={() => setClosing(false)} />}
    </section>
  );
}

function FeedbackLine({ feedback: f }: { feedback: PrFixFeedback }) {
  const { t } = prFixMessages.useT();
  const text = `${t(`kind.${f.kind}`)}${f.label ? `: ${f.label}` : ''}`;
  return (
    <li className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5">
      <Badge tone={FEEDBACK_TONE[f.state]}>{t(`feedback.${f.state}`)}</Badge>
      {f.url ? (
        <a href={f.url} target="_blank" rel="noreferrer" className="min-w-0 break-words hover:underline">
          {text}
        </a>
      ) : (
        <span className="min-w-0 break-words">{text}</span>
      )}
      {f.reason && <span className="w-full min-w-0 text-small break-words text-muted">{f.reason}</span>}
    </li>
  );
}

function AttemptLine({ attempt: a }: { attempt: PrFixAttempt }) {
  const { t } = prFixMessages.useT();
  return (
    <li className="flex min-w-0 flex-wrap items-center gap-x-3">
      <span className="text-muted tabular-nums">{t(`attempt.${a.state}`, { number: a.number })}</span>
      {a.runId && (
        <Link to="/agents/runs/$runId" params={{ runId: a.runId }} className={LINK} aria-label={t('runOf', { number: a.number })}>
          {t('run')}
        </Link>
      )}
      {a.diffUrl && (
        <a href={a.diffUrl} target="_blank" rel="noreferrer" className={LINK} aria-label={t('diffOf', { number: a.number })}>
          {t('diff')}
          <ExternalLink className="size-3" aria-hidden />
        </a>
      )}
    </li>
  );
}

function CloseDialog({ fix, onClose }: { fix: PrFix; onClose: () => void }) {
  const { t } = prFixMessages.useT();
  const [reason, setReason] = useState('');
  const close = useClosePrFix();
  const submit = () =>
    close.mutate(
      { id: fix.id, reason: reason.trim() },
      {
        onSuccess: () => {
          toast.success(t('closed'));
          onClose();
        },
        onError: (err) => toast.error(t('closeFailed'), { description: errorMessage(err) }),
      },
    );
  return (
    <Dialog
      open
      onClose={onClose}
      title={t('closeTitle')}
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t('cancel')}
          </Button>
          <Button variant="primary" loading={close.isPending} onClick={submit}>
            {t('close')}
          </Button>
        </>
      }
    >
      <div className="space-y-3">
        <p className="text-sm text-muted">{t('closeBody')}</p>
        <Field label={t('closeReason')}>{(p) => <Textarea {...p} rows={2} maxLength={500} value={reason} onChange={(e) => setReason(e.target.value)} />}</Field>
      </div>
    </Dialog>
  );
}

export function TaskPrFixes({ taskId }: TaskSlotProps) {
  const { t } = prFixMessages.useT();
  const fixes = usePrFixes({ taskId }).data ?? [];
  if (!fixes.length) return null;
  return (
    <div className="space-y-3 border-t border-line pt-3">
      <h3 className="text-xs font-medium text-subtle">{t('title')}</h3>
      {fixes.map((fix) => (
        <PrFixCard key={fix.id} fix={fix} />
      ))}
    </div>
  );
}

export function RunPrFixes({ className, ...of }: RunPanelSlotProps) {
  const fixes = usePrFixes(of).data ?? [];
  if (!fixes.length) return null;
  return (
    <div className="shrink-0 border-b border-line py-3">
      <div className={cn('space-y-3', className)}>
        {fixes.map((fix) => (
          <PrFixCard key={fix.id} fix={fix} />
        ))}
      </div>
    </div>
  );
}
