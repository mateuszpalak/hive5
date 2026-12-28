import { ExternalLink } from 'lucide-react';
import type { Id, RunPreview } from '@hive/contracts';
import { formatTime, type TaskSlotProps } from '@/shell';
import { Badge, Button } from '@/ui';
import { previewMessages } from './previews.messages';
import { useRunPreview, useSwitchPreview, useTaskPreviews, useVisitPreview } from './previews';

export function ClosePreviewButton({ runId, label }: { runId: Id; label?: string }) {
  const { t } = previewMessages.useT();
  const change = useSwitchPreview();
  return (
    <Button size="sm" variant="outline" loading={change.isPending} aria-label={label} onClick={() => change.mutate({ runId, open: false })}>
      {t('close')}
    </Button>
  );
}

function OpenPreviewButton({ runId }: { runId: Id }) {
  const { t } = previewMessages.useT();
  const change = useSwitchPreview();
  return (
    <Button size="sm" variant="outline" loading={change.isPending} onClick={() => change.mutate({ runId, open: true })}>
      {t('open')}
    </Button>
  );
}

function VisitButton({ runId }: { runId: Id }) {
  const { t } = previewMessages.useT();
  const visit = useVisitPreview();
  return (
    <Button size="sm" variant="primary" icon={<ExternalLink className="size-3.5" />} loading={visit.isPending} onClick={() => visit.mutate(runId)}>
      {t('visit')}
    </Button>
  );
}

function PreviewDetails({ preview: { runId, onMyDevice, open, refusal } }: { preview: RunPreview }) {
  const { t } = previewMessages.useT();
  if (!open) {
    if (refusal) return <p className="text-xs text-muted">{t(`refusal.${refusal}`)}</p>;
    return (
      <>
        <p className="text-xs text-muted">{onMyDevice ? t('offer') : t('notOpen')}</p>
        {onMyDevice && <OpenPreviewButton runId={runId} />}
      </>
    );
  }
  return (
    <>
      <p className="text-xs text-muted">
        {t('until', { time: formatTime(open.closesAt) })} {open.people > 0 && `${t('people', { count: open.people })}.`}
      </p>
      <p className="text-xs text-muted">{t('warning')}</p>
      <div className="flex flex-wrap gap-2">
        <VisitButton runId={runId} />
        {onMyDevice && <ClosePreviewButton runId={runId} />}
      </div>
    </>
  );
}

function PreviewSection({ preview }: { preview: RunPreview }) {
  const { t } = previewMessages.useT();
  return (
    <section aria-label={t('title')} className="space-y-2">
      <div className="flex flex-wrap items-center gap-2">
        <h3 className="text-sm font-medium">{t('title')}</h3>
        <Badge dot tone={preview.open ? 'success' : 'neutral'}>
          {preview.open ? t('state.open') : t('state.closed')}
        </Badge>
      </div>
      <PreviewDetails preview={preview} />
    </section>
  );
}

export function RunPreviewSection({ runId }: { runId: Id }) {
  const { data: preview } = useRunPreview(runId);
  if (!preview) return null;
  return (
    <div className="border-t border-line pt-2.5">
      <PreviewSection preview={preview} />
    </div>
  );
}

export function PreviewStep({ runId }: { runId: Id }) {
  const { t } = previewMessages.useT();
  const { data: preview } = useRunPreview(runId);
  if (!preview) return null;
  const { open, onMyDevice, refusal } = preview;
  if (!open && (refusal ? refusal !== 'needs_consent' : !onMyDevice)) return null;
  return (
    <section data-run-step aria-label={t('title')} className="flex flex-wrap items-center gap-x-3 gap-y-2 px-3 py-2 text-sm">
      <h2 className="text-sm">{t('title')}</h2>
      <Badge dot tone={open ? 'success' : 'neutral'}>
        {open ? t('state.open') : t('state.closed')}
      </Badge>
      <div className="min-w-0 flex-1 text-xs text-muted max-sm:basis-full">
        {open ? (
          <>
            <p>
              {t('until', { time: formatTime(open.closesAt) })} {open.people > 0 && `${t('people', { count: open.people })}.`}
            </p>
            <p>{t('warning')}</p>
          </>
        ) : (
          <p>{refusal ? t(`refusal.${refusal}`) : t('offer')}</p>
        )}
      </div>
      <div className="flex flex-wrap items-center gap-2">
        {open && onMyDevice && <ClosePreviewButton runId={runId} />}
        {open ? <VisitButton runId={runId} /> : !refusal && <OpenPreviewButton runId={runId} />}
      </div>
    </section>
  );
}

export function TaskPreviews({ taskId }: TaskSlotProps) {
  const { data: previews } = useTaskPreviews(taskId);
  return previews?.map((preview) => (
    <div key={preview.runId} className="rounded-lg border border-line bg-panel px-3 py-2.5">
      <PreviewSection preview={preview} />
    </div>
  ));
}
