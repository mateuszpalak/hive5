import { useEffect, useState } from 'react';
import { Outlet, useNavigate, useRouterState } from '@tanstack/react-router';
import type { HiveNotification } from '@hive/contracts';
import { clientId, nativeNotificationAllowed } from '@/lib/activity';
import { useWsEvent } from '@/lib/hooks';
import { isLinkOnScreen } from '@/lib/links';
import { notificationSound, play, shouldBuzz, soundPrefs } from '@/lib/notification-sound';
import { installAudioUnlock } from '@/lib/sounds';
import { useSyncedTheme } from '@/lib/theme';
import { useSyncedLocale } from '@/lib/i18n';
import { platform } from '@/platform';
import { toast, usePresence } from '@/ui';
import { moduleBackgrounds } from './modules';
import { useSession } from './session';
import { DrawerSidebar, Sidebar } from './Sidebar';
import { FALLBACK_NAV_ITEM } from './core-sections';
import { allNavItems, BottomNav, TopNav } from './TopNav';
import { TopBar } from './TopBar';
import { shellMessages } from './messages';
import { RightSidebar } from './RightSidebar';
import { activeNavItem, SectionSidebarContext, useSidebarCollapsed } from './shell-layout';
import { CommandPaletteHost } from './CommandPalette';
import { ProfileCardHost } from './profile/ProfileCardHost';
import { StatusBar } from './status-bar/StatusBar';
import { ServerContractBanner } from './ServerContractBanner';
import { ActivityHeartbeat, GlobalShortcuts, RecentsTracker } from './GlobalShortcuts';
import { SoundBridge } from './SoundBridge';
import { NoticeIsland } from './notice-island/NoticeIsland';
import { noticeFromNotification, pushNotice } from './notice-island/store';

function NotificationBridge() {
  const navigate = useNavigate();
  // path + query: another tab of the open DM (`?c=`) is not "on screen"
  const here = useRouterState({ select: (s) => s.location.pathname + s.location.searchStr });
  const { settings } = useSession();
  useEffect(() => installAudioUnlock(), []);
  /** PLQ-411 / W6: a sound for mentions, DMs and decisions (throttled; silent when on screen) */
  const maybeBuzz = (notification: HiveNotification, foreground: boolean): boolean => {
    const prefs = soundPrefs(settings);
    const event = notificationSound(notification.kind);
    const nativeAllowed = nativeNotificationAllowed(notification, { thisDeviceFocused: false, clientId });
    return !!event && shouldBuzz(notification, { prefs, foreground, pathname: here, nativeAllowed }) && play(event, prefs.volume);
  };
  useWsEvent('notification.quiet', ({ notification }) => {
    void maybeBuzz(notification, platform.isForeground());
    // an agent's reply in another conversation: no toast or popup, but the island shows it (U4)
    const notice = noticeFromNotification(notification);
    if (notice && !isLinkOnScreen(notification.link, here)) pushNotice(notice);
  });
  useWsEvent('notification', ({ notification }) => {
    const link = notification.link;
    const foreground = platform.isForeground();
    // already looking at it (e.g. the DM where the message arrived): no toast, no native popup
    if (foreground && isLinkOnScreen(link, here)) return;
    const buzzed = maybeBuzz(notification, foreground);
    // PLAN §15.1 p.6: no native popup while I'm active in Hive5 on another device
    if (nativeNotificationAllowed(notification, { thisDeviceFocused: foreground, clientId })) {
      void platform.notify({ title: notification.title, body: notification.body, ...(link ? { link } : {}), ...(buzzed ? { silent: true } : {}) });
    }
    // idea U4: what needs me (mentions, DMs, decisions, handoffs) goes to the Notice Island, where
    // I can answer in place; every other app message stays a toast
    const notice = noticeFromNotification(notification);
    if (notice) {
      pushNotice(notice);
      return;
    }
    toast.info(notification.title, {
      description: notification.body,
      ...(link ? { action: { label: shellMessages.t('shell.show'), onClick: () => void navigate({ to: link }) } } : {}),
    });
  });
  return null;
}

const CHAT_ITEM = allNavItems.find((i) => i.to === '/chat') ?? null;

