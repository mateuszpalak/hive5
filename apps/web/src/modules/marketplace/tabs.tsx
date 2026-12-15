import type { ReactNode } from 'react';
import { ArrowUpCircle, LayoutGrid, PackageCheck, Users } from 'lucide-react';
import { useInstallations, useItems, useOrgItems } from './api';
import { isCatalogKind, KIND_META, KIND_ORDER } from './lib';
import type { CatalogKind } from './types';
import type { NavView } from '@/shell';
import { marketplaceMessages } from './messages';
import { browseMessages } from './browse.messages';

const { t: tr } = marketplaceMessages;

export type MarketplaceTab = 'all' | CatalogKind | 'installed' | 'updates' | 'mine';

export interface MarketplaceTabDef {
  id: MarketplaceTab;
  label: string;
  icon: ReactNode;
  count?: number;
}

export function useMarketplaceTabs(): MarketplaceTabDef[] {
  const installations = useInstallations();
  const installed = installations.data?.length ?? 0;
  const updates = installations.data?.filter((i) => i.updateAvailable).length ?? 0;
  return [
    { id: 'all', label: tr('all2'), icon: <LayoutGrid /> },
    ...KIND_ORDER.map((k) => {
      const Icon = KIND_META[k].icon;
      return { id: k, label: KIND_META[k].plural, icon: <Icon /> };
    }),
    { id: 'installed', label: tr('installed4'), icon: <PackageCheck />, count: installed },
    { id: 'updates', label: browseMessages.t('updatesTab'), icon: <ArrowUpCircle />, count: updates },
    { id: 'mine', label: tr('mine'), icon: <Users /> },
  ];
}

export function useMarketplaceViews(): NavView[] {
  const items = useItems();
  const mine = useOrgItems();
  const all = items.data ?? [];
  const counts: Partial<Record<MarketplaceTab, number>> = { all: all.length, mine: mine.data?.length ?? 0 };
  for (const k of KIND_ORDER) counts[k] = all.filter((i) => i.kind === k).length;
  const { t } = browseMessages;
  return useMarketplaceTabs().map(({ id, label, count }) => {
    const yours = id === 'installed' || id === 'updates' || id === 'mine';
    const shown = id === 'installed' || id === 'updates' ? count : counts[id];
    return {
      id,
      label,
      to: '/marketplace',
      group: yours ? t('yours') : t('browse'),
      ...(id === 'all' ? {} : { search: { tab: id } }),
      ...(isCatalogKind(id) ? { match: [`/marketplace/item/${id}`] } : {}),
      ...(id === 'mine' ? { match: ['/marketplace/create', '/marketplace/edit'] } : {}),
      ...(shown ? { count: shown } : {}),
    };
  });
}
