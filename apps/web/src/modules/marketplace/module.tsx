import { createRoute, lazyRouteComponent } from '@tanstack/react-router';
import { Plug, Store } from 'lucide-react';
import { defineWebModule } from '@/shell';
import { useUpdatesCount } from './api';
import { IntegrationsPanel } from './IntegrationsPanel';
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
  settingsPanels: [{ id: 'marketplace.integrations', label: 'Integracje', icon: Plug, order: 40, minRole: 'admin', component: IntegrationsPanel }],
  Background: MarketplaceRealtime,
});
