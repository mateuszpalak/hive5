import { useState } from 'react';
import { Link, useNavigate, useParams } from '@tanstack/react-router';
import { ArrowLeft, ArrowUpCircle, ArrowUpRight, CheckCircle2, Download, FileText, History, LayoutTemplate, Layers, Pencil, Settings2, Trash2, TriangleAlert } from 'lucide-react';
import { ApiError, useSession } from '@/shell';
import { Badge, Button, Collapse, ConfirmDialog, EmptyState, FullPageSpinner, ListEmpty, ListGroup, ListRow, ListSection, Select, SettingsWell, Switch, Tabs, toast, type TabItem } from '@/ui';
import { useItem, usePatchInstallation, useUninstall } from './api';
import { ItemBadges, ItemIcon, KindBadge } from './components';
import { ContentView } from './ContentView';
import { InstallDialog } from './InstallDialog';
import { formatBytes, formatDate, isEditableKind, isCatalogKind, KIND_META } from './lib';
import { SettingsForm } from './SettingsForm';
import { NewChannelFromTemplateDialog } from './templates/NewChannelFromTemplate';
import { canConfigureInstallation, canInstallMarketplaceItem, canManageInstallation, isAdminOnlyItem, useMarketplaceActor } from './permissions';
import type { CatalogItemDetail } from './types';
import { marketplaceMessages } from './messages';

const { t: tr } = marketplaceMessages;

type Tab = 'overview' | 'deps' | 'changelog' | 'files' | 'settings';

export function ItemPage() {
  const { kind, slug } = useParams({ strict: false }) as { kind: string; slug: string };
  const [version, setVersion] = useState<string | undefined>(undefined);
  const q = useItem(kind, slug, version);
  if (!isCatalogKind(kind)) return <EmptyState className="h-full" title={tr('unknownItemKind')} />;
  if (q.isLoading && !q.data) return <FullPageSpinner />;
  if (q.error || !q.data) {
    return (
      <EmptyState
        className="h-full"
        icon={<TriangleAlert />}
        title={tr('itemNotFound')}
        description={(q.error as Error | null)?.message}
        action={
          <Link to="/marketplace" className="text-sm text-accent-hover hover:underline dark:text-accent">
            {tr('backToTheMarketplace')}
          </Link>
        }
      />
    );
  }
  return <ItemDetail item={q.data} onVersion={setVersion} />;
}

/** PLQ-637: built-in apps whose settings are their own Settings tab (not the Integrations list) */
const SETTINGS_TAB_OF_APP: Readonly<Record<string, string>> = { tailscale: 'tailscale' };

