import { useState } from 'react';
import { Link, useNavigate, useParams } from '@tanstack/react-router';
import { ArrowLeft, ArrowUpCircle, ArrowUpRight, CheckCircle2, Download, FileText, History, LayoutTemplate, Layers, Pencil, Settings2, Trash2, TriangleAlert } from 'lucide-react';
import { ApiError, useSession } from '@/shell';
import { Badge, Button, Collapse, ConfirmDialog, EmptyState, FullPageSpinner, Select, Switch, Tabs, cn, toast, type TabItem } from '@/ui';
import { useItem, usePatchInstallation, useUninstall } from './api';
import { ItemBadges, ItemIcon, KindBadge } from './components';
import { ContentView } from './ContentView';
import { InstallDialog } from './InstallDialog';
import { formatBytes, formatDate, isEditableKind, isCatalogKind, KIND_META } from './lib';
import { SettingsForm } from './SettingsForm';
import { NewChannelFromTemplateDialog } from './templates/NewChannelFromTemplate';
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

function ItemDetail({ item, onVersion }: { item: CatalogItemDetail; onVersion: (v: string | undefined) => void }) {
  const { hasRole } = useSession();
  const navigate = useNavigate();
  const isAdmin = hasRole('admin');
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

  const tabs: TabItem<Tab>[] = [
    { id: 'overview', label: tr('description'), icon: <FileText /> },
    { id: 'deps', label: tr('dependencies'), icon: <Layers />, badge: item.dependencies.length ? <Badge>{item.dependencies.length}</Badge> : undefined },
    { id: 'changelog', label: tr('changes'), icon: <History />, badge: item.changelogSinceInstalled.length ? <Badge tone="warning">{item.changelogSinceInstalled.length}</Badge> : undefined },
    { id: 'files', label: tr('files'), icon: <FileText /> },
    ...(hasSettings && isAdmin ? [{ id: 'settings' as const, label: tr('settings'), icon: <Settings2 /> }] : []),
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

  return (
    <div className="mx-auto w-full max-w-5xl px-4 py-4 sm:px-6 sm:py-6">
      <button type="button" onClick={() => void navigate({ to: '/marketplace', search: { tab: item.kind } })} className="mb-4 inline-flex items-center gap-1 text-sm text-muted hover:text-fg">
        <ArrowLeft className="size-4" />
        {KIND_META[item.kind].plural}
      </button>

      <header className="flex flex-col gap-4 sm:flex-row sm:items-start">
        <ItemIcon kind={item.kind} icon={item.icon} slug={item.slug} size="lg" />
        <div className="min-w-0 flex-1 space-y-2">
          <div>
            <h1 className="text-xl font-semibold sm:text-2xl">{item.name}</h1>
            <p className="font-mono text-xs text-subtle">
              {item.slug} · {item.author}
              {typeof item.manifest.license === 'string' ? ` · ${item.manifest.license}` : ''}
            </p>
          </div>
          <p className="text-sm text-muted">{item.description}</p>
          <div className="flex flex-wrap items-center gap-1.5">
            <KindBadge kind={item.kind} />
            <Badge>{item.category}</Badge>
            <ItemBadges item={item} />
            {item.tags.map((t) => (
              <Badge key={t} className="bg-transparent text-subtle">
                #{t}
              </Badge>
            ))}
          </div>
        </div>

        <div className="flex w-full flex-col gap-2 rounded-xl border border-border bg-surface p-3 sm:w-64">
          <label className="text-xs text-muted" htmlFor="mk-version">
            {tr('version')}
          </label>
          <Select id="mk-version" value={item.version} onChange={(e) => onVersion(e.target.value === item.latestVersion ? undefined : e.target.value)}>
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
              <div className="flex items-start gap-1.5 text-sm">
                <CheckCircle2 className="mt-0.5 size-4 shrink-0 text-success" />
                <div>
                  <p>{tr('installedVersion', { version: installed.version })}</p>
                  {!installed.explicit && <p className="text-xs text-muted">{tr('asADependencyOfAnother')}</p>}
                </div>
              </div>
              {isAdmin && (item.updateAvailable || (viewingOther && item.version !== installed.version)) && (
                <Button variant="primary" icon={<ArrowUpCircle className="size-4" />} onClick={() => setDialog('update')}>
                  {viewingOther ? tr('changeTo', { version: item.version }) : tr('updateTo', { version: item.latestVersion })}
                </Button>
              )}
              {isAdmin && (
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
                  search={{ tab: 'automations-integrations' } as never}
                  className="inline-flex items-center justify-center gap-1.5 text-sm font-medium text-link hover:text-link-hover hover:underline"
                >
                  <Settings2 className="size-3.5" aria-hidden />
                  {tr('appSettingsInIntegrations')}
                  <ArrowUpRight className="size-3.5" aria-hidden />
                </Link>
              )}
              {isAdmin && (
                <Button variant="ghost" className="text-danger" icon={<Trash2 className="size-4" />} onClick={() => setDialog('uninstall')}>
                  {tr('uninstall')}
                </Button>
              )}
            </>
          ) : isAdmin ? (
            <Button variant="primary" icon={<Download className="size-4" />} disabled={!item.installable} onClick={() => setDialog('install')}>
              {item.installable ? tr('install2') : tr('comingSoon')}
            </Button>
          ) : (
            <p className="text-xs text-muted">{tr('anOrganizationAdminCanInstall')}</p>
          )}
          {item.kind === 'channel-template' && installed?.enabled && (
            <Button variant={item.updateAvailable ? 'outline' : 'primary'} icon={<LayoutTemplate className="size-4" />} onClick={() => setDialog('channel')}>
              {tr('createChannel')}
            </Button>
          )}
          {item.orgItemId && isEditableKind(item.kind) && (
            <Link to="/marketplace/edit/$id" params={{ id: item.orgItemId }} className="inline-flex items-center justify-center gap-1.5 text-sm text-accent-hover hover:underline dark:text-accent">
              <Pencil className="size-3.5" />
              {tr('editInMine')}
            </Link>
          )}
        </div>
      </header>

      <Tabs className="mt-6" items={tabs} value={tab} onChange={setTab} />
      <div className="py-5">
        {tab === 'overview' && <ContentView item={item} />}
        {tab === 'deps' && <DependenciesTab item={item} />}
        {tab === 'changelog' && <ChangelogTab item={item} />}
        {tab === 'files' && <FilesTab item={item} />}
        {tab === 'settings' && hasSettings && <SettingsForm kind={item.kind} slug={item.slug} />}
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
            if (item.kind === 'automation' && dialog === 'install' && isAdmin) setTab('settings');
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
    <div className="grid gap-6 md:grid-cols-2">
      <section>
        <h3 className="mb-2 text-sm font-semibold">{tr('requires')}</h3>
        {item.dependencies.length === 0 ? (
          <p className="text-sm text-muted">{tr('noDependencies')}</p>
        ) : (
          <ul className="divide-y divide-border rounded-xl border border-border bg-surface">
            {item.dependencies.map((d) => (
              <li key={`${d.kind}:${d.slug}`}>
                <Link to="/marketplace/item/$kind/$slug" params={{ kind: d.kind, slug: d.slug }} className="flex items-center gap-3 px-3 py-2.5 hover:bg-surface-2">
                  <ItemIcon kind={d.kind} icon={null} slug={d.slug} size="sm" />
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium">{d.name ?? d.slug}</p>
                    <p className="text-xs text-muted">
                      {KIND_META[d.kind].label} · {d.range === '*' ? tr('anyVersion') : d.range}
                    </p>
                  </div>
                  {!d.available ? <Badge tone="danger">{tr('notInTheCatalog')}</Badge> : d.installedVersion ? <Badge tone="success">{d.installedVersion}</Badge> : <Badge>{tr('toInstall')}</Badge>}
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>
      <section>
        <h3 className="mb-2 text-sm font-semibold">{tr('usedByInstalled')}</h3>
        {item.dependents.length === 0 ? (
          <p className="text-sm text-muted">{tr('noneOfTheInstalledItems')}</p>
        ) : (
          <ul className="divide-y divide-border rounded-xl border border-border bg-surface">
            {item.dependents.map((d) => (
              <li key={`${d.kind}:${d.slug}`}>
                <Link to="/marketplace/item/$kind/$slug" params={{ kind: d.kind, slug: d.slug }} className="flex items-center gap-3 px-3 py-2.5 hover:bg-surface-2">
                  <ItemIcon kind={d.kind} icon={null} slug={d.slug} size="sm" />
                  <span className="flex-1 truncate text-sm">{d.slug}</span>
                  <span className="font-mono text-xs text-muted">{d.version}</span>
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}

function ChangelogTab({ item }: { item: CatalogItemDetail }) {
  const fresh = new Set(item.changelogSinceInstalled.map((c) => c.version));
  if (item.changelog.length === 0) return <p className="text-sm text-muted">{tr('noChangeHistory')}</p>;
  return (
    <ol className="space-y-3">
      {item.changelog.map((c) => (
        <li key={c.version} className={cn('rounded-xl border bg-surface p-3', fresh.has(c.version) ? 'border-accent/50' : 'border-border')}>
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
      <ul className="divide-y divide-border rounded-xl border border-border bg-surface">
        {item.files.map((f) => (
          <li key={f.path}>
            <button
              type="button"
              className="flex w-full items-center gap-3 px-3 py-2.5 text-left hover:bg-surface-2 disabled:cursor-default"
              disabled={f.content === null}
              onClick={() => setOpen(open === f.path ? null : f.path)}
              aria-expanded={open === f.path}
            >
              <FileText className="size-4 text-muted" />
              <span className="flex-1 truncate font-mono text-sm">{f.path}</span>
              <span className="text-xs text-muted">{formatBytes(f.size)}</span>
            </button>
            <Collapse open={open === f.path && f.content !== null}>
              <pre className="max-h-[60vh] overflow-auto border-t border-border bg-surface-2 p-3 font-mono text-xs scrollbar-thin">{f.content}</pre>
            </Collapse>
          </li>
        ))}
      </ul>
    </div>
  );
}
