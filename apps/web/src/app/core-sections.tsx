import { LayoutGrid } from 'lucide-react';
import type { NavItem, SidebarSection } from '@/module-api';
import { SettingsSectionNav } from './SettingsPage';
import { SupportSectionNav } from './support/SupportPage';
import { SUPPORT_NAV_ITEM } from './TopNav';

/**
 * Sub-items of the app's own sections (PLQ-445): Settings' tabs and Support's shortcuts (PLQ-466).
 */

/**
 * The pseudo section of pages outside every section (/home, "No such page"): never in the sidebar
 * or the bottom bar; the top bar and the right sidebar use it. Those pages have no sub-items: the
 * sidebar lists every section anyway.
 */
export const FALLBACK_NAV_ITEM: NavItem = { to: '*', label: 'Hive5', icon: LayoutGrid, order: 0 };

export const CORE_SIDEBAR_SECTIONS: SidebarSection[] = [
  { id: 'settings.tabs', nav: '/settings', order: 10, component: SettingsSectionNav },
  { id: 'support.nav', nav: SUPPORT_NAV_ITEM.to, order: 10, component: SupportSectionNav },
];
