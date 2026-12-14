import { useMemo, type ComponentType } from 'react';
import { Blocks, Bell, Building2, FlaskConical, FolderKanban, KeyRound, MonitorSmartphone, Palette, User as UserIcon, type LucideIcon } from 'lucide-react';
import type { OrgRole } from '@hive/contracts';
import type { SettingsGroup, SettingsScope } from '@/module-api';
import { lazyRecord } from '@/lib/i18n';
import { useModulesOff } from '@/lib/org-modules';
import { useServerCapability } from '@/lib/server-contract';
import { moduleOf, settingsPanels } from '../modules';
import { useSession } from '../session';
import { settingsMessages } from '../settings.messages';

export const GROUP_ORDER: readonly SettingsGroup[] = ['account', 'agents', 'safety', 'team', 'connections', 'app'];
export const GROUP_LABEL: Readonly<Record<SettingsGroup, string>> = lazyRecord(GROUP_ORDER, (g) => settingsMessages.t(`group.${g}`));

export const TAB_ALIASES: Readonly<Record<string, string>> = { 'agents-chain-brake': 'agents-autonomy' };

export interface SettingsPanelInfo {
  id: string;
  label: string;
  hint: string;
  icon: LucideIcon;
  group: SettingsGroup;
  scope: SettingsScope;
  keywords: readonly string[];
  order: number;
  adminOnly: boolean;
  component?: ComponentType;
}

export type CorePanelId = 'profile' | 'appearance' | 'notifications' | 'tokens' | 'org' | 'projects' | 'modules' | 'app' | 'experimental';

const core = (id: CorePanelId, icon: LucideIcon, group: SettingsGroup, scope: SettingsScope, order: number, keywords: readonly string[]): SettingsPanelInfo => ({
  id,
  get label() {
    return settingsMessages.t(`panel.${id}`);
  },
  get hint() {
    return settingsMessages.t(`hint.${id}`);
  },
  icon,
  group,
  scope,
  order,
  keywords,
  adminOnly: id === 'modules',
});

const CORE_PANELS: readonly SettingsPanelInfo[] = [
  core('profile', UserIcon, 'account', 'personal', 0, ['konto', 'account', 'profile', 'profil', 'avatar']),
  core('appearance', Palette, 'account', 'personal', 1, ['motyw', 'dymki', 'tapeta', 'rozmiar tekstu', 'gęstość', 'czat', 'język', 'theme', 'language', 'appearance']),
  core('notifications', Bell, 'account', 'personal', 2, ['dźwięk', 'wyciszenie', 'alerty', 'notifications', 'sound']),
  core('tokens', KeyRound, 'account', 'personal', 20, ['token', 'api', 'claude code', 'mcp', 'skrypt', 'script']),
  core('org', Building2, 'team', 'org', 0, ['członkowie', 'role', 'zaproszenie', 'members', 'invite', 'organizacja', 'organization']),
  core('projects', FolderKanban, 'team', 'org', 20, ['repozytorium', 'github', 'linear', 'sentry', 'repository', 'projects']),
  core('modules', Blocks, 'team', 'org', 30, ['moduł', 'module', 'wyłącz', 'turn off']),
  core('app', MonitorSmartphone, 'app', 'personal', 0, ['aktualizacja', 'serwer', 'pasek stanu', 'update', 'server', 'status bar', 'desktop', 'przewodnik', 'pulpit', 'guide', 'companion']),
  core('experimental', FlaskConical, 'app', 'mixed', 10, ['podgląd', 'preview', 'beta', 'herdr']),
];

export function settingsPanelInfos(isAllowed: (role: OrgRole) => boolean, opts: { modules?: boolean; off?: ReadonlySet<string> } = {}): SettingsPanelInfo[] {
  const corePanels = CORE_PANELS.filter((p) => p.id !== 'modules' || (opts.modules && isAllowed('admin')));
  const modulePanels: SettingsPanelInfo[] = settingsPanels
    .filter((p) => (!p.minRole || isAllowed(p.minRole)) && !opts.off?.has(moduleOf(p) ?? ''))
    .map((p) => ({
      id: p.id,
      get label() {
        return p.label;
      },
      get hint() {
        return p.hint;
      },
      icon: p.icon ?? Palette,
      group: p.group,
      scope: p.scope,
      keywords: p.keywords ?? [],
      order: p.order,
      adminOnly: p.minRole === 'admin' || p.minRole === 'owner',
      component: p.component,
    }));
  return [...corePanels, ...modulePanels].sort((a, b) => GROUP_ORDER.indexOf(a.group) - GROUP_ORDER.indexOf(b.group) || a.order - b.order);
}

export function useSettingsPanelInfos(): SettingsPanelInfo[] {
  const { hasRole } = useSession();
  const off = useModulesOff();
  const modules = useServerCapability('org-modules') === true;
  return useMemo(() => settingsPanelInfos(hasRole, { modules, off }), [hasRole, modules, off]);
}
