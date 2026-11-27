import { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useSearch } from '@tanstack/react-router';
import { ArrowUpCircle, LayoutGrid, PackageCheck, Pencil, Plus, Search, Store, Trash2, Users, X } from 'lucide-react';
import { useSession } from '@/shell';
import { Badge, Button, ConfirmDialog, CountBadge, EmptyState, HiveScene, Input, Menu, PageHeader, Spinner, Switch, Tabs, toast, type TabItem } from '@/ui';
import { useDeleteOrgItem, useInstallations, useItems, useNewOrgItemVersion, useOrgItems, usePatchInstallation } from './api';
import { ItemCard, ItemIcon, ScrollFade, SectionTitle } from './components';
import { InstallDialog } from './InstallDialog';
import { filterItems, isEditableKind, KIND_META, KIND_ORDER } from './lib';
import { NewChannelFromTemplateButton } from './templates/NewChannelFromTemplate';
import type { InstallationView, OrgItemSummary, CatalogKind } from './types';

export type MarketplaceTab = 'all' | CatalogKind | 'installed' | 'mine';
export interface MarketplaceSearch {
  tab?: MarketplaceTab;
  q?: string;
}

const TABS: MarketplaceTab[] = ['all', ...KIND_ORDER, 'installed', 'mine'];

export function validateMarketplaceSearch(search: Record<string, unknown>): MarketplaceSearch {
  const tab = typeof search['tab'] === 'string' && (TABS as string[]).includes(search['tab']) ? (search['tab'] as MarketplaceTab) : undefined;
  const q = typeof search['q'] === 'string' && search['q'].trim() ? search['q'] : undefined;
  return { ...(tab ? { tab } : {}), ...(q ? { q } : {}) };
}

function useDebounced<T>(value: T, ms: number): T {
  const [v, setV] = useState(value);
  useEffect(() => {
    const t = setTimeout(() => setV(value), ms);
    return () => clearTimeout(t);
  }, [value, ms]);
  return v;
}

export function MarketplacePage() {
  const search = useSearch({ strict: false }) as MarketplaceSearch;
  const navigate = useNavigate();
  const tab: MarketplaceTab = search.tab ?? 'all';
  const [query, setQuery] = useState(search.q ?? '');
  const debounced = useDebounced(query.trim(), 250);
  const installations = useInstallations();
  const updates = installations.data?.filter((i) => i.updateAvailable).length ?? 0;

  useEffect(() => {
    if ((search.q ?? '') !== debounced) void navigate({ to: '/marketplace', search: { ...search, ...(debounced ? { q: debounced } : { q: undefined }) }, replace: true });
  }, [debounced]); // eslint-disable-line react-hooks/exhaustive-deps

  const setTab = (t: MarketplaceTab) => void navigate({ to: '/marketplace', search: { ...(t !== 'all' ? { tab: t } : {}), ...(search.q ? { q: search.q } : {}) } });

  const tabs: TabItem<MarketplaceTab>[] = [
    { id: 'all', label: 'Wszystkie', icon: <LayoutGrid /> },
    ...KIND_ORDER.map((k) => {
      const Icon = KIND_META[k].icon;
      return { id: k, label: KIND_META[k].plural, icon: <Icon /> };
    }),
    { id: 'installed', label: 'Zainstalowane', icon: <PackageCheck />, badge: updates ? <CountBadge count={updates} /> : undefined },
    { id: 'mine', label: 'Moje', icon: <Users /> },
  ];

  return (
    <div className="flex min-h-full flex-col">
      <PageHeader
        icon={<Store />}
        title="Marketplace"
        description="Agenci, skille, aplikacje, workflow, automatyzacje i zasady dla Twojej organizacji"
        actions={<CreateMenu />}
      />
      <div className="sticky top-0 z-10 border-b border-border bg-bg/95 px-4 pt-3 backdrop-blur sm:px-6">
        <div className="relative max-w-xl">
          <Search className="pointer-events-none absolute top-2.5 left-3 size-4 text-subtle" />
          <Input
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            placeholder="Szukaj po nazwie, opisie lub tagu…"
            aria-label="Szukaj w marketplace"
            className="pr-9 pl-9"
          />
          {query && (
            <button type="button" aria-label="Wyczyść" onClick={() => setQuery('')} className="absolute top-2 right-2 rounded p-0.5 text-muted hover:text-fg">
              <X className="size-4" />
            </button>
          )}
        </div>
        <ScrollFade className="mt-2" watch={tab}>
          <Tabs className="border-b-0 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden" items={tabs} value={tab} onChange={setTab} />
        </ScrollFade>
      </div>
      <div className="mx-auto w-full max-w-6xl flex-1 px-4 py-5 sm:px-6">
        {tab === 'installed' ? (
          <InstalledTab query={debounced} installations={installations.data} loading={installations.isLoading} />
        ) : tab === 'mine' ? (
          <MineTab query={debounced} />
        ) : (
          <BrowseTab kind={tab === 'all' ? undefined : tab} query={debounced} liveQuery={query} />
        )}
      </div>
    </div>
  );
}

