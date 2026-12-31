import { useEffect } from 'react';
import { useRouter, useRouterState } from '@tanstack/react-router';
import { ChevronLeft } from 'lucide-react';
import type { NavItem } from '@/module-api';
import { cn } from '@/ui';
import { shellMessages } from '../messages';
import { FoldableViews, SIDEBAR_ROW, MenuViews } from './menu-views';
import { HOME_PATH, SETTINGS_NAV_ITEM, useNoViews } from './nav';

let lastPlace = HOME_PATH;

export function useRememberPlace(active: NavItem | null): void {
  const href = useRouterState({ select: (s) => s.location.href });
  const inSettings = active?.to === SETTINGS_NAV_ITEM.to;
  useEffect(() => {
    if (!inSettings) lastPlace = href;
  }, [inSettings, href]);
}

export function SettingsMenu({ item }: { item: NavItem }) {
  const router = useRouter();
  const views = (item.useViews ?? useNoViews)();
  return (
    <>
      <div className="shrink-0 px-2 pt-1 pb-2">
        <button type="button" data-nav-item onClick={() => router.history.push(lastPlace)} className={cn(SIDEBAR_ROW, 'text-muted hover:bg-selected hover:text-ink')}>
          <ChevronLeft className="size-4 shrink-0" aria-hidden />
          {shellMessages.t('topbar.back')}
        </button>
        <h2 className="px-2 pt-2 font-semibold">{item.label}</h2>
      </div>
      <nav aria-label={item.label} className="min-h-0 flex-1 overflow-x-hidden overflow-y-auto px-2 pb-3 scrollbar-thin">
        {item.foldableGroups ? <FoldableViews views={views} openByDefault={item.foldableGroups.openByDefault} /> : <MenuViews views={views} />}
      </nav>
    </>
  );
}
