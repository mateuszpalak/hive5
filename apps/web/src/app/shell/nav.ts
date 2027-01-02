import { useMemo } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { CircleHelp, Gift, Keyboard, LifeBuoy, ListChecks, Settings, type LucideIcon } from 'lucide-react';
import type { NavItem, NavView, SectionRoute, SettingsGroup, SidebarSection } from '@/module-api';
import { enabledOnly, isModuleOn, useModulesOff } from '@/lib/org-modules';
import { openShortcutsHelp } from '@/lib/commands';
import { useSession } from '../session';
import { moduleOf, navItems, sectionRoutes, sidebarSections } from '../modules';
import { GROUP_LABEL, panelTabs, useSettingsPanelInfos } from '../settings/panels';
import { shellMessages } from '../messages';
import { settingsMessages } from '../settings.messages';

export const HOME_PATH = '/dashboard';
const HELP_PATH = '/support';

function useSettingsViews(): NavView[] {
  const panels = useSettingsPanelInfos();
  return useMemo(
    () => [
      { id: 'overview', label: settingsMessages.t('overview.title'), to: '/settings' },
      ...panels.map((p) => ({
        id: p.id,
        label: p.label,
        to: '/settings',
        search: { tab: p.id },
        searchAliases: panelTabs(p).map((tab) => ({ tab })),
        group: GROUP_LABEL[p.group],
        groupId: p.group,
        ...(p.adminOnly ? { note: settingsMessages.t('adminOnly') } : {}),
      })),
    ],
    [panels],
  );
}

export const HELP_VIEWS: readonly NavView[] = [
  {
    id: 'support',
    get label() {
      return shellMessages.t('nav.support');
    },
    to: '/support',
    icon: LifeBuoy,
  },
  {
    id: 'whats-new',
    get label() {
      return shellMessages.t('nav.whatsNew');
    },
    to: '/whats-new',
    icon: Gift,
  },
];

function useHelpViews(): readonly NavView[] {
  const { org, settings, updateSettings } = useSession();
  const navigate = useNavigate();
  return useMemo(
    () => [
      ...HELP_VIEWS,
      { id: 'shortcuts', label: shellMessages.t('shortcuts.title'), to: HELP_PATH, icon: Keyboard, onSelect: openShortcutsHelp },
      {
        id: 'first-steps',
        label: shellMessages.t('account.firstSteps'),
        to: HOME_PATH,
        icon: ListChecks,
        onSelect: () => {
          void updateSettings({ onboarding: { ...(settings.onboarding ?? {}), [org.id]: { resumed: true } } });
          void navigate({ to: HOME_PATH });
        },
      },
    ],
    [org.id, settings.onboarding, updateSettings, navigate],
  );
}

export const SETTINGS_NAV_ITEM: NavItem = {
  to: '/settings',
  get label() {
    return shellMessages.t('nav.settings');
  },
  icon: Settings,
  order: 1020,
  placement: 'footer',
  useViews: useSettingsViews,
  foldableGroups: { openByDefault: ['account', 'agents', 'team'] satisfies SettingsGroup[] },
};

export const HELP_NAV_ITEM: NavItem = {
  to: HELP_PATH,
  get label() {
    return shellMessages.t('nav.help');
  },
  icon: CircleHelp,
  order: 1010,
  placement: 'footer',
  match: ['/whats-new'],
  useViews: useHelpViews,
};

const CORE_SECTION_ROUTES: SectionRoute[] = [{ path: '/people', nav: '/chat' }];

function withRouteViews(useViews: () => readonly NavView[], routes: readonly SectionRoute[]): () => readonly NavView[] {
  return () => {
    const views = useViews();
    return [...views, ...routes.flatMap((r) => (r.view ? [{ ...r.view, label: r.view.label, to: r.path }] : []))];
  };
}

export function withSectionRoutes(items: readonly NavItem[], routes: readonly SectionRoute[]): NavItem[] {
  return items.map((item) => {
    const extra = routes.filter((r) => r.nav === item.to);
    if (!extra.length) return item;
    const viewRoutes = extra.filter((r) => r.view);
    return {
      ...item,
      match: [...(item.match ?? []), ...extra.map((r) => r.path)],
      ...(viewRoutes.length ? { useViews: withRouteViews(item.useViews ?? useNoViews, viewRoutes) } : {}),
    };
  });
}

export const allNavItems: NavItem[] = withSectionRoutes([...navItems, SETTINGS_NAV_ITEM, HELP_NAV_ITEM], [...sectionRoutes, ...CORE_SECTION_ROUTES]);

