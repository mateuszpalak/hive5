import { createRoute, lazyRouteComponent } from '@tanstack/react-router';
import { LayoutTemplate, Store } from 'lucide-react';
import { defineWebModule, type CatalogIconSlotProps, type ChannelSlotProps } from '@/shell';
import { browseMessages } from './browse.messages';
import { marketplaceMessages } from './messages';
import { ChannelPins } from './templates/ChannelPins';
import { useItem, useItems, useUpdatesCount } from './api';
import { ItemIcon } from './components';
import { OnboardingAgentsStep } from './OnboardingAgentsStep';
import { MarketplacePage, validateMarketplaceSearch } from './MarketplacePage';
import { useMarketplaceViews } from './tabs';
import { MarketplaceRealtime } from './Realtime';
import { InstallDialog } from './InstallDialog';
import { PublishButton, PublishDialog } from './PublishButton';

function PinsInHeader({ channelId, canWrite }: ChannelSlotProps) {
  return <ChannelPins channelId={channelId} canEdit={canWrite} className="hidden max-w-[16rem] @3xl:flex" />;
}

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
  navItems: [
    {
      to: '/marketplace',
      label: 'Marketplace',
      icon: Store,
      order: 60,
      useBadge: useUpdatesCount,
      badgeTone: 'quiet',
      badgeLabel: (count) => browseMessages.t('updatesWaiting', { count }),
      placement: 'footer',
      useViews: useMarketplaceViews,
    },
  ],
  provides: { InstallDialog, PublishButton, PublishDialog, useCatalogItems: useItems, useCatalogItem: useItem },
  slots: {
    'channel.header': [{ id: 'marketplace.pins', order: 10, component: PinsInHeader }],
    'catalog.icon': [{ id: 'marketplace.item-icon', order: 0, component: CatalogIcon }],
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
  Background: MarketplaceRealtime,
});
