import type { RepoEnvironment } from '@hive/contracts';
import { environmentMessages } from './environments.messages';

export function EnvironmentCommands({ environment }: { environment: RepoEnvironment }) {
  const { t } = environmentMessages.useT();
  const rows = [
    [t('setup'), environment.setup ?? t('noSetup')],
    [t('start'), environment.start],
    [t('port'), String(environment.port)],
    [t('health'), environment.healthPath],
    ...(environment.variables.length ? [[t('variables'), environment.variables.join(' ')]] : []),
    ...environment.checks.map((c) => [t('checkNamed', { name: c.name }), c.command]),
  ];
  return (
    <dl className="grid gap-x-4 gap-y-1 text-xs sm:grid-cols-[11rem_minmax(0,1fr)]">
      {rows.map(([label, value]) => (
        <div key={label} className="contents">
          <dt className="text-muted">{label}</dt>
          <dd className="mb-1 font-mono break-all whitespace-pre-wrap text-ink sm:mb-0">{value}</dd>
        </div>
      ))}
      <dt className="text-muted">{t('browser')}</dt>
      <dd className="text-ink">{environment.browser ? t('browserOn') : t('browserOff')}</dd>
    </dl>
  );
}
