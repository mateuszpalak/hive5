import { useState } from 'react';
import { Link, useNavigate, useParams } from '@tanstack/react-router';
import { ArrowUpCircle, ChevronLeft, Download, LayoutTemplate, Pencil, TriangleAlert } from 'lucide-react';
import { ApiError, useSession, useBreadcrumbTail } from '@/shell';
import { Badge, Button, ConfirmDialog, EmptyState, FullPageSpinner, Tabs, toast, type TabItem } from '@/ui';
import { useItem, useUninstall } from './api';
import { ItemBadges, ItemIcon, KindBadge } from './components';
import { ContentView } from './ContentView';
import { InstallDialog } from './InstallDialog';
import { ItemInspector, useItemAccess } from './ItemInspector';
import { ChangelogTab, DependenciesTab, FilesTab } from './item-tabs';
import { isEditableKind, isCatalogKind, KIND_META } from './lib';
import { SettingsForm } from './SettingsForm';
import { NewChannelFromTemplateDialog } from './templates/NewChannelFromTemplate';
import type { CatalogItemDetail } from './types';
import { marketplaceMessages } from './messages';
import { errorMessage, optionalErrorMessage } from '@hive/contracts';

const { t: tr } = marketplaceMessages;

type Tab = 'overview' | 'deps' | 'changelog' | 'files' | 'settings';

export function ItemPage() {
  const { kind, slug } = useParams({ strict: false }) as { kind: string; slug: string };
  const [version, setVersion] = useState<string | undefined>(undefined);
  const q = useItem(kind, slug, version);
  useBreadcrumbTail(q.data?.name);
  if (!isCatalogKind(kind)) return <EmptyState className="h-full" title={tr('unknownItemKind')} />;
  if (q.isLoading && !q.data) return <FullPageSpinner />;
  if (q.error || !q.data) {
    return (
      <EmptyState
        className="h-full"
        icon={<TriangleAlert />}
        title={tr('itemNotFound')}
        description={optionalErrorMessage(q.error)}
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

export function ItemDetail({ item, onVersion }: { item: CatalogItemDetail; onVersion: (v: string | undefined) => void }) {
  const { hasRole } = useSession();
  const navigate = useNavigate();
  const isAdmin = hasRole('admin');
  const appSettingsElsewhere = item.kind === 'app';
  const [tab, setTab] = useState<Tab>(() =>
    typeof window !== 'undefined' && !appSettingsElsewhere && new URLSearchParams(window.location.search).get('tab') === 'settings' ? 'settings' : 'overview',
  );
  const [dialog, setDialog] = useState<null | 'install' | 'update' | 'uninstall' | 'channel'>(null);
  const uninstall = useUninstall();
  const installed = item.installed;
  const viewingOther = item.version !== item.latestVersion;
  const hasSettings = installed && (item.kind === 'provider' || item.kind === 'automation');
  const access = useItemAccess(item);
  const { canInstall, canUpdate: mayUpdate, canConfigure } = access;

  const tabs: TabItem<Tab>[] = [
    { id: 'overview', label: tr('description') },
    { id: 'deps', label: tr('dependencies'), badge: item.dependencies.length ? <Badge>{item.dependencies.length}</Badge> : undefined },
    { id: 'changelog', label: tr('changes'), badge: item.changelogSinceInstalled.length ? <Badge tone="working">{item.changelogSinceInstalled.length}</Badge> : undefined },
    { id: 'files', label: tr('files') },
    ...(hasSettings && canConfigure ? [{ id: 'settings' as const, label: tr('settings') }] : []),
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
            description: errorMessage(err),
            ...(err instanceof ApiError && err.code === 'conflict' && isAdmin ? { action: { label: tr('uninstallAnyway'), onClick: () => doUninstall(true) } } : {}),
          });
        },
      },
    );

  const canUpdate = mayUpdate && (item.updateAvailable || (viewingOther && item.version !== installed?.version));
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
      <Button variant={item.updateAvailable ? 'secondary' : 'primary'} icon={<LayoutTemplate className="size-4" />} onClick={() => setDialog('channel')}>
        {tr('createChannel')}
      </Button>
    ) : null;
  const editLink =
    item.orgItemId && isEditableKind(item.kind) ? (
      <Button variant="secondary" icon={<Pencil className="size-4" />} onClick={() => void navigate({ to: '/marketplace/edit/$id', params: { id: item.orgItemId! } })}>
        {tr('editInMine')}
      </Button>
    ) : null;

  return (
    <div className="grid min-h-full lg:grid-cols-[minmax(0,1fr)_300px] lg:grid-rows-[auto_1fr]">
      <header data-page-header className="flex min-w-0 flex-col gap-4 px-4 pt-5 sm:px-10 sm:pt-6 lg:col-start-1 lg:row-start-1">
        <button type="button" onClick={() => void navigate({ to: '/marketplace', search: { tab: item.kind } })} className="inline-flex w-fit items-center gap-1 text-small text-muted hover:text-ink">
          <ChevronLeft className="size-3.5" aria-hidden />
          {KIND_META[item.kind].plural}
        </button>
        <div className="flex flex-wrap items-start gap-x-4 gap-y-3">
          <ItemIcon kind={item.kind} icon={item.icon} slug={item.slug} size="lg" />
          <div className="min-w-[min(14rem,60%)] flex-1">
            <h1 className="text-xl break-words sm:text-2xl">{item.name}</h1>
            <p className="mt-0.5 truncate font-mono text-small text-subtle">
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
        {item.description && <p className="max-w-[680px] text-base text-pretty text-muted">{item.description}</p>}
        <div className="flex flex-wrap items-center gap-1.5">
          <KindBadge kind={item.kind} />
          <Badge tone="tag" className="font-mono">
            {item.version}
          </Badge>
          <Badge tone="tag">{item.category}</Badge>
          <ItemBadges item={item} />
          {item.tags.map((t) => (
            <Badge key={t} tone="tag">
              #{t}
            </Badge>
          ))}
        </div>
      </header>

      <aside className="mt-6 border-y border-line bg-panel p-4 sm:px-10 lg:col-start-2 lg:row-span-2 lg:row-start-1 lg:mt-0 lg:border-y-0 lg:border-l lg:p-[18px]">
        <ItemInspector item={item} access={access} isAdmin={isAdmin} onVersion={onVersion} onUninstall={() => setDialog('uninstall')} />
      </aside>

      <div className="min-w-0 px-4 pt-4 pb-8 sm:px-10 lg:col-start-1 lg:row-start-2">
        <Tabs variant="segmented" className="max-w-full" items={tabs} value={tab} onChange={setTab} />
        <div className="py-5">
          {tab === 'overview' && <ContentView item={item} />}
          {tab === 'deps' && <DependenciesTab item={item} />}
          {tab === 'changelog' && <ChangelogTab item={item} />}
          {tab === 'files' && <FilesTab item={item} />}
          {tab === 'settings' && hasSettings && canConfigure && <SettingsForm kind={item.kind} slug={item.slug} />}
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
            if (item.kind === 'automation' && dialog === 'install') setTab('settings');
          }}
          {...(viewingOther ? { version: item.version } : {})}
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
