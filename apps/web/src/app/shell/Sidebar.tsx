import type { ReactNode } from 'react';
import { useRouterState } from '@tanstack/react-router';
import type { NavItem } from '@/module-api';
import { cn } from '@/ui';
import { shellMessages } from '../messages';
import { SidebarFilters } from '../SidebarFilters';
import { StatusBar } from '../status-bar/StatusBar';
import { useLimitsOnBar } from '../status-bar/limits-on-bar';
import { HomeApps } from './HomeApps';
import { LimitMeters } from './LimitMeters';
import { MenuFoot } from './MenuFoot';
import { ConnectionWarning, LimitWarning } from './MenuWarnings';
import { MainMenu } from './MainMenu';
import { OrgProjectSwitcher } from './OrgSwitcher';
import { SettingsMenu } from './SettingsMenu';
import { HOME_PATH, SETTINGS_NAV_ITEM } from './nav';
import { SIDEBAR_ID } from './layout';

function MenuStatus({ drawer }: { drawer: boolean }) {
  const limitsOnBar = useLimitsOnBar();
  if (drawer || !limitsOnBar) return <LimitMeters className="px-2 py-1.5" />;
  return <StatusBar variant="menu" />;
}

function MenuBottom({ children }: { children: ReactNode }) {
  return (
    <div data-menu-bottom className="shrink-0 space-y-1 px-2 pt-2 pb-2.5">
      {children}
    </div>
  );
}

export function Sidebar({ active, className, drawer = false }: { active: NavItem | null; className?: string; drawer?: boolean }) {
  const onHome = useRouterState({ select: (s) => s.location.pathname === HOME_PATH });
  const inSettings = active?.to === SETTINGS_NAV_ITEM.to;
  return (
    <aside id={SIDEBAR_ID} aria-label={shellMessages.t('sidebar.panel')} className={cn('menu-surface flex h-full w-sidebar shrink-0 flex-col text-ink', className)}>
      <div data-tauri-drag-region data-panel-top className="titlebar-pad flex h-topbar shrink-0 items-center gap-0.5 px-2">
        <div className="min-w-0 flex-1">
          <OrgProjectSwitcher />
        </div>
        {!inSettings && <SidebarFilters />}
      </div>
      <div className="shrink-0 space-y-px px-2 empty:hidden">
        <ConnectionWarning />
        <LimitWarning />
      </div>
      {inSettings ? <SettingsMenu item={active} /> : <MainMenu active={active} />}
      <MenuBottom>
        {onHome && <HomeApps className="rounded-md px-2" />}
        <MenuStatus drawer={drawer} />
        <MenuFoot active={active} drawer={drawer} />
      </MenuBottom>
    </aside>
  );
}