export function ItemDetail({ item, onVersion }: { item: CatalogItemDetail; onVersion: (v: string | undefined) => void }) {
  const { hasRole } = useSession();
  const navigate = useNavigate();
  const isAdmin = hasRole('admin');
  const actor = useMarketplaceActor();
  // PLQ-599 (PLQ-596 d1): an app's settings live only in Settings → Integrations; its page keeps
  // install, uninstall, on/off and the version, and links there instead of a "Settings" tab
  const appSettingsElsewhere = item.kind === 'app';
  // ?tab=settings (link from the "needs configuration" banner of an automation)
  const [tab, setTab] = useState<Tab>(() =>
    typeof window !== 'undefined' && !appSettingsElsewhere && new URLSearchParams(window.location.search).get('tab') === 'settings' ? 'settings' : 'overview',
  );
  const [dialog, setDialog] = useState<null | 'install' | 'update' | 'uninstall' | 'channel'>(null);
  const uninstall = useUninstall();
  const patch = usePatchInstallation();
  const installed = item.installed;
  const viewingOther = item.version !== item.latestVersion;
  const hasSettings = installed && (item.kind === 'provider' || item.kind === 'automation');
  // D74: members install and update (providers: admins); the installer or an admin turns it off or
  // uninstalls it; app and provider settings (org credentials) stay admin only
  const canInstall = canInstallMarketplaceItem(actor.role, item);
  const adminOnly = isAdminOnlyItem(item);
  const canManage = !!installed && canManageInstallation(actor, installed);
  const canConfigure = !!installed && canConfigureInstallation(actor, installed);

  const tabs: TabItem<Tab>[] = [
    { id: 'overview', label: tr('description'), icon: <FileText /> },
    { id: 'deps', label: tr('dependencies'), icon: <Layers />, badge: item.dependencies.length ? <Badge>{item.dependencies.length}</Badge> : undefined },
    { id: 'changelog', label: tr('changes'), icon: <History />, badge: item.changelogSinceInstalled.length ? <Badge tone="warning">{item.changelogSinceInstalled.length}</Badge> : undefined },
    { id: 'files', label: tr('files'), icon: <FileText /> },
    ...(hasSettings && canConfigure ? [{ id: 'settings' as const, label: tr('settings'), icon: <Settings2 /> }] : []),
  ];

  const doUninstall = (force = false) =>
    uninstall.mutate(
      { kind: item.kind, slug: item.slug, force },
      {
        onSuccess: (res) => {
          const others = res.removed.filter((r) => r.slug !== item.slug);
          toast.success(tr('uninstalled', { name: item.name }), {
            description: others.length ? tr('unusedDependenciesWereRemovedToo', { value: others.map((o) => o.slug).join(', ') }) : undefined,
          });
          setDialog(null);
        },
        onError: (err) => {
          setDialog(null);
          toast.error(tr('cannotUninstall'), {
            description: (err as Error).message,
            ...(err instanceof ApiError && err.code === 'conflict' && isAdmin ? { action: { label: tr('uninstallAnyway'), onClick: () => doUninstall(true) } } : {}),
          });
        },
      },
    );

  // the header's actions (D61, D63): the main action rightmost (Install, or Update / change version), "Create channel" and "Edit in Mine" before it
  const canUpdate = !!installed && canInstall && (item.updateAvailable || (viewingOther && item.version !== installed.version));
  const primary = installed ? (
    canUpdate ? (
      <Button variant="primary" icon={<ArrowUpCircle className="size-4" />} onClick={() => setDialog('update')}>
        {viewingOther ? tr('changeTo', { version: item.version }) : tr('updateTo', { version: item.latestVersion })}
      </Button>
    ) : null
  ) : canInstall ? (
    <Button variant="primary" icon={<Download className="size-4" />} disabled={!item.installable} onClick={() => setDialog('install')}>
      {item.installable ? tr('install2') : tr('comingSoon')}
    </Button>
  ) : null;
  const createChannel =
    item.kind === 'channel-template' && installed?.enabled ? (
      <Button variant={item.updateAvailable ? 'outline' : 'primary'} icon={<LayoutTemplate className="size-4" />} onClick={() => setDialog('channel')}>
        {tr('createChannel')}
      </Button>
    ) : null;
  const editLink =
    item.orgItemId && isEditableKind(item.kind) ? (
      <Button variant="outline" icon={<Pencil className="size-4" />} onClick={() => void navigate({ to: '/marketplace/edit/$id', params: { id: item.orgItemId! } })}>
        {tr('editInMine')}
      </Button>
    ) : null;

  return (
    <div className="mx-auto w-full max-w-5xl px-4 py-4 sm:px-6 sm:py-6">
      <button type="button" onClick={() => void navigate({ to: '/marketplace', search: { tab: item.kind } })} className="mb-4 inline-flex items-center gap-1 text-sm text-muted hover:text-fg">
        <ArrowLeft className="size-4" />
        {KIND_META[item.kind].plural}
      </button>

      {/* the page header pattern, flat (D69, like the agent page): the item's icon, name, author, chips; the main action on the right */}
      <header data-page-header className="space-y-3">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-3">
          <ItemIcon kind={item.kind} icon={item.icon} slug={item.slug} size="lg" />
          {/* phones: the name keeps its room, the actions wrap to the next row */}
          <div className="min-w-[min(14rem,60%)] flex-1">
            <h1 className="text-lg font-semibold break-words sm:text-xl">{item.name}</h1>
            <p className="truncate font-mono text-xs text-muted">
              {item.slug} · {item.author}
              {typeof item.manifest.license === 'string' ? ` · ${item.manifest.license}` : ''}
            </p>
          </div>
          {(editLink || createChannel || primary) && (
            <div className="flex flex-wrap items-center gap-2">
              {editLink}
              {createChannel}
              {primary}
            </div>
          )}
        </div>
        {item.description && <p className="max-w-3xl text-sm text-pretty text-muted">{item.description}</p>}
        <div className="flex flex-wrap items-center gap-1.5">
          <KindBadge kind={item.kind} />
          <Badge className="font-mono">{item.version}</Badge>
          <Badge>{item.category}</Badge>
          <ItemBadges item={item} />
          {item.tags.map((t) => (
            <Badge key={t} className="bg-transparent text-subtle">
              #{t}
            </Badge>
          ))}
        </div>
      </header>

      <div className="mt-8 grid gap-8 lg:grid-cols-[minmax(0,1fr)_18rem] lg:items-start">
        {/* the version and the installation: a well beside the tabs on wide screens, above them on narrow ones */}
        <aside className="lg:col-start-2 lg:row-start-1">
          <ListSection title={tr('version')}>
            <SettingsWell
              actionsStart={
                canManage ? (
                  <Button size="sm" variant="ghost" className="text-danger" icon={<Trash2 className="size-3.5" />} onClick={() => setDialog('uninstall')}>
                    {tr('uninstall')}
                  </Button>
                ) : undefined
              }
            >
              <Select id="mk-version" aria-label={tr('version')} value={item.version} onChange={(e) => onVersion(e.target.value === item.latestVersion ? undefined : e.target.value)}>
                {item.versions.map((v) => (
                  <option key={v} value={v}>
                    {v}
                    {v === item.latestVersion ? tr('latestSuffix') : ''}
                    {v === installed?.version ? ' ✓' : ''}
                  </option>
                ))}
              </Select>
              {installed ? (
                <>
                  <div className="flex items-start gap-2 text-sm">
                    <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-success" aria-hidden />
                    <div>
                      <p>{tr('installedVersion', { version: installed.version })}</p>
                      {!installed.explicit && <p className="text-xs text-muted">{tr('asADependencyOfAnother')}</p>}
                    </div>
                  </div>
                  {canManage && (
                    <div className="flex items-center justify-between gap-2 text-sm">
                      <span>{tr('on')}</span>
                      <Switch
                        checked={installed.enabled}
                        label={tr('on')}
                        disabled={patch.isPending}
                        onChange={(enabled) =>
                          patch.mutate({ kind: item.kind, slug: item.slug, enabled }, { onError: (err) => toast.error(tr('couldNotChange'), { description: (err as Error).message }) })
                        }
                      />
                    </div>
                  )}
                  {isAdmin && appSettingsElsewhere && (
                    <Link
                      to="/settings"
                      search={{ tab: SETTINGS_TAB_OF_APP[item.slug] ?? 'automations-integrations' } as never}
                      className="inline-flex items-center gap-1.5 text-sm font-medium text-link hover:text-link-hover hover:underline"
                    >
                      <Settings2 className="size-3.5" aria-hidden />
                      {tr('appSettingsInIntegrations')}
                      <ArrowUpRight className="size-3.5" aria-hidden />
                    </Link>
                  )}
                  {!isAdmin && appSettingsElsewhere && <p className="text-xs text-muted">{tr('appCredentialsByAdmin')}</p>}
                  {!canManage && <p className="text-xs text-muted">{adminOnly ? tr('itemManagedByAdmins') : tr('managedByInstallerOrAdmin')}</p>}
                </>
              ) : (
                !canInstall && <p className="text-xs text-muted">{item.kind === 'provider' ? tr('providersAreInstalledByAdmins') : tr('itemManagedByAdmins')}</p>
              )}
            </SettingsWell>
          </ListSection>
        </aside>

        <div className="min-w-0 lg:col-start-1 lg:row-start-1">
          <Tabs items={tabs} value={tab} onChange={setTab} />
          <div className="py-5">
            {tab === 'overview' && <ContentView item={item} />}
            {tab === 'deps' && <DependenciesTab item={item} />}
            {tab === 'changelog' && <ChangelogTab item={item} />}
            {tab === 'files' && <FilesTab item={item} />}
            {tab === 'settings' && hasSettings && canConfigure && <SettingsForm kind={item.kind} slug={item.slug} />}
          </div>
        </div>
      </div>

      {(dialog === 'install' || dialog === 'update') && (
        <InstallDialog
          open
          onClose={() => setDialog(null)}
          kind={item.kind}
          slug={item.slug}
          name={item.name}
          mode={dialog}
          onDone={() => {
            // the person who just installed an automation is the one who configures it (D74)
            if (item.kind === 'automation' && dialog === 'install') setTab('settings');
          }}
          {...(dialog === 'update' && viewingOther ? { version: item.version } : dialog === 'install' && viewingOther ? { version: item.version } : {})}
        />
      )}
      {item.kind === 'channel-template' && <NewChannelFromTemplateDialog open={dialog === 'channel'} onClose={() => setDialog(null)} initialSlug={item.slug} />}
      <ConfirmDialog
        open={dialog === 'uninstall'}
        onClose={() => setDialog(null)}
        onConfirm={() => doUninstall()}
        loading={uninstall.isPending}
        danger
        title={tr('uninstall2', { name: item.name })}
        description={item.dependents.length ? tr('usedByUninstallThoseItems', { value: item.dependents.map((d) => d.slug).join(', ') }) : tr('theItemDisappearsFromThe')}
        confirmLabel={tr('uninstall')}
      />
    </div>
  );
}

