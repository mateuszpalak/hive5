import { useState } from 'react';
import { WORK_STREAM_LIMITS, type WorkStreamDetail } from '@hive/contracts';
import { Button, Dialog, Field, Input } from '@/ui';
import type { StreamActions } from './api';
import { limitsDraft, parseLimits, type LimitsDraft } from './logic';
import { streamsMessages } from './messages';

const { t } = streamsMessages;

export function LimitsFields({ draft, onChange }: { draft: LimitsDraft; onChange: (draft: LimitsDraft) => void }) {
  return (
    <div className="grid gap-x-6 gap-y-4 sm:grid-cols-3">
      <Field label={t('budget')} help={t('budgetHelp')}>
        {(p) => <Input {...p} inputMode="decimal" value={draft.budgetUsd} onChange={(e) => onChange({ ...draft, budgetUsd: e.target.value })} />}
      </Field>
      <Field label={t('starts')} help={t('startsHelp')}>
        {(p) => <Input {...p} type="number" min={1} max={WORK_STREAM_LIMITS.starts} value={draft.maxStarts} onChange={(e) => onChange({ ...draft, maxStarts: e.target.value })} />}
      </Field>
      <Field label={t('parallel')} help={t('parallelHelp')}>
        {(p) => <Input {...p} type="number" min={1} max={WORK_STREAM_LIMITS.parallel} value={draft.maxParallel} onChange={(e) => onChange({ ...draft, maxParallel: e.target.value })} />}
      </Field>
    </div>
  );
}

export function LimitsDialog({ stream, action, onClose }: { stream: WorkStreamDetail; action: StreamActions; onClose: () => void }) {
  const [draft, setDraft] = useState(() => limitsDraft(stream));
  const limits = parseLimits(draft);
  return (
    <Dialog
      open
      onClose={onClose}
      title={t('limitsTitle')}
      size="lg"
      footer={
        <>
          <Button variant="ghost" onClick={onClose}>
            {t('cancel')}
          </Button>
          <Button variant="primary" disabled={!limits} loading={action.isPending} onClick={() => limits && action.mutate({ path: 'limits', body: limits }, { onSuccess: onClose })}>
            {t('save')}
          </Button>
        </>
      }
    >
      <LimitsFields draft={draft} onChange={setDraft} />
    </Dialog>
  );
}
