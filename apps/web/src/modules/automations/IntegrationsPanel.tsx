import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate } from '@tanstack/react-router';
import { ArrowUpRight, Check, Copy, Plug, Store, Trash2, TriangleAlert, Wrench, X } from 'lucide-react';
import type { Json, JsonObject } from '@hive/contracts';
import { compareText, slotEntries, useSession } from '@/shell';
import { DeliveryBadge, DeliveryPanel } from './DeliveryPanel';
import { Badge, Button, ConfirmDialog, Field, Input, ListEmpty, Select, Spinner, Switch, cn, toast } from '@/ui';
import { useIntegrations, useOrgRepos, useRemoveIntegration, useSaveIntegration, useTestIntegration } from './api';
import { buildSettingsPatch, githubRepoRows, legacySentryRows, sentryMappingRows } from './integration-logic';
import type { IntegrationField, IntegrationSummary } from './types';
import { automationsMessages } from './messages';

const { t: tr, rich } = automationsMessages;

/** Setup steps per app (read while rendering, so they follow the app language). */
const SETUP: Record<string, () => string[]> = {
  github: () => [tr('setup.github1'), tr('setup.github2'), tr('setup.github3')],
  sentry: () => ['Sentry → Settings → Developer Settings → Custom Integration (Internal).', tr('setup.sentry2'), tr('setup.sentry3')],
};

/** The marketplace's own logo (slot `catalog.icon`), so Integracje and the Marketplace always match. */
function IntegrationMark({ integration }: { integration: IntegrationSummary }) {
  const Logo = slotEntries('catalog.icon')[0]?.component;
  if (Logo) return <Logo kind="app" slug={integration.slug} icon={integration.icon} size="sm" />;
  return (
    <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-fill text-muted" aria-hidden>
      <Plug className="size-4" />
    </span>
  );
}

/** link to the Marketplace "Apps" category, where integrations are installed */
function MarketplaceAppsLink({ className }: { className?: string }) {
  return (
    <Link to="/marketplace" search={{ tab: 'app' } as never} className={cn('inline-flex shrink-0 items-center gap-1 text-sm font-medium text-link hover:text-link-hover hover:underline', className)}>
      {tr('moreIntegrationsInTheMarketplace')}
      <ArrowUpRight className="size-3.5" aria-hidden />
    </Link>
  );
}

/**
 * Settings → Integrations: apps installed in this org (the server lists only installed ones).
 * Installed apps whose plugin is missing stay listed with an "Unavailable" state, so their
 * settings are not hidden; everything else is installed from the Marketplace.
 */
export function IntegrationsPanel() {
  const { hasRole } = useSession();
  const isAdmin = hasRole('admin');
  const integrations = useIntegrations();
  const navigate = useNavigate();
  if (integrations.isLoading) {
    return (
      <div className="flex justify-center py-12">
        <Spinner />
      </div>
    );
  }
  if (integrations.isError)
    return (
      <ListEmpty icon={<Plug />}>
        <span className="block font-medium text-fg">{tr('couldNotLoadTheIntegrations')}</span>
        {(integrations.error as Error).message}
      </ListEmpty>
    );
  // available first, then by name; an unavailable leftover should not push working ones down
  const list = [...(integrations.data ?? [])].sort((a, b) => Number(b.available) - Number(a.available) || compareText(a.name, b.name));
  if (list.length === 0) {
    return (
      <ListEmpty
        icon={<Plug />}
        action={
          <Button variant="primary" icon={<Store className="size-4" />} onClick={() => void navigate({ to: '/marketplace', search: { tab: 'app' } as never })}>
            {tr('browseIntegrationsInTheMarketplace')}
          </Button>
        }
      >
        <span className="block font-medium text-fg">{tr('noIntegrationsInstalled')}</span>
        {tr('installAnAppGithubSentry')}
      </ListEmpty>
    );
  }
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-baseline justify-between gap-x-6 gap-y-1">
        <p className="max-w-prose text-sm text-muted">{tr('installedIntegrationsGiveAgentsTools')}</p>
        <MarketplaceAppsLink />
      </div>
      {/* one flat section per app (D69, like Settings → AI accounts): no card, a faint hairline between them */}
      <div className="divide-y divide-border-faint [&>section]:py-6 [&>section:first-child]:pt-2 [&>section:last-child]:pb-0">
        {list.map((i) => (
          <IntegrationSection key={i.slug} integration={i} canEdit={isAdmin} />
        ))}
      </div>
    </div>
  );
}