function DependenciesTab({ item }: { item: CatalogItemDetail }) {
  return (
    <div className="grid gap-8 md:grid-cols-2 md:items-start">
      <ListSection title={tr('requires')}>
        {item.dependencies.length === 0 ? (
          <ListEmpty>{tr('noDependencies')}</ListEmpty>
        ) : (
          <ListGroup aria-label={tr('requires')}>
            {item.dependencies.map((d) => (
              <ListRow
                key={`${d.kind}:${d.slug}`}
                to="/marketplace/item/$kind/$slug"
                params={{ kind: d.kind, slug: d.slug }}
                leading={<ItemIcon kind={d.kind} icon={null} slug={d.slug} size="sm" />}
                title={d.name ?? d.slug}
                description={`${KIND_META[d.kind].label} · ${d.range === '*' ? tr('anyVersion') : d.range}`}
                meta={!d.available ? <Badge tone="danger">{tr('notInTheCatalog')}</Badge> : d.installedVersion ? <Badge tone="success">{d.installedVersion}</Badge> : <Badge>{tr('toInstall')}</Badge>}
              />
            ))}
          </ListGroup>
        )}
      </ListSection>
      <ListSection title={tr('usedByInstalled')}>
        {item.dependents.length === 0 ? (
          <ListEmpty>{tr('noneOfTheInstalledItems')}</ListEmpty>
        ) : (
          <ListGroup aria-label={tr('usedByInstalled')}>
            {item.dependents.map((d) => (
              <ListRow
                key={`${d.kind}:${d.slug}`}
                to="/marketplace/item/$kind/$slug"
                params={{ kind: d.kind, slug: d.slug }}
                leading={<ItemIcon kind={d.kind} icon={null} slug={d.slug} size="sm" />}
                title={d.slug}
                meta={<span className="font-mono">{d.version}</span>}
              />
            ))}
          </ListGroup>
        )}
      </ListSection>
    </div>
  );
}

