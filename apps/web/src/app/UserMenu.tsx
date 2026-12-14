import { useNavigate } from '@tanstack/react-router';
import { useQueryClient } from '@tanstack/react-query';
import { Check, ListChecks, LogOut } from 'lucide-react';
import { logout } from '@/lib/auth';
import { usePresence } from '@/lib/hooks';
import { coreKeys } from '@/lib/query';
import type { ThemePreference } from '@hive/contracts';
import { useTheme } from '@/lib/theme';
import { ws } from '@/lib/ws';
import { Avatar, Menu, type MenuItem } from '@/ui';
import { useSession } from './session';
import { NavTip } from './NavTip';
import { shellMessages } from './messages';
import { orgMenuItems } from './org-menu';

const THEMES: readonly ThemePreference[] = ['light', 'dark', 'system'];

const THEME_LABEL = { light: 'account.themeLight', dark: 'account.themeDark', system: 'account.themeSystem' } as const;

export function UserMenu() {
  const { user, org, orgs, setOrg, settings, updateSettings } = useSession();
  const presence = usePresence(user.id);
  const [theme, setTheme] = useTheme();
  const chooseTheme = (next: ThemePreference) => {
    setTheme(next);
    void updateSettings({ theme: next });
  };
  const qc = useQueryClient();
  const navigate = useNavigate();
  const { t } = shellMessages;
  return (
    <Menu
      className="w-70 max-w-[calc(100vw-1rem)]"
      items={[
        {
          label: (
            <span className="block min-w-0 py-1 leading-tight">
              <span className="block truncate font-semibold">{user.name}</span>
              <span className="block truncate text-xs text-muted">{user.email}</span>
            </span>
          ),
          icon: <Avatar name={user.name} src={user.avatarUrl} size="md" />,
          hint: t('nav.myProfile'),
          onSelect: () => void navigate({ to: '/people/$userId', params: { userId: user.id } } as never),
        },
        { type: 'separator' },
        ...orgMenuItems(orgs, org, setOrg),
        { type: 'separator' },
        {
          label: t('account.firstSteps'),
          icon: <ListChecks />,
          onSelect: () => {
            void updateSettings({ onboarding: { ...(settings.onboarding ?? {}), [org.id]: { resumed: true } } });
            void navigate({ to: '/dashboard' });
          },
        },
        { type: 'separator' },
        ...THEMES.map<MenuItem>((id) => ({ label: t(THEME_LABEL[id]), ...(theme === id ? { hint: <Check aria-hidden /> } : {}), onSelect: () => chooseTheme(id) })),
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
        <NavTip tip={user.name}>
          <button
            {...p}
            type="button"
            data-nav-item
            aria-label={t('account.label', { name: user.name })}
            className="grid size-9 shrink-0 place-items-center rounded-full transition-colors hover:bg-selected focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none motion-reduce:transition-none pointer-coarse:size-touch"
          >
            <Avatar name={user.name} src={user.avatarUrl} size="sm" status={presence === 'offline' ? 'online' : presence} />
          </button>
        </NavTip>
      )}
    />
  );
}
