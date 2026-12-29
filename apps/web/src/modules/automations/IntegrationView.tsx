import { useEffect, useMemo, useState } from 'react';
import { Link } from '@tanstack/react-router';
import { ArrowUpRight, Check, Copy, Info, Plug, Trash2, TriangleAlert, Wrench, X } from 'lucide-react';
import { errorMessage, type Json, type JsonObject } from '@hive/contracts';
import { SettingsHeading, useSession } from '@/shell';
import { Badge, Button, ConfirmDialog, Field, Input, ListEmpty, Select, SettingsWell, SkeletonList, Spinner, Switch, toast, useCopy } from '@/ui';
import { useIntegrations, useOrgRepos, useRemoveIntegration, useSaveIntegration, useTestIntegration } from './api';
import { connectMessages } from './connect/connect.messages';
import { useIntegrationWizard } from './connect/use-integration-wizard';
import { DeliveryBadge, DeliveryPanel } from './DeliveryPanel';
import { IntegrationMark, IntegrationStateBadge } from './IntegrationState';
import { buildSettingsPatch, githubRepoRows, legacySentryRows, sentryMappingRows } from './integration-logic';
import { integrationsMessages } from './integrations.messages';
import { automationsMessages } from './messages';
import { settingsPanelMessages } from './settings-panel.messages';
import { triggerEventMessages } from './trigger-events.messages';
import type { IntegrationField, IntegrationSummary } from './types';

const { t: tr, rich } = automationsMessages;

const SETUP: Record<string, () => string[]> = {
  github: () => [tr('setup.github1'), tr('setup.github2'), tr('setup.github3'), triggerEventMessages.t('githubSetup')],
  sentry: () => ['Sentry → Settings → Developer Settings → Custom Integration (Internal).', tr('setup.sentry2'), tr('setup.sentry3')],
};

export function IntegrationView({ id }: { id: string }) {
  const canEdit = useSession().hasRole('admin');
  const { data, isLoading, error } = useIntegrations();
  if (isLoading) return <SkeletonList rows={4} />;
  const integration = data?.find((i) => i.slug === id);
  if (integration) return <IntegrationForm integration={integration} canEdit={canEdit} />;
  return (
    <ListEmpty title={error ? tr('couldNotLoadTheIntegrations') : settingsPanelMessages.t('unknownIntegration')} icon={<Plug />}>
      {error ? errorMessage(error) : tr('installAnAppGithubSentry')}
    </ListEmpty>
  );
}