function ChangelogTab({ item }: { item: CatalogItemDetail }) {
  const fresh = new Set(item.changelogSinceInstalled.map((c) => c.version));
  if (item.changelog.length === 0) return <ListEmpty>{tr('noChangeHistory')}</ListEmpty>;
  return (
    // one grouped list (D69): a version new since mine says so with a chip, never with a honey stroke
    <ol data-list-group className="divide-y divide-border-faint overflow-hidden rounded-xl bg-fill">
      {item.changelog.map((c) => (
        <li key={c.version} className="px-4 py-3">
          <div className="flex flex-wrap items-center gap-2">
            <span className="font-mono text-sm font-semibold">{c.version}</span>
            {c.date && <span className="text-xs text-muted">{formatDate(c.date)}</span>}
            {fresh.has(c.version) && <Badge tone="warning">{tr('newSinceYourVersion')}</Badge>}
            {c.version === item.installed?.version && <Badge tone="success">{tr('installed3')}</Badge>}
          </div>
          <p className="mt-1 text-sm whitespace-pre-wrap text-muted">{c.notes}</p>
        </li>
      ))}
    </ol>
  );
}

function FilesTab({ item }: { item: CatalogItemDetail }) {
  const [open, setOpen] = useState<string | null>(null);
  return (
    <div className="space-y-3">
      <p className="text-xs break-all text-muted">
        {tr('versionSha256')} {item.version}: <code className="font-mono text-fg">{item.sha256}</code>
      </p>
      <ul data-list-group className="divide-y divide-border-faint overflow-hidden rounded-xl bg-fill">
        {item.files.map((f) => (
          <li key={f.path}>
            <button
              type="button"
              className="flex min-h-11 w-full items-center gap-3 px-4 py-2.5 text-left transition-colors duration-(--motion-exit) hover:bg-hover disabled:cursor-default disabled:hover:bg-transparent motion-reduce:transition-none"
              disabled={f.content === null}
              onClick={() => setOpen(open === f.path ? null : f.path)}
              aria-expanded={open === f.path}
            >
              <FileText className="size-4 text-muted" />
              <span className="flex-1 truncate font-mono text-sm">{f.path}</span>
              <span className="text-xs text-muted">{formatBytes(f.size)}</span>
            </button>
            <Collapse open={open === f.path && f.content !== null}>
              {/* nested in the well: the surface with a faint stroke (D69) */}
              <pre className="mx-3 mb-3 max-h-[60vh] overflow-auto rounded-lg border border-border-faint bg-surface p-3 font-mono text-xs scrollbar-thin">{f.content}</pre>
            </Collapse>
          </li>
        ))}
      </ul>
    </div>
  );
}
