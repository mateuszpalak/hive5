import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useSearch } from '@tanstack/react-router';
import { ArrowUpCircle, PackageCheck, Pencil, Plus, Search, Trash2, Users } from 'lucide-react';
import { useDebounced } from '@/shell';
import { Badge, Button, cn, ConfirmDialog, EmptyState, ListEmpty, ListGroup, ListRow, Menu, NavTabs, PageHeader, SectionToolbar, Spinner, Switch, Tabs, toast, type NavTabItem } from '@/ui';
import { useDeleteOrgItem, useInstallations, useItems, useNewOrgItemVersion, useOrgItems, usePatchInstallation } from './api';
import { ItemIcon, SectionTitle } from './components';
import { ItemCard } from './ItemCard';
import { InstallDialog } from './InstallDialog';
import { canManageInstallation, canUpdateInstallation, useMarketplaceActor } from './permissions';
import { filterItems, isEditableKind, KIND_META, KIND_ORDER } from './lib';
import { useMarketplaceTabs, type MarketplaceTab } from './tabs';
import { NewChannelFromTemplateButton } from './templates/NewChannelFromTemplate';
import type { InstallationView, OrgItemSummary, CatalogKind } from './types';
import { marketplaceMessages } from './messages';
import { browseMessages } from './browse.messages';
import { errorMessage } from '@hive/contracts';

const { t: tr } = marketplaceMessages;

export type { MarketplaceTab };
export interface MarketplaceSearch {
  tab?: MarketplaceTab;
  q?: string;
}

const TABS: MarketplaceTab[] = ['all', ...KIND_ORDER, 'installed', 'updates', 'mine'];

export function validateMarketplaceSearch(search: Record<string, unknown>): MarketplaceSearch {
  const tab = typeof search['tab'] === 'string' && (TABS as string[]).includes(search['tab']) ? (search['tab'] as MarketplaceTab) : undefined;
  const q = typeof search['q'] === 'string' && search['q'].trim() ? search['q'] : undefined;
  return { ...(tab ? { tab } : {}), ...(q ? { q } : {}) };
}

export function MarketplacePage() {
  const search = useSearch({ strict: false }) as MarketplaceSearch;
  const navigate = useNavigate();
  const tab: MarketplaceTab = search.tab ?? 'all';
  const [query, setQuery] = useState(search.q ?? '');
  const debounced = useDebounced(query.trim(), 250);
  const installations = useInstallations();

  useEffect(() => {
    if ((search.q ?? '') !== debounced) void navigate({ to: '/marketplace', search: { ...search, ...(debounced ? { q: debounced } : { q: undefined }) }, replace: true });
  }, [debounced]); // eslint-disable-line react-hooks/exhaustive-deps

  const tabs: NavTabItem<MarketplaceTab>[] = useMarketplaceTabs().map((t) => ({
    ...t,
    to: '/marketplace',
    search: { ...(t.id !== 'all' ? { tab: t.id } : {}), ...(search.q ? { q: search.q } : {}) },
  }));

  return (
    <div className="flex min-h-full flex-col">
      <PageHeader
        size="lg"
        title={pageTitle(tab)}
        description={isKindTab(tab) ? KIND_META[tab].description : tr('agentsSkillsAppsWorkflowsAutomations')}
        actions={
          <>
            {tab === 'channel-template' && <NewChannelFromTemplateButton />}
            <CreateMenu />
          </>
        }
      />
      <NavTabs<MarketplaceTab> label={tr('categories')} value={tab} items={tabs} className="md:hidden" />
      <SectionToolbar search={{ value: query, onChange: setQuery, placeholder: tr('searchTheMarketplace2'), label: tr('searchTheMarketplace'), hint: tr('searchByNameDescriptionOr') }} />
      <div className="mx-auto w-full max-w-6xl flex-1 px-4 py-5 sm:px-6">
        {tab === 'installed' || tab === 'updates' ? (
          <InstalledTab query={debounced} installations={installations.data} loading={installations.isLoading} onlyUpdates={tab === 'updates'} />
        ) : tab === 'mine' ? (
          <MineTab query={debounced} />
        ) : (
          <BrowseTab kind={tab === 'all' ? undefined : tab} query={debounced} liveQuery={query} />
        )}
      </div>
    </div>
  );
}