/**
 * Authenticated app layout.
 *
 * Desktop / tablet (md+), drawn on window chrome (translucent on macOS):
 *
 *   ┌──────────────────── TopBar (title bar row, slots) ─────────────────────┐
 *   │ Sidebar (sections + the active one's │ content: <main> │ RightSidebar │
 *   │ sub-items, collapsible to icons)     │           StatusBar            │
 *   └────────────────────────────────────────────────────────────────────────┘
 *
 * The left column (Sidebar, PLQ-493 / D44) is one menu: every section by name, the active section's
 * sub-items (`sidebarSections`) nested below its row, Marketplace / Support / Settings and the account
 * menu at the bottom. ⌘\ collapses it to icons with tooltips (remembered per user,
 * `useSidebarCollapsed`); pages read `useSectionSidebarOpen()` to show their in-page navigation only
 * while the sub-items are not in the sidebar. The right
 * column (RightSidebar, PLQ-444) mirrors it: on every screen, ⌥⌘\ hides it (remembered per user),
 * sections register blocks (`rightSidebarSections`), screens add their own `<RightPanel>` content
 * and read `useRightSidebarOpen()` for in-page stand-ins; phones get it as a sheet.
 *
 * Phones: TopNav header + content + BottomNav; the drawer shows the active section's lists.
 */
export function Shell() {
  const { settings } = useSession();
  useSyncedTheme(settings.theme);
  useSyncedLocale(settings.locale);
  const [drawer, setDrawer] = useState(false);
  const drawerPresence = usePresence(drawer);
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  useEffect(() => setDrawer(false), [pathname]);
  const active = activeNavItem(pathname, allNavItems);
  // pages outside every section get the fallback (top bar, right sidebar)
  const section = active ?? FALLBACK_NAV_ITEM;
  const [collapsed, toggleCollapsed] = useSidebarCollapsed();
  const sidebarOpen = !collapsed;

  return (
    <SectionSidebarContext.Provider value={sidebarOpen}>
      <div className="sidebar-vibrant flex h-full flex-col overflow-hidden bg-sidebar">
        <a
          href="#main"
          onClick={(e) => {
            e.preventDefault();
            document.getElementById('main')?.focus();
          }}
          className="sr-only z-[70] rounded-lg bg-surface text-sm font-medium text-fg shadow-pop ring-2 ring-ring focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:px-4 focus:py-2 focus:outline-none"
        >
          {shellMessages.t('shell.skip')}
        </a>
        <TopBar section={section} collapsed={collapsed} onToggleSidebar={toggleCollapsed} />
        <div className="flex min-h-0 flex-1">
          <div className="hidden h-full text-sidebar-fg md:flex">
            <Sidebar active={active} collapsed={collapsed} />
          </div>
          {drawerPresence.mounted && (
            <div ref={drawerPresence.ref} inert={!drawer} className="fixed inset-0 z-40 md:hidden">
              <div data-state={drawerPresence.state} className="absolute inset-0 motion-fade bg-black/50" onClick={() => setDrawer(false)} />
              <DrawerSidebar item={active} chat={CHAT_ITEM} state={drawerPresence.state} className="relative z-10 motion-drawer-left shadow-pop safe-area-pad" />
            </div>
          )}
          {/* the content sheet: opaque, its top-left corner rounded against the chrome */}
          <div className="flex min-w-0 flex-1 flex-col overflow-hidden bg-bg md:rounded-tl-xl md:border-t md:border-l md:border-border/60">
            <TopNav onOpenSidebar={() => setDrawer(true)} />
            <ServerContractBanner />
            {/* <main> and the screen's right panel (RightPanel: overlay, or its own column on xl+) */}
            <div className="relative flex min-h-0 flex-1 overflow-hidden">
              <main id="main" tabIndex={-1} className="min-w-0 flex-1 overflow-auto bg-honeycomb outline-none [view-transition-name:hive-page]">
                <Outlet />
              </main>
              <RightSidebar section={section} />
            </div>
            <StatusBar />
            <BottomNav />
          </div>
        </div>
        <NotificationBridge />
        <NoticeIsland />
        <SoundBridge />
        <GlobalShortcuts />
        <CommandPaletteHost />
        <ProfileCardHost />
        <ActivityHeartbeat />
        <RecentsTracker />
        {moduleBackgrounds.map(({ id, Component }) => (
          <Component key={id} />
        ))}
      </div>
    </SectionSidebarContext.Provider>
  );
}