export function useNavItems(): NavItem[] {
  const off = useModulesOff();
  return useMemo(() => {
    if (!off.size) return allNavItems;
    const on = <T extends object>(items: readonly T[]) => enabledOnly(items, off, (i) => moduleOf(i));
    return withSectionRoutes([...on(navItems), SETTINGS_NAV_ITEM, HELP_NAV_ITEM], [...on(sectionRoutes), ...CORE_SECTION_ROUTES]);
  }, [off]);
}

export function mainNavItems(items: NavItem[] = allNavItems): NavItem[] {
  return items.filter((item) => item.placement === undefined);
}

export interface MenuGroups {
  rows: NavItem[];
  more: NavItem[];
  sections: NavItem[];
}

export function menuGroups(items: readonly NavItem[]): MenuGroups {
  const placed = (placement: NavItem['menuPlacement']) => items.filter((item) => item.menuPlacement === placement);
  return { rows: placed(undefined), more: placed('more'), sections: placed('section').sort((a, b) => (a.menuLabel ? 0 : 1) - (b.menuLabel ? 0 : 1) || a.order - b.order) };
}

export function footerNavItems(items: NavItem[] = allNavItems): NavItem[] {
  return items.filter((item) => item.placement === 'footer').sort((a, b) => a.order - b.order);
}

export const BOTTOM_NAV_PRIMARY = 4;

export function splitBottomNav(items: NavItem[], primary = BOTTOM_NAV_PRIMARY): { primary: NavItem[]; more: NavItem[] } {
  if (items.length <= primary + 1) return { primary: items, more: [] };
  const inBar = new Set(items.filter((i) => i.phonePlacement !== 'more').slice(0, primary));
  return { primary: items.filter((i) => inBar.has(i)), more: items.filter((i) => !inBar.has(i)) };
}

export function sectionBlocks(nav: string | null | undefined, sections: readonly SidebarSection[] = sidebarSections): SidebarSection[] {
  return nav ? sections.filter((s) => s.nav === nav && isModuleOn(moduleOf(s) ?? '')) : [];
}

const within = (pathname: string, prefix: string) => pathname === prefix || pathname.startsWith(`${prefix}/`);

export function activeNavItem<T extends Pick<NavItem, 'to' | 'match'>>(pathname: string, items: readonly T[]): T | null {
  let best: T | null = null;
  let bestLength = -1;
  for (const item of items) {
    for (const prefix of [item.to, ...(item.match ?? [])]) {
      if (within(pathname, prefix) && prefix.length > bestLength) {
        best = item;
        bestLength = prefix.length;
      }
    }
  }
  return best;
}

export function activeView<T extends Pick<NavView, 'to' | 'search' | 'searchAliases' | 'match' | 'onSelect'>>(
  views: readonly T[],
  pathname: string,
  search: Readonly<Record<string, unknown>>,
): T | null {
  let best: T | null = null;
  let bestScore = -1;
  const consider = (view: T, score: number) => {
    if (score > bestScore) {
      best = view;
      bestScore = score;
    }
  };
  for (const view of views) {
    if (view.onSelect) continue;
    for (const prefix of view.match ?? []) if (within(pathname, prefix)) consider(view, prefix.length * 100);
    if (!within(pathname, view.to)) continue;
    for (const wanted of [view.search ?? {}, ...(view.searchAliases ?? [])]) {
      const entries = Object.entries(wanted);
      if (entries.every(([key, value]) => search[key] === value)) consider(view, view.to.length * 100 + entries.length);
    }
  }
  return best;
}

export function isSectionView(item: Pick<NavItem, 'to'>, views: readonly Pick<NavView, 'to' | 'onSelect'>[], pathname: string): boolean {
  return pathname === item.to || views.some((view) => !view.onSelect && view.to === pathname);
}

const NO_VIEWS: readonly NavView[] = [];

export function useNoViews(): readonly NavView[] {
  return NO_VIEWS;
}

export interface MoreEntry {
  to: string;
  label: string;
  icon: LucideIcon;
  shortLabel?: string;
  useBadge?: () => number;
  badgeTone?: NavItem['badgeTone'];
  badgeLabel?: NavItem['badgeLabel'];
}

export function moreEntries(items: readonly NavItem[]): MoreEntry[] {
  return items.flatMap((item) => (item.to === HELP_NAV_ITEM.to ? HELP_VIEWS.map((v) => ({ to: v.to, label: v.label, icon: v.icon ?? item.icon })) : [item]));
}