function isKindTab(tab: MarketplaceTab): tab is CatalogKind {
  return tab !== 'all' && tab !== 'installed' && tab !== 'updates' && tab !== 'mine';
}

function pageTitle(tab: MarketplaceTab): string {
  if (isKindTab(tab)) return KIND_META[tab].plural;
  if (tab === 'installed') return tr('installed4');
  if (tab === 'updates') return browseMessages.t('updatesTab');
  if (tab === 'mine') return tr('mine');
  return 'Marketplace';
}

function CreateMenu() {
  const navigate = useNavigate();
  return (
    <Menu
      align="end"
      trigger={(props) => (
        <Button {...props} variant="secondary" icon={<Plus className="size-4" />} aria-label={tr('newSkillOrRules')}>
          <span className="hidden sm:inline">{tr('newSkillOrRules')}</span>
        </Button>
      )}
      items={[
        { label: 'Skill (SKILL.md)', icon: <KindIcon kind="skill" />, onSelect: () => void navigate({ to: '/marketplace/create/$kind', params: { kind: 'skill' } }) },
        { label: tr('rulesGuideline'), icon: <KindIcon kind="guideline" />, onSelect: () => void navigate({ to: '/marketplace/create/$kind', params: { kind: 'guideline' } }) },
      ]}
    />
  );
}

function KindIcon({ kind }: { kind: CatalogKind }) {
  const Icon = KIND_META[kind].icon;
  return <Icon className="size-4" />;
}

export const ITEMS_PER_KIND = 3;

function BrowseTab({ kind, query, liveQuery }: { kind: CatalogKind | undefined; query: string; liveQuery: string }) {
  const items = useItems(kind, query);
  const shown = useMemo(() => filterItems(items.data ?? [], liveQuery.trim()), [items.data, liveQuery]);

  if (items.isLoading)
    return (
      <div className="flex justify-center py-12">
        <Spinner />
      </div>
    );
  if (items.error) return <ListEmpty>{`${tr('couldNotLoadTheMarketplace')}: ${errorMessage(items.error)}`}</ListEmpty>;
  if (shown.length === 0) {
    return <ListEmpty icon={<Search />}>{query ? tr('nothingMatches', { query }) : kind ? KIND_META[kind].description : tr('empty')}</ListEmpty>;
  }

  if (!kind && !query) {
    return (
      <div className="space-y-8">
        {KIND_ORDER.map((k) => {
          const group = shown.filter((i) => i.kind === k);
          if (!group.length) return null;
          return (
            <section key={k}>
              <SectionTitle
                action={
                  <Link to="/marketplace" search={{ tab: k }} className="text-xs text-link hover:underline">
                    {tr('all', { length: group.length })}
                  </Link>
                }
              >
                {KIND_META[k].plural}
              </SectionTitle>
              <Grid rowsOnPhone>
                {group.slice(0, ITEMS_PER_KIND).map((i) => (
                  <ItemCard key={`${i.kind}:${i.slug}`} item={i} rowOnPhone />
                ))}
              </Grid>
            </section>
          );
        })}
      </div>
    );
  }

  return (
    <div className="space-y-5">
      {kind && !query && <KindBanner kind={kind} />}
      <Grid>
        {shown.map((i) => (
          <ItemCard key={`${i.kind}:${i.slug}`} item={i} showKind={!kind} />
        ))}
      </Grid>
    </div>
  );
}

const KIND_ART: Partial<Record<CatalogKind, string>> = {
  agent: '/marketplace/kind-agents.webp',
  skill: '/marketplace/kind-skills.webp',
  workflow: '/marketplace/kind-workflows.webp',
  automation: '/marketplace/kind-automations.webp',
  app: '/marketplace/kind-apps.webp',
  'channel-template': '/marketplace/kind-channel-templates.webp',
};

function KindBanner({ kind }: { kind: CatalogKind }) {
  const art = KIND_ART[kind];
  if (!art) return null;
  return <img src={art} alt="" draggable={false} data-kind-banner className="aspect-[3/1] w-full rounded-xl border border-line object-cover object-[100%_55%] select-none sm:aspect-[4/1]" />;
}

function Grid({ rowsOnPhone = false, children }: { rowsOnPhone?: boolean; children: React.ReactNode }) {
  return (
    <div
      className={cn('grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3', rowsOnPhone && 'max-sm:gap-0 max-sm:overflow-hidden max-sm:rounded-xl max-sm:border max-sm:border-line max-sm:bg-panel')}
    >
      {children}
    </div>
  );
}