function CreateMenu() {
  const navigate = useNavigate();
  return (
    <Menu
      align="end"
      trigger={(props) => (
        <Button {...props} variant="primary" icon={<Plus className="size-4" />} aria-label="Nowy skill lub zasady">
          <span className="hidden sm:inline">Nowy skill lub zasady</span>
        </Button>
      )}
      items={[
        { label: 'Skill (SKILL.md)', icon: <KindIcon kind="skill" />, onSelect: () => void navigate({ to: '/marketplace/create/$kind', params: { kind: 'skill' } }) },
        { label: 'Zasady (guideline)', icon: <KindIcon kind="guideline" />, onSelect: () => void navigate({ to: '/marketplace/create/$kind', params: { kind: 'guideline' } }) },
      ]}
    />
  );
}

function KindIcon({ kind }: { kind: CatalogKind }) {
  const Icon = KIND_META[kind].icon;
  return <Icon className="size-4" />;
}

function BrowseTab({ kind, query, liveQuery }: { kind: CatalogKind | undefined; query: string; liveQuery: string }) {
  const items = useItems(kind, query);
  // instant client-side narrowing while the server search is debounced
  const shown = useMemo(() => filterItems(items.data ?? [], liveQuery.trim()), [items.data, liveQuery]);

  if (items.isLoading) return <div className="flex justify-center py-12"><Spinner /></div>;
  if (items.error) return <EmptyState title="Nie udało się wczytać marketplace" description={(items.error as Error).message} />;
  if (shown.length === 0) {
    return (
      <EmptyState
        icon={<Search />}
        title={query ? 'Brak wyników' : 'Pusto'}
        description={query ? `Nic nie pasuje do „${query}”.` : kind ? KIND_META[kind].description : undefined}
      />
    );
  }

  if (!kind && !query) {
    // grouped by kind
    return (
      <div className="space-y-8">
        {KIND_ORDER.map((k) => {
          const group = shown.filter((i) => i.kind === k);
          if (!group.length) return null;
          return (
            <section key={k}>
              <SectionTitle
                action={
                  <Link to="/marketplace" search={{ tab: k }} className="text-xs text-accent-hover hover:underline dark:text-accent">
                    Wszystkie ({group.length})
                  </Link>
                }
              >
                {KIND_META[k].plural}
              </SectionTitle>
              <Grid>
                {group.slice(0, 6).map((i) => (
                  <ItemCard key={`${i.kind}:${i.slug}`} item={i} />
                ))}
              </Grid>
            </section>
          );
        })}
      </div>
    );
  }

  return (
    <>
      {kind && (
        <div className="mb-4 flex flex-wrap items-center gap-2">
          <p className="flex-1 text-sm text-muted">{KIND_META[kind].description}</p>
          {kind === 'channel-template' && <NewChannelFromTemplateButton />}
        </div>
      )}
      <Grid>
        {shown.map((i) => (
          <ItemCard key={`${i.kind}:${i.slug}`} item={i} showKind={!kind} />
        ))}
      </Grid>
    </>
  );
}

function Grid({ children }: { children: React.ReactNode }) {
  return <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-3">{children}</div>;
}

