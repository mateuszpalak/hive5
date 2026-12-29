import { useState } from 'react';
import { Rocket } from 'lucide-react';
import { DEPLOY_WATCH_HOURS, errorMessage, type DeployCheckSettings, type DeployCheckSettingsView } from '@hive/contracts';
import { useUnsavedPart, type ProjectSlotProps } from '@/shell';
import { Button, Field, Input, Select, Spinner, Switch, toast } from '@/ui';
import { useDeployCheckSettings, useSaveDeployCheckSettings } from './api';
import { deployCheckMessages } from './messages';

function SourceNote({ view }: { view: DeployCheckSettingsView }) {
  const { t } = deployCheckMessages.useT();
  if (!view.sentryConnected) return t('notConnected');
  return view.sentryProjects.length ? t('reads', { names: view.sentryProjects.join(', ') }) : t('noProject');
}

function SettingsForm({ projectId, view }: { projectId: string; view: DeployCheckSettingsView }) {
  const { t } = deployCheckMessages.useT();
  const { settings, canChange } = view;
  const save = useSaveDeployCheckSettings(projectId);
  const [environment, setEnvironment] = useState(settings.environment);
  const typed = environment.trim();
  useUnsavedPart(settings.on && typed !== '' && typed !== settings.environment);
  const set = (change: Partial<DeployCheckSettings>) =>
    save.mutate({ ...settings, environment: typed || settings.environment, ...change }, { onError: (err) => toast.error(t('saveFailed'), { description: errorMessage(err) }) });
  const disabled = !canChange || save.isPending;
  return (
    <>
      <div className="flex min-h-control-md items-center justify-between gap-3">
        <span className="text-sm">{t('switch')}</span>
        <Switch label={t('switch')} checked={settings.on} disabled={disabled} onChange={(on) => set({ on })} />
      </div>
      <p className="text-xs text-muted">
        <SourceNote view={view} />
      </p>
      {settings.on && (
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label={t('environment')} help={t('environmentHelp')}>
            {(p) => (
              <div className="flex gap-2">
                <Input {...p} value={environment} disabled={!canChange} autoComplete="off" onChange={(e) => setEnvironment(e.target.value)} />
                {typed && typed !== settings.environment && (
                  <Button loading={save.isPending} onClick={() => set({})}>
                    {t('save')}
                  </Button>
                )}
              </div>
            )}
          </Field>
          <Field label={t('hours')}>
            {(p) => (
              <Select {...p} value={String(settings.hours)} disabled={disabled} onChange={(e) => set({ hours: DEPLOY_WATCH_HOURS.find((h) => String(h) === e.target.value) ?? settings.hours })}>
                {DEPLOY_WATCH_HOURS.map((h) => (
                  <option key={h} value={h}>
                    {t('hoursValue', { count: h })}
                  </option>
                ))}
              </Select>
            )}
          </Field>
        </div>
      )}
      {!canChange && <p className="text-xs text-muted">{t('adminsOnly')}</p>}
    </>
  );
}

export function ProjectDeployCheck({ projectId }: ProjectSlotProps) {
  const { t } = deployCheckMessages.useT();
  const query = useDeployCheckSettings(projectId);
  return (
    <section aria-label={t('settingsTitle')} className="min-w-0 space-y-2 border-t border-line pt-4">
      <h3 className="flex items-center gap-2 text-sm font-semibold">
        <Rocket className="size-4 shrink-0 text-muted" aria-hidden />
        {t('settingsTitle')}
      </h3>
      <p className="text-xs text-muted">{t('settingsHelp')}</p>
      {query.data ? <SettingsForm projectId={projectId} view={query.data} /> : query.isLoading ? <Spinner className="text-muted" /> : <p className="text-xs text-muted">{t('loadFailed')}</p>}
    </section>
  );
}
