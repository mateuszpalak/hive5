import { Link } from '@tanstack/react-router';
import type { EnvironmentState } from '@hive/contracts';
import type { RunEnvironmentSlotProps } from '@/shell';
import { Badge, cn, Disclosure, type BadgeTone } from '@/ui';
import { useRunEnvironment } from './environments';
import { RunPreviewSection } from './RunPreview';
import { environmentMessages } from './environments.messages';

const TONES: Record<EnvironmentState, BadgeTone> = {
  waiting_approval: 'waiting',
  setup: 'neutral',
  starting: 'neutral',
  ready: 'success',
  failed: 'danger',
  stopped: 'neutral',
  unavailable: 'warning',
};

export function RunEnvironmentCard({ runId, active, className }: RunEnvironmentSlotProps) {
  const { t } = environmentMessages.useT();
  const { data: e } = useRunEnvironment(runId, active);
  if (!e) return null;
  return (
    <div className={cn(className, 'pt-3')}>
      <section aria-label={t('run.title')} className="space-y-2 rounded-lg border border-line bg-panel px-3 py-2.5 text-sm">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="text-sm font-medium">{t('run.title')}</h2>
          <Badge dot tone={TONES[e.state]}>
            {t(`state.${e.state}`)}
          </Badge>
          {e.step && <span className="text-xs text-muted">{t(`step.${e.step}`)}</span>}
          {e.exitCode !== null && <span className="text-xs text-muted">{t('run.exitCode', { code: e.exitCode })}</span>}
          {e.reason === 'needs_consent' && (
            <Link to="/settings" search={{ tab: 'devices' } as never} className="ml-auto text-xs font-medium text-link hover:underline">
              {t('run.review')}
            </Link>
          )}
        </div>
        {e.reason && <p className="text-xs text-muted">{t(`reason.${e.reason}`)}</p>}
        {e.missing.length > 0 && <p className="font-mono text-xs break-all">{t('run.missing', { names: e.missing.join(', ') })}</p>}
        {e.url && (
          <p className="text-xs text-muted">
            {t('run.address')}: <code className="font-mono text-ink">{e.url}</code>
          </p>
        )}
        {e.state === 'ready' && <RunPreviewSection runId={runId} />}
        {e.output && (
          <Disclosure title={t('run.output')}>
            <pre className="max-h-64 overflow-auto font-mono text-xs whitespace-pre-wrap break-all text-ink">{e.output}</pre>
          </Disclosure>
        )}
      </section>
    </div>
  );
}
