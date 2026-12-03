import type { ReactNode } from 'react';
import { LayoutGrid, PackageCheck, Users } from 'lucide-react';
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

/** The catalog's categories (All, one per kind, Installed, Mine): the tabs of the Marketplace screen (D59). */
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