function InstalledTab({ query, installations, loading, onlyUpdates }: { query: string; installations: InstallationView[] | undefined; loading: boolean; onlyUpdates: boolean }) {
  const actor = useMarketplaceActor();
  const patch = usePatchInstallation();
  const [update, setUpdate] = useState<InstallationView | null>(null);
  const [kindFilter, setKindFilter] = useState<CatalogKind | 'all'>('all');

  if (loading)
    return (
      <div className="flex justify-center py-12">
        <Spinner />
      </div>
    );
  const q = query.toLowerCase();
  const updates = (installations ?? []).filter((i) => i.updateAvailable);
  const shown = onlyUpdates ? updates : (installations ?? []);
  const list = shown.filter((i) => (kindFilter === 'all' || i.kind === kindFilter) && (!q || i.name.toLowerCase().includes(q) || i.slug.includes(q)));

  if (onlyUpdates && installations?.length && !updates.length) {
    return <EmptyState icon={<ArrowUpCircle />} title={browseMessages.t('noUpdates')} description={browseMessages.t('noUpdatesHint')} />;
  }

  if (!installations?.length) {
    return (
      <EmptyState
        icon={<PackageCheck />}
        title={tr('nothingInstalledYet')}
        description={tr('startWithAnAgentIts')}
        action={
          <Link to="/marketplace" search={{ tab: 'agent' }} className="text-sm text-link hover:underline">
            {tr('browseAgents')}
          </Link>
        }
      />
    );
  }

  return (
    <div className="space-y-4">
      {!onlyUpdates && updates.length > 0 && (
        <div role="status" className="flex flex-wrap items-center gap-2 rounded-xl bg-fill px-4 py-2.5 text-sm">
          <ArrowUpCircle className="size-4 text-muted" aria-hidden />
          {tr('updatesAvailable')} {updates.length}
        </div>
      )}
      <Tabs
        variant="pill"
        className="flex-wrap"
        value={kindFilter}
        onChange={setKindFilter}
        items={(['all', ...KIND_ORDER] as const).flatMap((k) => {
          const count = k === 'all' ? shown.length : shown.filter((i) => i.kind === k).length;
          if (k !== 'all' && count === 0) return [];
          return [{ id: k, label: k === 'all' ? tr('all2') : KIND_META[k].plural, badge: <span className="text-subtle tabular-nums">{count}</span> }];
        })}
      />
      {list.length === 0 ? (
        <ListEmpty icon={<Search />}>{tr('noResults')}</ListEmpty>
      ) : (
        <ListGroup>
          {list.map((i) => (
            <ListRow
              key={i.id}
              to="/marketplace/item/$kind/$slug"
              params={{ kind: i.kind, slug: i.slug }}
              leading={<ItemIcon kind={i.kind} icon={i.icon} slug={i.slug} size="sm" />}
              title={i.name}
              description={
                <>
                  {KIND_META[i.kind].label} · <span className="font-mono">{i.version}</span>
                  {!i.explicit && tr('dependency')}
                  {i.source === 'org' && tr('organization')}
                </>
              }
              meta={
                <>
                  {i.updateAvailable &&
                    (canUpdateInstallation(actor, i) ? (
                      <Button size="sm" variant="outline" icon={<ArrowUpCircle className="size-4" />} onClick={() => setUpdate(i)}>
                        {i.latestVersion}
                      </Button>
                    ) : (
                      <Badge tone="warning">
                        {tr('update')} {i.latestVersion}
                      </Badge>
                    ))}
                  <Switch
                    checked={i.enabled}
                    label={i.enabled ? tr('turnOff') : tr('turnOn')}
                    disabled={!canManageInstallation(actor, i) || patch.isPending}
                    onChange={(enabled) => patch.mutate({ kind: i.kind, slug: i.slug, enabled }, { onError: (err) => toast.error(tr('couldNotChange'), { description: errorMessage(err) }) })}
                  />
                </>
              }
            />
          ))}
        </ListGroup>
      )}
      {update && <InstallDialog open onClose={() => setUpdate(null)} kind={update.kind} slug={update.slug} name={update.name} mode="update" />}
    </div>
  );
}