function IntegrationForm({ integration: i, canEdit }: { integration: IntegrationSummary; canEdit: boolean }) {
  const save = useSaveIntegration();
  const test = useTestIntegration();
  const remove = useRemoveIntegration();
  const [values, setValues] = useState<Record<string, Json>>({});
  const [cleared, setCleared] = useState<Set<string>>(new Set());
  const [confirmRemove, setConfirmRemove] = useState(false);
  const { canConnect, start, wizard } = useIntegrationWizard();
  const { slug } = i;
  useEffect(() => {
    setValues({});
    setCleared(new Set());
  }, [i.updatedAt, i.slug]);

  const dirty = Object.keys(values).length > 0 || cleared.size > 0;
  const patch = useMemo(() => buildSettingsPatch(i, values, cleared), [i, values, cleared]);

  function submit(enabled?: boolean) {
    save.mutate(
      { slug: i.slug, ...(enabled !== undefined ? { enabled } : {}), settings: patch },
      {
        onSuccess: (r) => toast.success(r.configured ? tr('saved', { name: i.name }) : tr('savedFillInTheRequired', { name: i.name })),
        onError: (err) => toast.error(tr('couldNotSaveTheSettings', { name: i.name }), { description: errorMessage(err) }),
      },
    );
  }

  return (
    <div className="space-y-4" data-integration={i.slug}>
      <SettingsHeading
        leading={<IntegrationMark integration={i} />}
        title={
          <>
            {i.name} {i.version && <span className="text-xs font-normal tracking-normal text-subtle">v{i.version}</span>}
          </>
        }
        hint={i.description}
        scope="org"
        actions={
          <div className="flex flex-wrap items-center gap-2">
            {i.available && canConnect(slug) && (
              <Button variant="outline" onClick={() => start(slug)}>
                {connectMessages.t('start')}
              </Button>
            )}
            <IntegrationStateBadge integration={i} />
            {i.available && i.configured && <DeliveryBadge delivery={i.delivery} />}
            {canEdit && i.available && i.configured && (
              <Switch checked={i.enabled} disabled={save.isPending} label={i.enabled ? tr('turnTheIntegrationOff') : tr('turnTheIntegrationOn')} onChange={(enabled) => submit(enabled)} />
            )}
          </div>
        }
      />

      {!i.available ? (
        <SettingsWell
          actionsStart={
            canEdit &&
            i.enabled && (
              <Button variant="ghost" icon={<Trash2 className="size-4" />} onClick={() => setConfirmRemove(true)}>
                {tr('disconnect')}
              </Button>
            )
          }
        >
          <div className="flex gap-2.5 text-sm" role="status">
            <TriangleAlert className="mt-0.5 size-4 shrink-0 text-warning" aria-hidden />
            <p className="text-muted">
              {rich('pluginMissing', {
                title: <span className="font-medium text-fg">{tr('theAppIsInstalledBut')}</span>,
                marketplace: (
                  <Link to={`/marketplace/item/app/${i.slug}`} className="font-medium text-link hover:text-link-hover hover:underline">
                    Marketplace
                  </Link>
                ),
              })}
            </p>
          </div>
        </SettingsWell>
      ) : !canEdit ? (
        <p className="rounded-xl bg-fill px-4 py-3 text-sm text-muted">{tr('anOrganizationAdminCanChange')}</p>
      ) : (
        <SettingsWell
          as="form"
          onSubmit={(e) => {
            e.preventDefault();
            submit(i.configured ? undefined : true);
          }}
          actionsStart={
            i.configured ? (
              <Button variant="ghost" icon={<Trash2 className="size-4" />} onClick={() => setConfirmRemove(true)}>
                {tr('disconnect')}
              </Button>
            ) : (
              integrationsMessages.t('savingTurnsOn')
            )
          }
          actions={
            <>
              <Button variant="outline" loading={test.isPending} disabled={!i.available} onClick={() => test.mutate({ slug: i.slug, settings: patch })}>
                {tr('testTheConnection')}
              </Button>
              <Button type="submit" variant="primary" loading={save.isPending} disabled={!i.available || (!dirty && i.configured)}>
                {tr('save')}
              </Button>
            </>
          }
        >
          <div className="grid gap-4 sm:grid-cols-2">
            {i.fields.map((f) => (
              <SettingField
                key={f.key}
                field={f}
                stored={i.settings[f.key]}
                secretSet={i.secrets[f.key] === true && !cleared.has(f.key)}
                value={values[f.key]}
                onChange={(v) => {
                  setValues((prev) => ({ ...prev, [f.key]: v }));
                  setCleared((prev) => {
                    const next = new Set(prev);
                    next.delete(f.key);
                    return next;
                  });
                }}
                onClear={() => {
                  setCleared((prev) => new Set(prev).add(f.key));
                  setValues((prev) => {
                    const next = { ...prev };
                    delete next[f.key];
                    return next;
                  });
                }}
              />
            ))}
          </div>

          {i.slug === 'sentry' && <SentryProjectsList integration={i} />}

          {i.slug === 'github' && <GithubReposList />}

          {i.webhookUrl && i.webhookEvents.length > 0 && <WebhookBox integration={i} pendingSave={dirty || !i.configured} />}

          <DeliveryPanel integration={i} canEdit={canEdit} />

          {(i.tools.length > 0 || i.actions.length > 0) && (
            <p className="flex flex-wrap items-center gap-1.5 text-xs text-muted">
              <Wrench className="size-3.5" aria-hidden />
              {[...i.tools, ...i.actions].map((t) => (
                <code key={t} className="rounded bg-surface-2 px-1 py-0.5 font-mono text-[11px]">
                  {t}
                </code>
              ))}
            </p>
          )}

          {test.data && <TestResult result={test.data} unsaved={dirty} webhookUrl={i.webhookEvents.length > 0 ? i.webhookUrl : ''} />}
        </SettingsWell>
      )}
      {wizard}
      <ConfirmDialog
        open={confirmRemove}
        onClose={() => setConfirmRemove(false)}
        danger
        loading={remove.isPending}
        title={tr('disconnect2', { name: i.name })}
        description={tr('theIntegrationWillBeTurned')}
        confirmLabel={tr('disconnect')}
        onConfirm={() =>
          remove.mutate(i.slug, {
            onSuccess: () => {
              setConfirmRemove(false);
              toast.success(tr('disconnected', { name: i.name }));
            },
            onError: (err) => toast.error(tr('couldNotDisconnect'), { description: errorMessage(err) }),
          })
        }
      />
    </div>
  );
}