function InstalledTab({ query, installations, loading }: { query: string; installations: InstallationView[] | undefined; loading: boolean }) {
  const { hasRole } = useSession();
  const isAdmin = hasRole('admin');
  const patch = usePatchInstallation();
  const [update, setUpdate] = useState<InstallationView | null>(null);
  const [kindFilter, setKindFilter] = useState<CatalogKind | 'all'>('all');

  if (loading) return <div className="flex justify-center py-12"><Spinner /></div>;
  const q = query.toLowerCase();
  const list = (installations ?? []).filter((i) => (kindFilter === 'all' || i.kind === kindFilter) && (!q || i.name.toLowerCase().includes(q) || i.slug.includes(q)));
  const updates = (installations ?? []).filter((i) => i.updateAvailable);

  if (!installations?.length) {
    return (
      <EmptyState
        icon={<PackageCheck />}
        illustration={<HiveScene />}
        title="Nic jeszcze nie zainstalowano"
        description="Zacznij od agenta — jego skille i aplikacje zainstalują się automatycznie."
        action={
          <Link to="/marketplace" search={{ tab: 'agent' }} className="text-sm text-accent-hover hover:underline dark:text-accent">
            Przeglądaj agentów
          </Link>
        }
      />
    );
  }

  return (
    <div className="space-y-4">
      {updates.length > 0 && (
        <div className="flex flex-wrap items-center gap-2 rounded-xl border border-accent/40 bg-accent-soft/40 px-3 py-2 text-sm">
          <ArrowUpCircle className="size-4 text-warning" />
          Dostępne aktualizacje: {updates.length}
        </div>
      )}
      <div className="flex flex-wrap gap-1.5">
        {(['all', ...KIND_ORDER] as const).map((k) => {
          const count = k === 'all' ? installations.length : installations.filter((i) => i.kind === k).length;
          if (k !== 'all' && count === 0) return null;
          return (
            <Button key={k} size="sm" variant={kindFilter === k ? 'secondary' : 'ghost'} onClick={() => setKindFilter(k)}>
              {k === 'all' ? 'Wszystkie' : KIND_META[k].plural} <span className="text-subtle">{count}</span>
            </Button>
          );
        })}
      </div>
      <ul className="divide-y divide-border rounded-xl border border-border bg-surface">
        {list.map((i) => (
          <li key={i.id} className="flex flex-wrap items-center gap-3 px-3 py-3 sm:flex-nowrap">
            <ItemIcon kind={i.kind} icon={i.icon} slug={i.slug} size="sm" />
            <Link to="/marketplace/item/$kind/$slug" params={{ kind: i.kind, slug: i.slug }} className="min-w-0 flex-1">
              <p className="truncate text-sm font-medium hover:underline">{i.name}</p>
              <p className="truncate text-xs text-muted">
                {KIND_META[i.kind].label} · <span className="font-mono">{i.version}</span>
                {!i.explicit && ' · zależność'}
                {i.source === 'org' && ' · organizacja'}
              </p>
            </Link>
            {i.updateAvailable && (
              isAdmin ? (
                <Button size="sm" variant="outline" icon={<ArrowUpCircle className="size-4" />} onClick={() => setUpdate(i)}>
                  {i.latestVersion}
                </Button>
              ) : (
                <Badge tone="warning">Aktualizacja {i.latestVersion}</Badge>
              )
            )}
            <Switch
              checked={i.enabled}
              label={i.enabled ? 'Wyłącz' : 'Włącz'}
              disabled={!isAdmin || patch.isPending}
              onChange={(enabled) => patch.mutate({ kind: i.kind, slug: i.slug, enabled }, { onError: (err) => toast.error('Nie udało się zmienić', { description: (err as Error).message }) })}
            />
          </li>
        ))}
      </ul>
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

  if (items.isLoading) return <div className="flex justify-center py-12"><Spinner /></div>;
  const q = query.toLowerCase();
  const list = (items.data ?? []).filter((i) => !q || i.name.toLowerCase().includes(q) || i.slug.includes(q));

  const startNewVersion = (i: OrgItemSummary) =>
    newVersion.mutate(
      { kind: i.kind, slug: i.slug, bump: 'minor' },
      {
        onSuccess: (item) => void navigate({ to: '/marketplace/edit/$id', params: { id: item.id } }),
        onError: (err) => toast.error('Nie udało się utworzyć wersji', { description: (err as Error).message }),
      },
    );

  return (
    <div className="space-y-4">
      <div className="grid gap-3 sm:grid-cols-2">
        {(['skill', 'guideline'] as const).map((k) => {
          const Icon = KIND_META[k].icon;
          return (
            <Link
              key={k}
              to="/marketplace/create/$kind"
              params={{ kind: k }}
              className="flex items-center gap-3 rounded-xl border border-dashed border-border p-4 transition-colors hover:border-accent hover:bg-surface"
            >
              <span className="grid size-10 place-items-center rounded-xl bg-accent-soft text-accent-hover dark:text-accent">
                <Icon className="size-5" />
              </span>
              <span>
                <span className="block font-medium">{k === 'skill' ? 'Nowy skill' : 'Nowe zasady'}</span>
                <span className="block text-sm text-muted">{k === 'skill' ? 'Procedura w formacie SKILL.md dla agentów' : 'Standardy pracy dla ludzi i agentów'}</span>
              </span>
            </Link>
          );
        })}
      </div>

      {list.length === 0 ? (
        <EmptyState icon={<Users />} title="Brak własnych elementów" description="Elementy utworzone w organizacji pojawią się tutaj. Po publikacji zobaczy je cały zespół." />
      ) : (
        <ul className="divide-y divide-border rounded-xl border border-border bg-surface">
          {list.map((i) => (
            <li key={`${i.kind}:${i.slug}`} className="flex flex-wrap items-center gap-3 px-3 py-3 sm:flex-nowrap">
              <ItemIcon kind={i.kind} icon={i.icon} slug={i.slug} size="sm" />
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm font-medium">{i.name}</p>
                <p className="truncate text-xs text-muted">
                  {KIND_META[i.kind].label} · <span className="font-mono">{i.slug}</span>
                  {i.latestPublished ? ` · opublikowana ${i.latestPublished}` : ' · nieopublikowany'}
                  {i.installedVersion ? ` · zainstalowana ${i.installedVersion}` : ''}
                </p>
              </div>
              {i.draft && <Badge>Szkic {i.draft.version}</Badge>}
              <div className="flex gap-1">
                {i.draft && isEditableKind(i.kind) ? (
                  <Button size="sm" variant="outline" icon={<Pencil className="size-4" />} onClick={() => void navigate({ to: '/marketplace/edit/$id', params: { id: i.draft!.id } })}>
                    Edytuj
                  </Button>
                ) : i.latestPublished && isEditableKind(i.kind) ? (
                  <Button size="sm" variant="outline" icon={<Plus className="size-4" />} loading={newVersion.isPending} onClick={() => startNewVersion(i)}>
                    Nowa wersja
                  </Button>
                ) : null}
                {i.latestPublished && (
                  <Button size="sm" variant="ghost" onClick={() => void navigate({ to: '/marketplace/item/$kind/$slug', params: { kind: i.kind, slug: i.slug } })}>
                    Otwórz
                  </Button>
                )}
                <Button size="icon-sm" variant="ghost" aria-label="Usuń" onClick={() => setToDelete(i)}>
                  <Trash2 className="size-4" />
                </Button>
              </div>
            </li>
          ))}
        </ul>
      )}
      <ConfirmDialog
        open={!!toDelete}
        onClose={() => setToDelete(null)}
        danger
        loading={del.isPending}
        title={`Usunąć „${toDelete?.name ?? ''}”?`}
        description="Zostaną usunięte wszystkie wersje elementu z marketplace organizacji. Nie można usunąć elementu, który jest zainstalowany."
        confirmLabel="Usuń"
        onConfirm={() =>
          toDelete &&
          del.mutate(
            { kind: toDelete.kind, slug: toDelete.slug },
            {
              onSuccess: () => {
                toast.success('Usunięto');
                setToDelete(null);
              },
              onError: (err) => {
                setToDelete(null);
                toast.error('Nie można usunąć', { description: (err as Error).message });
              },
            },
          )
        }
      />
    </div>
  );
}
