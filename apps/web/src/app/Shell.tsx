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
import { useModulesOff } from '@/lib/org-modules';
import { moduleBackgrounds } from './modules';
import { ModuleRouteGate } from './ModuleOffPage';
import { useSession } from './session';
import { DrawerSidebar, Sidebar } from './Sidebar';
import { BottomNav, TopNav, useNavItems } from './TopNav';
import { TopBar } from './TopBar';
import { shellMessages } from './messages';
import { activeNavItem, useSidebarCollapsed } from './shell-layout';
import { CommandPaletteHost } from './CommandPalette';
import { WhatsNewHost } from './whats-new/WhatsNew';
import { ProfileCardHost } from './profile/ProfileCardHost';
import { StatusBar } from './status-bar/StatusBar';
import { ServerContractBanner } from './ServerContractBanner';
import { ModuleSlot } from '@/lib/slots';
import { GlobalShortcuts, RecentsTracker } from './GlobalShortcuts';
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

/**
 * Authenticated app layout.
 *
 * Desktop / tablet (md+), drawn on window chrome (translucent on macOS):
 *
 *   ┌──────────────── TopBar (title bar row, slots) ────────────────┐
 *   │ Sidebar (sections + the active one's │ content: <main>         │
 *   │ sub-items, collapsible to icons)     │ StatusBar               │
 *   └───────────────────────────────────────────────────────────────┘
 *
 * The left column (Sidebar, PLQ-493 / D44, D59) is one menu: every section by name, Chat's and
 * Tasks' entity lists (`sidebarSections`) nested below their row while active, Marketplace / Support /
 * Settings and the account menu at the bottom. ⌘\ collapses it to icons with tooltips (remembered per
 * user, `useSidebarCollapsed`). A section's sub-pages and views are tabs on its screen (`NavTabs`,
 * D59), never sidebar rows. There is no right column (D61, supersedes PLQ-444's right sidebar): a
 * screen's secondary content lives on the page itself (a header area, a details card or aside), its
 * actions and settings in the page header's "…" menu, longer forms in a dialog opened from there.
 * Only the workflow editor keeps a panel of its own next to the graph.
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
  // PLQ-639 (D86): sections, backgrounds and pages of modules switched off in the org are left out
  const off = useModulesOff();
  const navItems = useNavItems();
  const active = activeNavItem(pathname, navItems);
  const chatItem = navItems.find((i) => i.to === '/chat') ?? null;
  const [collapsed, toggleCollapsed] = useSidebarCollapsed();

  return (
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
      <TopBar collapsed={collapsed} onToggleSidebar={toggleCollapsed} />
      <div className="flex min-h-0 flex-1">
        <div className="hidden h-full text-sidebar-fg md:flex">
          <Sidebar active={active} collapsed={collapsed} />
        </div>
        {drawerPresence.mounted && (
          <div ref={drawerPresence.ref} inert={!drawer} className="fixed inset-0 z-40 md:hidden">
            <div data-state={drawerPresence.state} className="absolute inset-0 motion-fade bg-black/50" onClick={() => setDrawer(false)} />
            <DrawerSidebar item={active} chat={chatItem} state={drawerPresence.state} className="relative z-10 motion-drawer-left shadow-pop safe-area-pad" />
          </div>
        )}
        {/* the content plane: flat and opaque, one tone lighter than the chrome; that tone is the only separation (no frame, no shadow) */}
        <div className="flex min-w-0 flex-1 flex-col overflow-hidden bg-bg">
          <TopNav onOpenSidebar={() => setDrawer(true)} />
          <ServerContractBanner />
          {/* PLQ-635: module strips above the content (the agents module's transitional server mode warning) */}
          <ModuleSlot name="shell.banner" props={{}} />
          <div className="relative flex min-h-0 flex-1 overflow-hidden">
            {/* no permanent view-transition-name: styles.css names it `hive-page` only during a route transition */}
            <main id="main" tabIndex={-1} className="min-w-0 flex-1 overflow-auto bg-bg outline-none">
              <ModuleRouteGate>
                <Outlet />
              </ModuleRouteGate>
            </main>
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
      <WhatsNewHost />
      <ProfileCardHost />
      <RecentsTracker />
      {moduleBackgrounds
        .filter(({ id }) => !off.has(id))
        .map(({ id, Component }) => (
          <Component key={id} />
        ))}
    </div>
  );
}
