import { errorMessage, type RepoEnvironment } from '@hive/contracts';
import { formatDateTime } from '@/shell';
import { Badge, Button, ListSection, toast } from '@/ui';
import { useDeviceRepos } from './api';
import { EnvironmentCommands } from './EnvironmentCommands';
import { useChangeEnvironment, useEnvironments } from './environments';
import { environmentMessages } from './environments.messages';

export function EnvironmentConsents() {
  const { t } = environmentMessages.useT();
  const environments = useEnvironments();
  const { repos } = useDeviceRepos();
  if (!environments.data?.length) return null;
  return (
    <ListSection title={t('consent.title')} description={t('consent.description')}>
      <ul role="list" data-list-group className="divide-y divide-line">
        {environments.data.map((e) => (
          <ConsentRow key={e.repoId} environment={e} name={repos?.find((r) => r.id === e.repoId)?.name ?? e.repoId} />
        ))}
      </ul>
    </ListSection>
  );
}

function ConsentRow({ environment: e, name }: { environment: RepoEnvironment; name: string }) {
  const { t } = environmentMessages.useT();
  const change = useChangeEnvironment();
  const allowed = e.allowedOnMyDevices;
  const toggle = () =>
    change.mutate(allowed ? { repoId: e.repoId, withdraw: true } : { repoId: e.repoId, allow: e.fingerprint }, {
      onSuccess: () => toast.success(allowed ? t('consent.withdrawDone') : t('consent.allowDone')),
      onError: (err) => toast.error(t('consent.failed'), { description: errorMessage(err) }),
    });
  const when = formatDateTime(e.updatedAt);
  return (
    <li className="space-y-3 p-4">
      <div className="flex flex-wrap items-center gap-2">
        <p className="min-w-0 truncate text-sm font-medium">{name}</p>
        <Badge dot tone={allowed ? 'success' : 'neutral'}>
          {allowed ? t('consent.allowed') : t('consent.notAllowed')}
        </Badge>
        <Button
          className="ml-auto"
          size="sm"
          variant={allowed ? 'ghost' : 'outline'}
          loading={change.isPending}
          aria-label={`${allowed ? t('consent.withdraw') : t('consent.allow')}: ${name}`}
          onClick={toggle}
        >
          {allowed ? t('consent.withdraw') : t('consent.allow')}
        </Button>
      </div>
      <EnvironmentCommands environment={e} />
      {e.variables.length > 0 && (
        <div className="space-y-1 text-xs text-muted">
          <p>{t('consent.values')}</p>
          <pre className="overflow-x-auto font-mono text-ink">{e.variables.map((v) => `hive5-core env set ${e.repoId} ${v}`).join('\n')}</pre>
        </div>
      )}
      <p className="text-xs text-muted">{e.updatedBy ? t('consent.changedBy', { name: e.updatedBy.name, when }) : t('consent.changed', { when })}</p>
    </li>
  );
}
