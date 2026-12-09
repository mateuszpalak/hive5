import { useNavigate } from '@tanstack/react-router';
import { useQueryClient } from '@tanstack/react-query';
import { Check, ChevronsUpDown, ListChecks, LogOut, Monitor, Moon, Sun } from 'lucide-react';
import { logout } from '@/lib/auth';
import { usePresence } from '@/lib/hooks';
import { coreKeys } from '@/lib/query';
import type { ThemePreference } from '@hive/contracts';
import { useTheme } from '@/lib/theme';
import { ws } from '@/lib/ws';
import { Avatar, cn, Menu } from '@/ui';
import { useSession } from './session';
import { NavTip } from './NavTip';
import { shellMessages } from './messages';
import { orgMenuItems } from './org-menu';

/**
 * The account menu at the bottom of the desktop sidebar: my profile (PLQ-467), the organization
 * (PLQ-632: its name, or the switcher when I belong to more than one), "First steps" (U7), theme and
 * sign out. Settings sit right above it in the sidebar; the Claude limits live in the
 * status bar only. Collapsed sidebar: the avatar alone, with the name as a tooltip.
 */
export function UserMenu({ collapsed }: { collapsed: boolean }) {
  const { user, org, orgs, setOrg, settings, updateSettings } = useSession();
  const presence = usePresence(user.id);
  const [theme, setTheme] = useTheme();
  // PLQ-598: save like Settings -> Appearance and the command palette, so the choice survives a reload
  // (useSyncedTheme would otherwise put the saved server value back) and follows me to other devices
  const chooseTheme = (next: ThemePreference) => {
    setTheme(next);
    void updateSettings({ theme: next });
  };
  const qc = useQueryClient();
  const navigate = useNavigate();
  const { t } = shellMessages;
  return (
    <Menu
      items={[
        {
          // PLQ-467: the header is the way to my own profile (the page others see, with "Edit profile")
          label: (
            <span className="block min-w-0">
              <span className="block max-w-56 truncate font-medium">{user.name}</span>
              <span className="block max-w-56 truncate text-xs text-muted">{user.email}</span>
            </span>
          ),
          icon: <Avatar name={user.name} src={user.avatarUrl} size="sm" />,
          hint: t('nav.myProfile'),
          onSelect: () => void navigate({ to: '/people/$userId', params: { userId: user.id } } as never),
        },
        { type: 'separator' },
        // PLQ-632: the organization lives in the account menu too (the top bar has the same picker)
        ...orgMenuItems(orgs, org, setOrg),
        { type: 'separator' },
        {
          // U7: brings back the onboarding bar on the Dashboard (hidden, finished or for an older account)
          label: t('account.firstSteps'),
          icon: <ListChecks />,
          onSelect: () => {
            void updateSettings({ onboarding: { ...(settings.onboarding ?? {}), [org.id]: { resumed: true } } });
            void navigate({ to: '/dashboard' });
          },
        },
        { type: 'separator' },
        { label: t('account.themeLight'), icon: theme === 'light' ? <Check /> : <Sun />, onSelect: () => chooseTheme('light') },
        { label: t('account.themeDark'), icon: theme === 'dark' ? <Check /> : <Moon />, onSelect: () => chooseTheme('dark') },
        { label: t('account.themeSystem'), icon: theme === 'system' ? <Check /> : <Monitor />, onSelect: () => chooseTheme('system') },
        { type: 'separator' },
        {
          label: t('account.logout'),
          icon: <LogOut />,
          danger: true,
          onSelect: () =>
            void logout().then(() => {
              ws.stop();
              qc.setQueryData(coreKeys.me, null);
              qc.clear();
            }),
        },
      ]}
      trigger={(p) => (
        <NavTip tip={collapsed ? user.name : null}>
          <button
            {...p}
            type="button"
            data-nav-item
            aria-label={t('account.label', { name: user.name })}
            className={cn(
              'flex min-w-0 items-center rounded-lg text-left text-sidebar-fg transition-colors hover:bg-hover focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none motion-reduce:transition-none',
              collapsed ? 'size-10 shrink-0 justify-center' : 'h-control-md w-full gap-2.5 px-2',
            )}
          >
            <Avatar name={user.name} src={user.avatarUrl} size="sm" status={presence === 'offline' ? 'online' : presence} />
            {!collapsed && (
              <>
                <span className="min-w-0 flex-1 truncate text-sm font-medium">{user.name}</span>
                <ChevronsUpDown className="size-3.5 shrink-0 text-sidebar-muted" aria-hidden />
              </>
            )}
          </button>
        </NavTip>
      )}
    />
  );
}
