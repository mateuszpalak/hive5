import { useState } from 'react';
import { errorMessage, type ProjectRepo, type RepoEnvironment } from '@hive/contracts';
import { useUnsavedPart, type ProjectSlotProps } from '@/shell';
import { Button, Field, Input, Spinner, Switch, Textarea, toast } from '@/ui';
import { useDeviceRepos } from './api';
import { EnvironmentCommands } from './EnvironmentCommands';
import { environmentDraft, readEnvironmentDraft, useChangeEnvironment, useEnvironments, type EnvironmentDraftField } from './environments';
import { environmentMessages } from './environments.messages';

export function ProjectEnvironments({ projectId }: ProjectSlotProps) {
  const { t } = environmentMessages.useT();
  const { repos } = useDeviceRepos();
  const environments = useEnvironments();
  const own = (repos ?? []).filter((r) => r.projectId === projectId);
  return (
    <section aria-label={t('title')} className="space-y-2 border-t border-line pt-4">
      <h3 className="text-sm font-semibold">{t('title')}</h3>
      <p className="text-xs text-muted">
        {t('intro')} {t('consentRule')}
      </p>
      {environments.isError ? (
        <p className="text-sm text-danger">{t('loadFailed')}</p>
      ) : !repos || !environments.data ? (
        <Spinner className="size-4" />
      ) : own.length === 0 ? (
        <p className="text-sm text-muted">{t('noRepos')}</p>
      ) : (
        <ul className="divide-y divide-line">
          {own.map((repo) => (
            <RepoRow key={repo.id} repo={repo} environment={environments.data.find((e) => e.repoId === repo.id) ?? null} />
          ))}
        </ul>
      )}
    </section>
  );
}

function RepoRow({ repo, environment }: { repo: ProjectRepo; environment: RepoEnvironment | null }) {
  const { t } = environmentMessages.useT();
  const [editing, setEditing] = useState(false);
  const change = useChangeEnvironment();
  const remove = () =>
    change.mutate({ repoId: repo.id, remove: true }, { onSuccess: () => toast.success(t('removed')), onError: (err) => toast.error(t('saveFailed'), { description: errorMessage(err) }) });
  return (
    <li className="space-y-2 py-3">
      <div className="flex flex-wrap items-center gap-2">
        <p className="min-w-0 flex-1 truncate text-sm font-medium">{repo.name}</p>
        {!editing && (
          <Button size="sm" variant="outline" aria-label={`${environment ? t('edit') : t('setUp')}: ${repo.name}`} onClick={() => setEditing(true)}>
            {environment ? t('edit') : t('setUp')}
          </Button>
        )}
        {!editing && environment && (
          <Button size="sm" variant="ghost" loading={change.isPending} aria-label={`${t('remove')}: ${repo.name}`} onClick={remove}>
            {t('remove')}
          </Button>
        )}
      </div>
      {editing ? (
        <EnvironmentForm repoId={repo.id} environment={environment} onDone={() => setEditing(false)} />
      ) : environment ? (
        <EnvironmentCommands environment={environment} />
      ) : (
        <p className="text-xs text-muted">{t('notSet')}</p>
      )}
    </li>
  );
}

function EnvironmentForm({ repoId, environment, onDone }: { repoId: string; environment: RepoEnvironment | null; onDone: () => void }) {
  const { t } = environmentMessages.useT();
  const [draft, setDraft] = useState(() => environmentDraft(environment));
  const [touched, setTouched] = useState(false);
  useUnsavedPart(JSON.stringify(draft) !== JSON.stringify(environmentDraft(environment)));
  const change = useChangeEnvironment();
  const read = readEnvironmentDraft(draft);
  const invalid = touched && 'invalid' in read ? read.invalid : new Set<EnvironmentDraftField>();
  const input = (field: Exclude<EnvironmentDraftField, 'browser'>) => ({
    value: draft[field],
    onChange: (e: { target: { value: string } }) => setDraft((d) => ({ ...d, [field]: e.target.value })),
    autoComplete: 'off',
    spellCheck: false,
    className: 'font-mono text-sm',
  });
  const save = () => {
    setTouched(true);
    if (!('commands' in read)) return;
    change.mutate(
      { repoId, save: read.commands },
      {
        onSuccess: () => {
          toast.success(t('saved'));
          onDone();
        },
        onError: (err) => toast.error(t('saveFailed'), { description: errorMessage(err) }),
      },
    );
  };
  return (
    <form
      className="space-y-3 rounded-lg border border-line p-3"
      onSubmit={(e) => {
        e.preventDefault();
        save();
      }}
    >
      <Field label={t('setup')} help={t('setupHelp')} error={invalid.has('setup') && t('error.start')}>
        {(p) => <Input {...p} {...input('setup')} placeholder="npm ci" />}
      </Field>
      <Field label={t('start')} help={t('startHelp')} error={invalid.has('start') && t('error.start')}>
        {(p) => <Input {...p} {...input('start')} placeholder="npm run dev -- --port $PORT" />}
      </Field>
      <div className="grid gap-3 sm:grid-cols-2">
        <Field label={t('port')} help={t('portHelp')} error={invalid.has('port') && t('error.port')}>
          {(p) => <Input {...p} {...input('port')} inputMode="numeric" />}
        </Field>
        <Field label={t('health')} help={t('healthHelp')} error={invalid.has('healthPath') && t('error.health')}>
          {(p) => <Input {...p} {...input('healthPath')} />}
        </Field>
      </div>
      <Field label={t('variables')} help={t('variablesHelp')} error={invalid.has('variables') && t('error.variables')}>
        {(p) => <Input {...p} {...input('variables')} placeholder="API_URL API_KEY" />}
      </Field>
      <Field label={t('checks')} help={t('checksHelp')} error={invalid.has('checks') && t('error.checks')}>
        {(p) => <Textarea {...p} {...input('checks')} rows={3} placeholder="tests: npm test" />}
      </Field>
      <div className="flex items-start gap-3">
        <Switch checked={draft.browser} onChange={(browser) => setDraft((d) => ({ ...d, browser }))} label={t('browser')} />
        <div className="min-w-0 space-y-0.5 text-xs">
          <p className="font-medium">{t('browser')}</p>
          <p className="text-muted">{t('browserHelp')}</p>
        </div>
      </div>
      <div className="flex justify-end gap-2">
        <Button size="sm" variant="ghost" onClick={onDone}>
          {t('cancel')}
        </Button>
        <Button size="sm" variant="primary" type="submit" loading={change.isPending}>
          {t('save')}
        </Button>
      </div>
    </form>
  );
}
