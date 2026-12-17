import type { LocalServerProgress } from '@/platform';
import { Spinner } from '@/ui';
import { firstRunMessages } from './messages';
import { LOCAL_STEPS, progressPercent, stepNumber } from './local-progress';

export function LocalProgress({ progress }: { progress: LocalServerProgress | null }) {
  const { t } = firstRunMessages.useT();
  const percent = progress ? progressPercent(progress) : 0;
  const step = progress ? t('local.step', { n: stepNumber(progress.step), total: LOCAL_STEPS.length, label: t(`local.step.${progress.step}`) }) : t('local.step.waiting');
  const images = progress?.step === 'pullingImages' && progress.done !== null && progress.total !== null ? t('local.images', { done: progress.done, total: progress.total }) : null;
  return (
    <div className="space-y-2" data-testid="local-server-progress">
      <p aria-live="polite" className="flex items-center gap-2 text-sm">
        <Spinner className="size-4 text-accent" />
        <span className="min-w-0 flex-1">{step}</span>
        {images && <span className="shrink-0 font-mono text-xs text-muted tabular-nums">{images}</span>}
      </p>
      <div
        role="progressbar"
        aria-label={t('local.progressLabel')}
        aria-valuemin={0}
        aria-valuemax={100}
        aria-valuenow={percent}
        aria-valuetext={step}
        className="h-1.5 overflow-hidden rounded-full bg-raised"
      >
        <div className="h-full rounded-full bg-honey transition-[width] duration-500 motion-reduce:transition-none" style={{ width: `${Math.max(percent, 2)}%` }} />
      </div>
      <p className="text-xs text-muted">{t('local.progress')}</p>
    </div>
  );
}