function MineTab({ query }: { query: string }) {
  const items = useOrgItems();
  const navigate = useNavigate();
  const newVersion = useNewOrgItemVersion();
  const del = useDeleteOrgItem();
  const [toDelete, setToDelete] = useState<OrgItemSummary | null>(null);

  if (items.isLoading)
    return (
      <div className="flex justify-center py-12">
        <Spinner />
      </div>
    );
  const q = query.toLowerCase();
  const list = (items.data ?? []).filter((i) => !q || i.name.toLowerCase().includes(q) || i.slug.includes(q));

  const startNewVersion = (i: OrgItemSummary) =>
    newVersion.mutate(
      { kind: i.kind, slug: i.slug, bump: 'minor' },
      {
        onSuccess: (item) => void navigate({ to: '/marketplace/edit/$id', params: { id: item.id } }),
        onError: (err) => toast.error(tr('couldNotCreateAVersion'), { description: errorMessage(err) }),
      },
    );

  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-2">
        {(['skill', 'guideline'] as const).map((k) => {
          const Icon = KIND_META[k].icon;
          return (
            <Link key={k} to="/marketplace/create/$kind" params={{ kind: k }} className="card-quiet flex items-center gap-3 p-4 transition-colors hover:border-border hover:bg-hover">
              <span className="card-quiet-icon">
                <Icon className="size-4" />
              </span>
              <span>
                <span className="block font-medium">{k === 'skill' ? tr('newSkill') : tr('newRules')}</span>
                <span className="block text-sm text-muted">{k === 'skill' ? tr('aProcedureInTheSkill') : tr('workStandardsForPeopleAnd')}</span>
              </span>
            </Link>
          );
        })}
      </div>

      {list.length === 0 ? (
        <ListEmpty icon={<Users />}>{tr('itemsCreatedInTheOrganization')}</ListEmpty>
      ) : (
        <ListGroup>
          {list.map((i) => (
            <ListRow
              key={`${i.kind}:${i.slug}`}
              {...(i.latestPublished ? ({ to: '/marketplace/item/$kind/$slug', params: { kind: i.kind, slug: i.slug } } as { to: string; params: Record<string, string> }) : ({} as { to?: never }))}
              leading={<ItemIcon kind={i.kind} icon={i.icon} slug={i.slug} size="sm" />}
              title={i.name}
              description={
                <>
                  {KIND_META[i.kind].label} · <span className="font-mono">{i.slug}</span>
                  {i.latestPublished ? tr('publishedVersion', { version: i.latestPublished }) : tr('unpublished')}
                  {i.installedVersion ? tr('installedVersionSuffix', { version: i.installedVersion }) : ''}
                </>
              }
              meta={
                i.draft && (
                  <Badge>
                    {tr('draft')} {i.draft.version}
                  </Badge>
                )
              }
              actionsVisible
              actions={
                <>
                  {i.draft && isEditableKind(i.kind) ? (
                    <Button size="sm" variant="outline" icon={<Pencil className="size-4" />} onClick={() => void navigate({ to: '/marketplace/edit/$id', params: { id: i.draft!.id } })}>
                      {tr('edit')}
                    </Button>
                  ) : i.latestPublished && isEditableKind(i.kind) ? (
                    <Button size="sm" variant="outline" icon={<Plus className="size-4" />} loading={newVersion.isPending} onClick={() => startNewVersion(i)}>
                      {tr('newVersion')}
                    </Button>
                  ) : null}
                  <Button size="icon-sm" variant="ghost" aria-label={tr('delete')} onClick={() => setToDelete(i)}>
                    <Trash2 className="size-4" />
                  </Button>
                </>
              }
            />
          ))}
        </ListGroup>
      )}
      <ConfirmDialog
        open={!!toDelete}
        onClose={() => setToDelete(null)}
        danger
        loading={del.isPending}
        title={tr('delete2', { value: toDelete?.name ?? '' })}
        description={tr('everyVersionOfTheItem')}
        confirmLabel={tr('delete')}
        onConfirm={() =>
          toDelete &&
          del.mutate(
            { kind: toDelete.kind, slug: toDelete.slug },
            {
              onSuccess: () => {
                toast.success(tr('deleted'));
                setToDelete(null);
              },
              onError: (err) => {
                setToDelete(null);
                toast.error(tr('cannotDelete'), { description: errorMessage(err) });
              },
            },
          )
        }
      />
    </div>
  );
}
