import { Link } from '@tanstack/react-router';
import type { EnvironmentState, RunEnvironment } from '@hive/contracts';
import type { RunEnvironmentSlotProps } from '@/shell';
import { Badge, Disclosure, type BadgeTone } from '@/ui';
import { useRunEnvironment } from './environments';
import { PreviewStep, RunPreviewSection } from './RunPreview';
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

const NEEDS_A_PERSON: ReadonlySet<EnvironmentState> = new Set(['waiting_approval', 'failed', 'unavailable']);

export function RunEnvironmentCard({ runId, active, place }: RunEnvironmentSlotProps) {
  const { data: environment } = useRunEnvironment(runId, active);
  if (!environment) return null;
  if (place === 'details') return <EnvironmentDetails environment={environment} />;
  if (environment.state === 'ready') return <PreviewStep runId={runId} />;
  return NEEDS_A_PERSON.has(environment.state) ? <EnvironmentStep environment={environment} /> : null;
}

function StateLine({ environment: e }: { environment: RunEnvironment }) {
  const { t } = environmentMessages.useT();
  return (
    <>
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
    </>
  );
}

function Explanation({ environment: e }: { environment: RunEnvironment }) {
  const { t } = environmentMessages.useT();
  return (
    <>
      {e.reason && <p className="text-xs text-muted">{t(`reason.${e.reason}`)}</p>}
      {e.missing.length > 0 && <p className="font-mono text-xs break-all">{t('run.missing', { names: e.missing.join(', ') })}</p>}
    </>
  );
}

function EnvironmentStep({ environment }: { environment: RunEnvironment }) {
  const { t } = environmentMessages.useT();
  return (
    <section data-run-step aria-label={t('run.title')} className="space-y-1 px-3 py-2 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-sm">{t('run.title')}</h2>
        <StateLine environment={environment} />
      </div>
      <Explanation environment={environment} />
    </section>
  );
}

function EnvironmentDetails({ environment: e }: { environment: RunEnvironment }) {
  const { t } = environmentMessages.useT();
  return (
    <section aria-label={t('run.title')} className="space-y-2 rounded-lg border border-line bg-panel px-3 py-2.5 text-sm">
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-sm font-medium">{t('run.title')}</h2>
        <StateLine environment={e} />
      </div>
      <Explanation environment={e} />
      {e.url && (
        <p className="text-xs text-muted">
          {t('run.address')}: <code className="font-mono text-ink">{e.url}</code>
        </p>
      )}
      {e.state === 'ready' && <RunPreviewSection runId={e.runId} />}
      {e.output && (
        <Disclosure title={t('run.output')}>
          <pre className="max-h-64 overflow-auto font-mono text-xs whitespace-pre-wrap break-all text-ink">{e.output}</pre>
        </Disclosure>
      )}
    </section>
  );
}
