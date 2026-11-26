import { createRoute, lazyRouteComponent } from '@tanstack/react-router';
import { Store } from 'lucide-react';
import { defineWebModule } from '@/shell';
import { useUpdatesCount } from './api';
import { MarketplacePage, validateMarketplaceSearch } from './MarketplacePage';
import { MarketplaceRealtime } from './Realtime';

export default defineWebModule({
  id: 'marketplace',
  routes: (parent) => [
    createRoute({ getParentRoute: () => parent, path: '/marketplace', component: MarketplacePage, validateSearch: validateMarketplaceSearch }),
    createRoute({
      getParentRoute: () => parent,
      path: '/marketplace/item/$kind/$slug',
      component: lazyRouteComponent(() => import('./ItemPage'), 'ItemPage'),
    }),
    createRoute({
      getParentRoute: () => parent,
      path: '/marketplace/create/$kind',
      component: lazyRouteComponent(() => import('./OrgItemEditor'), 'CreateOrgItemPage'),
    }),
    createRoute({
      getParentRoute: () => parent,
      path: '/marketplace/edit/$id',
      component: lazyRouteComponent(() => import('./OrgItemEditor'), 'EditOrgItemPage'),
    }),
  ],
  navItems: [{ to: '/marketplace', label: 'Marketplace', icon: Store, order: 60, useBadge: useUpdatesCount }],
  // app settings live in Settings → „Integracje” (automations module) and on the item page (tab Ustawienia)
  Background: MarketplaceRealtime,
});