function WebhookBox({ integration: i, pendingSave }: { integration: IntegrationSummary; pendingSave: boolean }) {
  const { copied, copy } = useCopy();
  return (
    <div className="space-y-2 rounded-lg border border-border-faint bg-surface p-3">
      <p className="text-sm font-medium">Webhook</p>
      <div className="flex gap-2">
        <Input readOnly value={i.webhookUrl} onFocus={(e) => e.currentTarget.select()} className="font-mono text-xs" aria-label={tr('webhookAddress')} />
        <Button variant="outline" size="icon" aria-label={tr('copyTheAddress')} onClick={() => void copy(i.webhookUrl)}>
          {copied ? <Check className="size-4 text-success" /> : <Copy className="size-4" />}
        </Button>
      </div>
      {SETUP[i.slug] && (
        <ol className="list-decimal space-y-0.5 pl-5 text-xs text-muted">
          {SETUP[i.slug]!().map((s) => (
            <li key={s}>{s}</li>
          ))}
        </ol>
      )}
      <p className="text-xs text-subtle">
        {tr('events')} {i.webhookEvents.join(', ')}
      </p>
      {pendingSave && (
        <p className="flex gap-1.5 text-xs text-muted">
          <Info className="mt-0.5 size-3.5 shrink-0" aria-hidden />
          {integrationsMessages.t('webhookNeedsSave')}
        </p>
      )}
    </div>
  );
}

function TestResult({ result, unsaved, webhookUrl }: { result: { ok: boolean; message: string }; unsaved: boolean; webhookUrl: string }) {
  const hint = result.ok && unsaved;
  return (
    <div className="space-y-1.5 text-sm" role="status">
      <p className="flex flex-wrap items-center gap-2">
        <Badge tone={result.ok ? 'success' : 'danger'}>{result.ok ? tr('connected') : tr('testFailed')}</Badge>
        <span className="min-w-0 text-pretty text-muted">{result.message}</span>
        {hint && <Badge tone="warning">{integrationsMessages.t('notSavedYet')}</Badge>}
      </p>
      {hint && webhookUrl && <p className="text-xs text-pretty break-all text-muted">{integrationsMessages.rich('webhookAfterSave', { url: <code className="font-mono">{webhookUrl}</code> })}</p>}
    </div>
  );
}

function SettingField({
  field: f,
  stored,
  secretSet,
  value,
  onChange,
  onClear,
}: {
  field: IntegrationField;
  stored: JsonObject[string] | undefined;
  secretSet: boolean;
  value: Json | undefined;
  onChange: (v: Json) => void;
  onClear: () => void;
}) {
  const label = (
    <>
      {f.label}
      {f.required && <span className="text-danger"> *</span>}
    </>
  );
  if (f.type === 'secret') {
    return (
      <Field label={label} help={f.help}>
        {(p) => (
          <div className="flex gap-2">
            <Input
              {...p}
              type="password"
              autoComplete="off"
              value={typeof value === 'string' ? value : ''}
              onChange={(e) => onChange(e.target.value)}
              placeholder={secretSet ? tr('savedTypeToChange') : (f.placeholder ?? '')}
            />
            {secretSet && (
              <Button variant="ghost" size="icon" aria-label={tr('remove', { label: f.label })} onClick={onClear}>
                <X className="size-4" />
              </Button>
            )}
          </div>
        )}
      </Field>
    );
  }
  if (f.type === 'boolean') {
    const checked = typeof value === 'boolean' ? value : stored === true;
    return (
      <label className="flex items-center gap-3 self-end pb-2 text-sm">
        <Switch checked={checked} onChange={onChange} label={f.label} />
        {f.label}
      </label>
    );
  }
  const current = value !== undefined ? String(value) : stored !== undefined && stored !== null ? String(stored) : '';
  if (f.type === 'select') {
    return (
      <Field label={label} help={f.help}>
        {(p) => (
          <Select {...p} value={current} onChange={(e) => onChange(e.target.value)}>
            <option value="">–</option>
            {(f.options ?? []).map((o) => (
              <option key={o.value} value={o.value}>
                {o.label}
              </option>
            ))}
          </Select>
        )}
      </Field>
    );
  }
  return (
    <Field label={label} help={f.help}>
      {(p) => (
        <Input
          {...p}
          type={f.type === 'number' ? 'number' : f.type === 'url' ? 'url' : 'text'}
          value={current}
          onChange={(e) => onChange(f.type === 'number' && e.target.value !== '' ? Number(e.target.value) : e.target.value)}
          placeholder={f.placeholder ?? ''}
        />
      )}
    </Field>
  );
}

