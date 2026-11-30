import type { ReactNode } from 'react';
import { useRouterState } from '@tanstack/react-router';
import { LayoutGrid, PackageCheck, Users } from 'lucide-react';
import { SidebarLink, SidebarNavGroup } from '@/shell';
import { useInstallations } from './api';
import { KIND_META, KIND_ORDER } from './lib';
import type { CatalogKind } from './types';
import { marketplaceMessages } from './messages';

const { t: tr } = marketplaceMessages;

export type MarketplaceTab = 'all' | CatalogKind | 'installed' | 'mine';

export interface MarketplaceTabDef {
  id: MarketplaceTab;
  label: string;
  icon: ReactNode;
  /** installed items with an update */
  count?: number;
}

/** The catalog's categories (All, one per kind, Installed, Mine), shared by the page tabs and the sidebar. */
export function useMarketplaceTabs(): MarketplaceTabDef[] {
  const installations = useInstallations();
  const updates = installations.data?.filter((i) => i.updateAvailable).length ?? 0;
  return [
    { id: 'all', label: tr('all2'), icon: <LayoutGrid /> },
    ...KIND_ORDER.map((k) => {
      const Icon = KIND_META[k].icon;
      return { id: k, label: KIND_META[k].plural, icon: <Icon /> };
    }),
    { id: 'installed', label: tr('installed4'), icon: <PackageCheck />, count: updates },
    { id: 'mine', label: tr('mine'), icon: <Users /> },
  ];
}

/** The Marketplace section sidebar (PLQ-445): the categories that used to be tabs on the page. */
export function MarketplaceCategoriesSection() {
  const tabs = useMarketplaceTabs();
  const current = useRouterState({
    select: (s) => (s.location.pathname === '/marketplace' ? ((s.location.search as { tab?: MarketplaceTab }).tab ?? 'all') : null),
  });
  const q = useRouterState({ select: (s) => (s.location.search as { q?: string }).q });
  return (
    <SidebarNavGroup label={tr('categories')}>
      {tabs.map((t) => (
        <SidebarLink
          key={t.id}
          to="/marketplace"
          search={{ ...(t.id !== 'all' ? { tab: t.id } : {}), ...(current && q ? { q } : {}) }}
          active={current === t.id}
          icon={t.icon}
          label={t.label}
          {...(t.count ? { count: t.count } : {})}
        />
      ))}
    </SidebarNavGroup>
  );
}
