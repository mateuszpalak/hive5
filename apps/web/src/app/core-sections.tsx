import { useRouterState } from '@tanstack/react-router';
import { LayoutGrid } from 'lucide-react';
import type { NavItem, SidebarSection } from '@/module-api';
import { SettingsSectionNav } from './SettingsPage';
import { SidebarLink, SidebarNavGroup } from './sidebar-parts';
import { SupportSectionNav } from './support/SupportPage';
import { allNavItems, SUPPORT_NAV_ITEM } from './TopNav';
import { shellMessages } from './messages';

/**
 * Section sidebar blocks of the app itself (PLQ-445): Ustawienia's tabs, Support's shortcuts (PLQ-466), and a fallback for the few
 * pages outside every rail section (/home, "No such page") so no screen goes without one.
 */

/** the pseudo section of pages outside every rail section (never in the rail or the bottom bar) */
export const FALLBACK_NAV_ITEM: NavItem = { to: '*', label: 'Hive5', icon: LayoutGrid, order: 0, rail: false };

function SectionsBlock() {
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  return (
    <SidebarNavGroup label={shellMessages.t('rail.sections')}>
      {allNavItems.map((item) => (
        <SidebarLink key={item.to} to={item.to} active={pathname === item.to} icon={<item.icon />} label={item.label} />
      ))}
    </SidebarNavGroup>
  );
}

export const CORE_SIDEBAR_SECTIONS: SidebarSection[] = [
  { id: 'settings.tabs', nav: '/settings', order: 10, component: SettingsSectionNav },
  { id: 'support.nav', nav: SUPPORT_NAV_ITEM.to, order: 10, component: SupportSectionNav },
  { id: 'core.sections', nav: FALLBACK_NAV_ITEM.to, order: 10, component: SectionsBlock },
];
