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
import { BEE_HUES, BeeMark, cn, toast, usePresence } from '@/ui';
import { useModulesOff } from '@/lib/org-modules';
import { moduleBackgrounds } from './modules';
import { ModuleRouteGate } from './ModuleOffPage';
import { useSession } from './session';
import { shellMessages } from './messages';
import { activeNavItem, HOME_PATH, useNavItems } from './shell/nav';
import { usePanelCollapsed } from './shell/layout';
import { usePhoneChromeHidden } from './shell/phone-chrome';
import { Rail } from './shell/Rail';
import { SectionPanel } from './shell/SectionPanel';
import { PhoneTopBar, TopBar } from './shell/TopBar';
import { BottomNav } from './shell/BottomNav';
import { CommandPaletteHost } from './CommandPalette';
import { WhatsNewHost } from './whats-new/WhatsNew';
import { ProfileCardHost } from './profile/ProfileCardHost';
import { StatusBar } from './status-bar/StatusBar';
import { ServerContractBanner } from './ServerContractBanner';
import { ConnectionBanner } from './ConnectionBanner';
import { ModuleSlot } from '@/lib/slots';
import { GlobalShortcuts, RecentsTracker } from './GlobalShortcuts';
import { SoundBridge } from './SoundBridge';
import { NoticeIsland } from './notice-island/NoticeIsland';
import { noticeFromNotification, pushNotice } from './notice-island/store';

function NotificationBridge() {
  const navigate = useNavigate();
  const here = useRouterState({ select: (s) => s.location.pathname + s.location.searchStr });
  const { settings } = useSession();
  useEffect(() => installAudioUnlock(), []);
  const maybeBuzz = (notification: HiveNotification, foreground: boolean): boolean => {
    const prefs = soundPrefs(settings);
    const event = notificationSound(notification.kind);
    const nativeAllowed = nativeNotificationAllowed(notification, { thisDeviceFocused: false, clientId });
    return !!event && shouldBuzz(notification, { prefs, foreground, pathname: here, nativeAllowed }) && play(event, prefs.volume);
  };
  useWsEvent('notification.quiet', ({ notification }) => {
    void maybeBuzz(notification, platform.isForeground());
    const notice = noticeFromNotification(notification);
    if (notice && !isLinkOnScreen(notification.link, here)) pushNotice(notice);
  });
  useWsEvent('notification', ({ notification }) => {
    const link = notification.link;
    const foreground = platform.isForeground();
    if (foreground && isLinkOnScreen(link, here)) return;
    const buzzed = maybeBuzz(notification, foreground);
    if (nativeNotificationAllowed(notification, { thisDeviceFocused: foreground, clientId })) {
      void platform.notify({ title: notification.title, body: notification.body, ...(link ? { link } : {}), ...(buzzed ? { silent: true } : {}) });
    }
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

function ModuleBackgrounds() {
  const off = useModulesOff();
  return (
    <>
      {moduleBackgrounds
        .filter(({ id }) => !off.has(id))
        .map(({ id, Component }) => (
          <Component key={id} />
        ))}
    </>
  );
}

function GuideChatShell() {
  const { settings } = useSession();
  useSyncedTheme(settings.theme);
  useSyncedLocale(settings.locale);
  return (
    <div className="flex h-full flex-col overflow-hidden bg-bg text-ink">
      <header data-tauri-drag-region className="flex h-12 shrink-0 items-center gap-2.5 border-b border-line px-3.5">
        <span aria-hidden className="grid size-[26px] shrink-0 place-items-center rounded-[7px] bg-waiting">
          <BeeMark hue={BEE_HUES[0]} className="size-[18px]" />
        </span>
        <span className="min-w-0 flex-1 leading-tight">
          <span className="block truncate font-semibold">{shellMessages.t('guideWindow.title')}</span>
          <span className="block truncate text-xs text-muted">{shellMessages.t('guideWindow.hint')}</span>
        </span>
      </header>
      <main id="main" tabIndex={-1} className="min-h-0 min-w-0 flex-1 overflow-auto bg-bg outline-none">
        <ModuleRouteGate>
          <Outlet />
        </ModuleRouteGate>
      </main>
      <ProfileCardHost />
      <ModuleBackgrounds />
    </div>
  );
}

export function Shell() {
  return platform.windowRole === 'guide-chat' ? <GuideChatShell /> : <FullShell />;
}

function FullShell() {
  const { settings } = useSession();
  useSyncedTheme(settings.theme);
  useSyncedLocale(settings.locale);
  const [drawer, setDrawer] = useState(false);
  const drawerPresence = usePresence(drawer);
  const pathname = useRouterState({ select: (s) => s.location.pathname });
  useEffect(() => setDrawer(false), [pathname]);
  const navItems = useNavItems();
  const active = activeNavItem(pathname, navItems);
  const drawerItem = active ?? navItems.find((i) => i.to === HOME_PATH) ?? null;
  const [collapsed, toggleCollapsed] = usePanelCollapsed();
  const panelHidden = collapsed || !active;
  const ownPhoneHeader = usePhoneChromeHidden();

  return (
    <div className="flex h-full flex-col overflow-hidden bg-bg text-ink">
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
      <div className="flex min-h-0 flex-1">
        <div className="hidden h-full md:flex">
          <Rail active={active} />
        </div>
        <div
          inert={panelHidden}
          data-panel-collapsed={panelHidden || undefined}
          className={cn(
            'hidden h-full shrink-0 overflow-hidden border-line transition-[width] duration-(--motion-layout) ease-layout motion-reduce:transition-none md:block',
            panelHidden ? 'w-0' : 'w-section-panel border-r',
          )}
        >
          {active && <SectionPanel item={active} />}
        </div>
        {drawerPresence.mounted && drawerItem && (
          <div ref={drawerPresence.ref} inert={!drawer} className="fixed inset-0 z-40 md:hidden">
            <div data-state={drawerPresence.state} className="absolute inset-0 motion-fade bg-black/55" onClick={() => setDrawer(false)} />
            <SectionPanel item={drawerItem} drawer className="relative z-10 motion-drawer-left border-r border-line shadow-pop safe-area-pad" />
          </div>
        )}
        <div className="flex min-w-0 flex-1 flex-col overflow-hidden bg-bg">
          <TopBar item={active} collapsed={panelHidden} onTogglePanel={toggleCollapsed} />
          {!ownPhoneHeader && <PhoneTopBar item={active} onOpenPanel={() => setDrawer(true)} />}
          <ServerContractBanner />
          <ConnectionBanner />
          <ModuleSlot name="shell.banner" props={{}} />
          <div className="relative flex min-h-0 flex-1 overflow-hidden">
            <main id="main" tabIndex={-1} className="min-w-0 flex-1 overflow-auto bg-bg outline-none">
              <ModuleRouteGate>
                <Outlet />
              </ModuleRouteGate>
            </main>
          </div>
          {!ownPhoneHeader && <BottomNav />}
        </div>
      </div>
      <StatusBar />
      <NotificationBridge />
      <NoticeIsland />
      <SoundBridge />
      <GlobalShortcuts />
      <CommandPaletteHost />
      <WhatsNewHost />
      <ProfileCardHost />
      <RecentsTracker />
      <ModuleBackgrounds />
    </div>
  );
}
