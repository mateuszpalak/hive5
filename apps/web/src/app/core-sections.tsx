import { LayoutGrid } from 'lucide-react';
import type { NavItem } from '@/module-api';

/**
 * The pseudo section of pages outside every section (/home, "No such page"): never in the sidebar
 * or the bottom bar; the top bar and the right sidebar use it. Those pages have no sub-items: the
 * sidebar lists every section anyway.
 */
export const FALLBACK_NAV_ITEM: NavItem = { to: '*', label: 'Hive5', icon: LayoutGrid, order: 0 };