function IntegrationSection({ integration: i, canEdit }: { integration: IntegrationSummary; canEdit: boolean }) {
  const save = useSaveIntegration();
  const test = useTestIntegration();
  const remove = useRemoveIntegration();
  const [values, setValues] = useState<Record<string, Json>>({});
  const [cleared, setCleared] = useState<Set<string>>(new Set());
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [copied, setCopied] = useState(false);

  // reset local edits when the server state changes (after save / WS refresh)
  useEffect(() => {
    setValues({});
    setCleared(new Set());
  }, [i.updatedAt, i.slug]);

  const dirty = Object.keys(values).length > 0 || cleared.size > 0;
  const patch = useMemo(() => buildSettingsPatch(i, values, cleared), [i, values, cleared]);

  const status = !i.available
    ? { label: tr('unavailable'), tone: 'danger' as const }
    : i.configured && i.enabled
      ? { label: tr('connected'), tone: 'success' as const }
      : i.configured
        ? { label: tr('off'), tone: 'neutral' as const }
        : { label: tr('notSetUp'), tone: 'warning' as const };

  function submit(enabled?: boolean) {
    save.mutate(
      { slug: i.slug, ...(enabled !== undefined ? { enabled } : {}), settings: patch },
      {
        onSuccess: (r) => toast.success(r.configured ? tr('saved', { name: i.name }) : tr('savedFillInTheRequired', { name: i.name })),
        onError: (err) => toast.error(tr('couldNotSaveTheSettings', { name: i.name }), { description: (err as Error).message }),
      },
    );
  }

  return (
    <section className="space-y-4" data-integration={i.slug}>
      <div className="flex flex-wrap items-center gap-3">
        <IntegrationMark integration={i} />
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="text-sm font-semibold">{i.name}</h3>
            {i.version && <span className="text-xs text-subtle">v{i.version}</span>}
            <Badge tone={status.tone}>{status.label}</Badge>
            {i.available && i.configured && <DeliveryBadge delivery={i.delivery} />}
          </div>
          {i.description && <p className="text-xs text-pretty text-muted">{i.description}</p>}
        </div>
        {canEdit && i.available && (
          <Switch
            checked={i.enabled}
            disabled={save.isPending || (!i.configured && !dirty)}
            label={i.enabled ? tr('turnTheIntegrationOff') : tr('turnTheIntegrationOn')}
            onChange={(enabled) => submit(enabled)}
          />
        )}
      </div>

      {!i.available ? (
        // settings stay stored server-side; nothing here can be saved or tested without the plugin
        <div className="space-y-3 rounded-xl bg-fill p-4">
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
          {canEdit && i.enabled && (
            <div className="flex justify-end">
              <Button variant="ghost" icon={<Trash2 className="size-4" />} onClick={() => setConfirmRemove(true)}>
                {tr('disconnect')}
              </Button>
            </div>
          )}
        </div>
      ) : !canEdit ? (
        <p className="rounded-xl bg-fill px-4 py-3 text-sm text-muted">{tr('anOrganizationAdminCanChange')}</p>
      ) : (
        // the settings form sits in the faint well, its actions in the well's footer row
        <form
          className="space-y-4 rounded-xl bg-fill p-4"
          onSubmit={(e) => {
            e.preventDefault();
            submit(i.configured ? undefined : true);
          }}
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

          {i.webhookUrl && i.webhookEvents.length > 0 && (
            <div className="space-y-2 rounded-lg border border-border-faint bg-surface p-3">
              <p className="text-sm font-medium">Webhook</p>
              <div className="flex gap-2">
                <Input readOnly value={i.webhookUrl} onFocus={(e) => e.currentTarget.select()} className="font-mono text-xs" aria-label={tr('webhookAddress')} />
                <Button
                  variant="outline"
                  size="icon"
                  aria-label={tr('copyTheAddress')}
                  onClick={() =>
                    void navigator.clipboard?.writeText(i.webhookUrl).then(() => {
                      setCopied(true);
                      setTimeout(() => setCopied(false), 1500);
                    })
                  }
                >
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
            </div>
          )}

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

          {test.data && (
            <p className="flex flex-wrap items-center gap-2 text-sm" role="status">
              <Badge tone={test.data.ok ? 'success' : 'danger'}>{test.data.ok ? tr('connected') : tr('testFailed')}</Badge>
              <span className="min-w-0 text-pretty text-muted">{test.data.message}</span>
            </p>
          )}

          <div className="-mx-4 flex flex-wrap justify-end gap-2 border-t border-border-faint px-4 pt-4">
            {(i.configured || i.enabled) && (
              <Button variant="ghost" className="mr-auto" icon={<Trash2 className="size-4" />} onClick={() => setConfirmRemove(true)}>
                {tr('disconnect')}
              </Button>
            )}
            <Button variant="outline" loading={test.isPending} disabled={!i.available} onClick={() => test.mutate({ slug: i.slug, settings: patch })}>
              {tr('testTheConnection')}
            </Button>
            <Button type="submit" variant="primary" loading={save.isPending} disabled={!i.available || (!dirty && i.configured)}>
              {tr('save')}
            </Button>
          </div>
        </form>
      )}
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
            onError: (err) => toast.error(tr('couldNotDisconnect'), { description: (err as Error).message }),
          })
        }
      />
    </section>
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

/**
 * PLQ-451 (D36): GitHub maps repositories, not projects. The list comes from each project's
 * "Repositories" (Settings → Projects); webhooks from a repository go to its project.
 */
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

/**
 * PLQ-599 (PLQ-596 c1): Sentry maps through the projects, like GitHub. The list is read-only: a
 * repository's Sentry project first, then a project's own; older explicit rows (made here before
 * the move) still go first until they are removed, and removing them is all this list can do.
 */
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
        onError: (err) => toast.error(tr('sentry.couldNotRemoveOlder'), { description: (err as Error).message }),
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