function GithubReposList() {
  const { projects } = useSession();
  const repos = useOrgRepos();
  const rows = githubRepoRows(repos.data ?? [], projects);
  return (
    <div className="space-y-2 rounded-lg border border-border-faint bg-surface p-3">
      <div>
        <p className="text-sm font-medium">{tr('projectRepositories')}</p>
        <p className="text-xs text-muted">{tr('webhooksFromARepositoryGo')}</p>
      </div>
      {repos.isLoading ? (
        <Spinner className="size-4" />
      ) : rows.length === 0 ? (
        <p className="text-sm text-muted">{tr('noProjectHasAGithub')}</p>
      ) : (
        <ul className="divide-y divide-border-faint">
          {rows.map((r) => (
            <li key={`${r.projectId}:${r.repo}`} className="flex flex-wrap items-center gap-2 py-1.5 text-sm">
              <code className="font-mono text-xs">{r.repo}</code>
              <span className="text-muted">{r.projectName}</span>
              {r.primary && <Badge tone="accent">{tr('primary')}</Badge>}
            </li>
          ))}
        </ul>
      )}
      <Link to="/settings" search={{ tab: 'projects' } as never} className="inline-flex items-center gap-1 text-sm font-medium text-link hover:text-link-hover hover:underline">
        {tr('projectSettings')} <ArrowUpRight className="size-3.5" aria-hidden />
      </Link>
    </div>
  );
}

function SentryProjectsList({ integration: i }: { integration: IntegrationSummary }) {
  const { projects } = useSession();
  const repos = useOrgRepos();
  const save = useSaveIntegration();
  const legacy = legacySentryRows(i.settings);
  const rows = sentryMappingRows(legacy, repos.data ?? [], projects);
  function removeOlder(index: number) {
    save.mutate(
      { slug: i.slug, settings: { projects: legacy.filter((_, j) => j !== index) } },
      {
        onSuccess: () => toast.success(tr('sentry.olderRemoved')),
        onError: (err) => toast.error(tr('sentry.couldNotRemoveOlder'), { description: errorMessage(err) }),
      },
    );
  }
  return (
    <div className="space-y-2 rounded-lg border border-border-faint bg-surface p-3">
      <div>
        <p className="text-sm font-medium">{tr('sentry.title')}</p>
        <p className="text-xs text-muted">{tr('sentry.help')}</p>
      </div>
      {repos.isLoading ? (
        <Spinner className="size-4" />
      ) : rows.length === 0 ? (
        <p className="text-sm text-muted">{tr('sentry.empty')}</p>
      ) : (
        <ul className="divide-y divide-border-faint">
          {rows.map((r, idx) => (
            <li key={`${r.source}:${r.projectId}:${r.repoName ?? ''}:${r.sentryProject}:${idx}`} className="flex flex-wrap items-center gap-2 py-1.5 text-sm">
              <code className="font-mono text-xs">{r.sentryProject}</code>
              <span className="text-muted">
                {r.projectName}
                {r.source === 'older' ? '' : ` · ${r.repoName ? tr('sentry.repository', { name: r.repoName }) : tr('sentry.wholeProject')}`}
              </span>
              {r.source === 'older' && <Badge tone="warning">{tr('sentry.older')}</Badge>}
              {!r.used && (
                <Badge tone="neutral" title={tr('sentry.notUsedHint')}>
                  {tr('sentry.notUsed')}
                </Badge>
              )}
              {r.source === 'older' && (
                <Button variant="ghost" size="icon" className="ml-auto" loading={save.isPending} aria-label={tr('sentry.removeOlder', { sentry: r.sentryProject })} onClick={() => removeOlder(idx)}>
                  <X className="size-4" />
                </Button>
              )}
            </li>
          ))}
        </ul>
      )}
      {legacy.length > 0 && <p className="text-xs text-muted">{tr('sentry.olderHelp')}</p>}
      <Link to="/settings" search={{ tab: 'projects' } as never} className="inline-flex items-center gap-1 text-sm font-medium text-link hover:text-link-hover hover:underline">
        {tr('projectSettings')} <ArrowUpRight className="size-3.5" aria-hidden />
      </Link>
    </div>
  );
}
