import { createRoute, lazyRouteComponent } from '@tanstack/react-router';
import { LayoutTemplate, Store } from 'lucide-react';
import { defineWebModule, type CatalogIconSlotProps, type ChannelSlotProps } from '@/shell';
import { marketplaceMessages } from './messages';
import { ChannelPins } from './templates/ChannelPins';
import { useUpdatesCount } from './api';
import { ItemIcon } from './components';
import { OnboardingAgentsStep } from './OnboardingAgentsStep';
import { MarketplacePage, validateMarketplaceSearch } from './MarketplacePage';
import { MarketplaceRealtime } from './Realtime';
import { InstallDialog } from './InstallDialog';

function PinsInHeader({ channelId, canWrite }: ChannelSlotProps) {
  return <ChannelPins channelId={channelId} canEdit={canWrite} className="hidden max-w-[16rem] @3xl:flex" />;
}

/** The same logo as on marketplace cards, for other modules (Settings → AI accounts, Integrations). */
function CatalogIcon({ kind, slug, icon, size = 'md' }: CatalogIconSlotProps) {
  return <ItemIcon kind={kind} slug={slug} icon={icon} size={size} />;
}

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
      path: '/channels/new',
      component: lazyRouteComponent(() => import('./templates/NewChannelFromTemplate'), 'NewChannelFromTemplatePage'),
      validateSearch: (s: Record<string, unknown>): { template?: string } => (typeof s['template'] === 'string' && s['template'] ? { template: s['template'] } : {}),
    }),
    createRoute({
      getParentRoute: () => parent,
      path: '/marketplace/edit/$id',
      component: lazyRouteComponent(() => import('./OrgItemEditor'), 'EditOrgItemPage'),
    }),
  ],
  navItems: [{ to: '/marketplace', label: 'Marketplace', icon: Store, order: 60, useBadge: useUpdatesCount, placement: 'footer' }],
  // PLQ-635: the install dialog with its dependency plan (the agents module's catalog agent install)
  provides: { InstallDialog },
  slots: {
    'channel.header': [{ id: 'marketplace.pins', order: 10, component: PinsInHeader }],
    'catalog.icon': [{ id: 'marketplace.item-icon', order: 0, component: CatalogIcon }],
    // D76: the onboarding's "Hire your first agents" step
    'onboarding.agents': [{ id: 'marketplace.onboarding-agents', order: 10, component: OnboardingAgentsStep }],
  },
  paletteCommands: [
    {
      id: 'marketplace.channel-from-template',
      get label() {
        return marketplaceMessages.t('newChannelFromATemplate');
      },
      get group() {
        return marketplaceMessages.t('paletteGroup');
      },
      icon: LayoutTemplate,
      keywords: ['template', 'szablon', 'incident', 'incydent', 'sprint'],
      to: '/channels/new',
    },
  ],
  menuItems: {
    'channel.create': [
      {
        id: 'marketplace.channel-from-template',
        get label() {
          return marketplaceMessages.t('newChannelFromATemplate');
        },
        icon: LayoutTemplate,
        order: 10,
        to: '/channels/new',
      },
    ],
  },
  // app settings live in Settings → "Integrations" (automations module) and on the item page (tab Settings)
  Background: MarketplaceRealtime,
});
