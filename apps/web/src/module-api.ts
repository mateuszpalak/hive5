import type { ComponentType, ReactNode } from 'react';
import type { AnyRoute } from '@tanstack/react-router';
import type { LucideIcon } from 'lucide-react';
import type { OrgRole } from '@hive/contracts';

/**
 * Contract between the app shell and a web module (apps/web/src/modules/<name>/module.tsx).
 *
 *   export default defineWebModule({
 *     id: 'tasks',
 *     routes: (parent) => [createRoute({ getParentRoute: () => parent, path: '/tasks', component: TasksPage })],
 *     navItems: [{ to: '/tasks', label: 'Zadania', icon: KanbanSquare, order: 20 }],
 *   });
 */
export interface NavItem {
  /** path the item links to; also used for the active state (prefix match) */
  to: string;
  label: string;
  /** shorter label for the phone bottom bar (default: label) */
  shortLabel?: string;
  icon: LucideIcon;
  /** ordering in the top nav (Czat 10, Zadania 20, Workflow 30, Automatyzacje 40, Wiedza 50, Marketplace 60) */
  order: number;
  /** optional hook returning a badge count (e.g. unread) — must be a React hook-safe function */
  useBadge?: () => number;
}

export interface SidebarSection {
  id: string;
  /** Kanały 10, Wiadomości 20, Agenci 30 … */
  order: number;
  component: ComponentType;
}

export interface SettingsPanel {
  id: string;
  label: string;
  icon?: LucideIcon;
  order: number;
  /** hide unless the user has at least this org role */
  minRole?: OrgRole;
  component: ComponentType;
}

export interface WebModule {
  /** module directory name (chat, agents, tasks …) */
  id: string;
  /** child routes of the app shell (use createRoute with getParentRoute: () => parent) */
  routes?: (parent: AnyRoute) => AnyRoute[];
  navItems?: NavItem[];
  sidebarSections?: SidebarSection[];
  settingsPanels?: SettingsPanel[];
  /** context provider wrapped around the whole authenticated app */
  Provider?: ComponentType<{ children: ReactNode }>;
  /** component mounted once in the authenticated shell (global listeners, e.g. unread badge sync) */
  Background?: ComponentType;
}

export function defineWebModule(module: WebModule): WebModule {
  return module;
}
