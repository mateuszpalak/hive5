import { useEffect, useState } from 'react';
import { Outlet, useNavigate, useRouterState } from '@tanstack/react-router';
import type { HiveNotification } from '@hive/contracts';
import { clientId, nativeNotificationAllowed } from '@/lib/activity';
import { useWsEvent } from '@/lib/hooks';
import { isLinkOnScreen } from '@/lib/links';
import { buzz, shouldBuzz, soundPrefs } from '@/lib/notification-sound';
import { installAudioUnlock } from '@/lib/sounds';
import { useSyncedTheme } from '@/lib/theme';
import { platform } from '@/platform';
import { toast } from '@/ui';
import { moduleBackgrounds } from './modules';
import { useSession } from './session';
import { Sidebar } from './Sidebar';
import { BottomNav, TopNav } from './TopNav';
import { CommandPaletteHost } from './CommandPalette';
import { ProfileCardHost } from './profile/ProfileCardHost';
import { StatusBar } from './status-bar/StatusBar';
import { ActivityHeartbeat, GlobalShortcuts, RecentsTracker } from './GlobalShortcuts';

function NotificationBridge() {
  const navigate = useNavigate();
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  const { settings } = useSession();
  useEffect(() => installAudioUnlock(), []);
  /** PLQ-411: the bee buzz for mentions, DMs and decisions (throttled; silent when on screen) */
  const maybeBuzz = (notification: HiveNotification, foreground: boolean): boolean => {
    const prefs = soundPrefs(settings);
    const nativeAllowed = nativeNotificationAllowed(notification, { thisDeviceFocused: false, clientId });
    return shouldBuzz(notification, { prefs, foreground, pathname, nativeAllowed }) && buzz(prefs.volume);
  };
  useWsEvent('notification.quiet', ({ notification }) => void maybeBuzz(notification, platform.isForeground()));
  useWsEvent('notification', ({ notification }) => {
    const link = notification.link;
    const foreground = platform.isForeground();
    // already looking at it (e.g. the DM where the message arrived): no toast, no native popup
    if (foreground && isLinkOnScreen(link, pathname)) return;
    const buzzed = maybeBuzz(notification, foreground);
    // PLAN §15.1 p.6: no native popup while I'm active in Hive5 on another device
    if (nativeNotificationAllowed(notification, { thisDeviceFocused: foreground, clientId })) {
      void platform.notify({ title: notification.title, body: notification.body, ...(link ? { link } : {}), ...(buzzed ? { silent: true } : {}) });
    }
    toast.info(notification.title, {
      description: notification.body,
      ...(link ? { action: { label: 'Pokaż', onClick: () => void navigate({ to: link }) } } : {}),
    });
  });
  return null;
}

/** Authenticated app layout: sidebar (drawer on phones) + top nav + routed content. */
export function Shell() {
  const { settings } = useSession();
  useSyncedTheme(settings.theme);
  const [drawer, setDrawer] = useState(false);
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  useEffect(() => setDrawer(false), [pathname]);

  return (
    <div className="flex h-full overflow-hidden">
      <a
        href="#main"
        onClick={(e) => {
          e.preventDefault();
          document.getElementById('main')?.focus();
        }}
        className="sr-only z-[70] rounded-lg bg-surface text-sm font-medium text-fg shadow-pop ring-2 ring-ring focus:not-sr-only focus:fixed focus:top-3 focus:left-3 focus:px-4 focus:py-2 focus:outline-none"
      >
        Przejdź do treści
      </a>
      <Sidebar className="sidebar-vibrant hidden md:flex" />
      {drawer && (
        <div className="fixed inset-0 z-40 md:hidden">
          <div className="absolute inset-0 animate-fade-in bg-black/50" onClick={() => setDrawer(false)} />
          <Sidebar className="relative z-10 animate-pop-in shadow-pop safe-area-pad" />
        </div>
      )}
      <div className="flex min-w-0 flex-1 flex-col bg-bg">
        <TopNav onOpenSidebar={() => setDrawer(true)} />
        <main id="main" tabIndex={-1} className="min-h-0 flex-1 overflow-auto bg-honeycomb outline-none [view-transition-name:hive-page]">
          <Outlet />
        </main>
        <StatusBar />
        <BottomNav />
      </div>
      <NotificationBridge />
      <GlobalShortcuts />
      <CommandPaletteHost />
      <ProfileCardHost />
      <ActivityHeartbeat />
      <RecentsTracker />
      {moduleBackgrounds.map(({ id, Component }) => (
        <Component key={id} />
      ))}
    </div>
  );
}
