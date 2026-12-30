import { useMemo } from 'react';
import {
  Bell,
  BookOpen,
  Bot,
  Building2,
  FolderKanban,
  Globe,
  KeyRound,
  Laptop,
  MonitorSmartphone,
  Palette,
  Plug,
  ShieldCheck,
  SlidersHorizontal,
  Sparkles,
  ToggleRight,
  User as UserIcon,
  Users,
  type LucideIcon,
} from 'lucide-react';
import type { OrgRole } from '@hive/contracts';
import type { SettingsGroup, SettingsPanelId, SettingsScope, SettingsSection } from '@/module-api';
import { lazyRecord } from '@/lib/i18n';
import { useModulesOff } from '@/lib/org-modules';
import { moduleOf, settingsSections } from '../modules';
import { useSession } from '../session';
import { settingsMessages } from '../settings.messages';

export const GROUP_ORDER: readonly SettingsGroup[] = ['account', 'agents', 'team', 'connections', 'app'];
export const GROUP_LABEL: Readonly<Record<SettingsGroup, string>> = lazyRecord(GROUP_ORDER, (g) => settingsMessages.t(`group.${g}`));

const TAB_ALIASES: Readonly<Record<string, string>> = { 'agents-chain-brake': 'agents-autonomy' };

type NamedPanelId = 'agent-work' | 'agent-safety' | 'integrations' | 'features';

interface PanelPlace {
  id: SettingsPanelId;
  group: SettingsGroup;
  icon: LucideIcon;
  named?: NamedPanelId;
}

export const SETTINGS_PANELS: readonly PanelPlace[] = [
  { id: 'profile', group: 'account', icon: UserIcon },
  { id: 'appearance', group: 'account', icon: Palette },
  { id: 'notifications', group: 'account', icon: Bell },
  { id: 'ai-accounts', group: 'account', icon: Sparkles },
  { id: 'tokens', group: 'account', icon: KeyRound },
  { id: 'agent-work', group: 'agents', icon: Bot, named: 'agent-work' },
  { id: 'agent-safety', group: 'agents', icon: SlidersHorizontal, named: 'agent-safety' },
  { id: 'agents-network', group: 'agents', icon: Globe },
  { id: 'workflows-gate-rules', group: 'agents', icon: ShieldCheck },
  { id: 'org', group: 'team', icon: Building2 },
  { id: 'team', group: 'team', icon: Users },
  { id: 'projects', group: 'team', icon: FolderKanban },
  { id: 'devices', group: 'connections', icon: Laptop },
  { id: 'integrations', group: 'connections', icon: Plug, named: 'integrations' },
  { id: 'knowledge-search', group: 'connections', icon: BookOpen },
  { id: 'app', group: 'app', icon: MonitorSmartphone },
  { id: 'features', group: 'app', icon: ToggleRight, named: 'features' },
];

export type CoreSectionId = 'profile' | 'appearance' | 'notifications' | 'tokens' | 'org' | 'projects' | 'modules' | 'app' | 'experimental';

export type SettingsSectionInfo = Omit<SettingsSection, 'component'> & Partial<Pick<SettingsSection, 'component'>>;

const core = (id: CoreSectionId, panel: SettingsPanelId, scope: SettingsScope, order: number, keywords: readonly string[], minRole?: OrgRole): SettingsSectionInfo => ({
  id,
  panel,
  get label() {
    return settingsMessages.t(`panel.${id}`);
  },
  get hint() {
    return settingsMessages.t(`hint.${id}`);
  },
  scope,
  order,
  keywords,
  ...(minRole ? { minRole } : {}),
});

const CORE_SECTIONS: readonly SettingsSectionInfo[] = [
  core('profile', 'profile', 'personal', 0, ['konto', 'account', 'profile', 'profil', 'avatar', 'hasło', 'password', 'odpowiedzi agentów', 'reply style']),
  core('appearance', 'appearance', 'personal', 0, ['motyw', 'dymki', 'tapeta', 'rozmiar tekstu', 'gęstość', 'czat', 'język', 'theme', 'language', 'appearance']),
  core('notifications', 'notifications', 'personal', 0, ['dźwięk', 'wyciszenie', 'alerty', 'notifications', 'sound']),
  core('tokens', 'tokens', 'personal', 0, ['token', 'api', 'claude code', 'mcp', 'skrypt', 'script']),
  core('org', 'org', 'org', 0, ['członkowie', 'role', 'zaproszenie', 'members', 'invite', 'organizacja', 'organization']),
  core('projects', 'projects', 'org', 0, ['repozytorium', 'github', 'linear', 'sentry', 'repository', 'projects']),
  core('app', 'app', 'personal', 0, ['aktualizacja', 'serwer', 'pasek stanu', 'update', 'server', 'status bar', 'desktop', 'przewodnik', 'pulpit', 'guide', 'companion']),
  core('experimental', 'features', 'mixed', 0, ['podgląd', 'preview', 'beta', 'herdr', 'orca', 'rex', 'eksperymentalne', 'experimental', 'dokument kanału', 'channel document']),
  core('modules', 'features', 'org', 10, ['moduł', 'module', 'wyłącz', 'turn off'], 'admin'),
];

const ALL_SECTIONS: readonly SettingsSectionInfo[] = [...CORE_SECTIONS, ...settingsSections];
const PANEL_OF_SECTION: ReadonlyMap<string, SettingsPanelId> = new Map(ALL_SECTIONS.map((s) => [s.id, s.panel]));

export interface SettingsPanelInfo {
  id: SettingsPanelId;
  label: string;
  hint: string;
  icon: LucideIcon;
  group: SettingsGroup;
  scope: SettingsScope | null;
  adminOnly: boolean;
  sections: readonly SettingsSectionInfo[];
}

function sharedScope(sections: readonly SettingsSectionInfo[]): SettingsScope | null {
  const first = sections[0]?.scope ?? null;
  return sections.every((s) => s.scope === first) ? first : null;
}

function panelInfo({ id, group, icon, named }: PanelPlace, sections: readonly SettingsSectionInfo[]): SettingsPanelInfo {
  const only = sections[0]!;
  return {
    id,
    group,
    icon,
    get label() {
      return named ? settingsMessages.t(`merged.${named}`) : only.label;
    },
    get hint() {
      return named && sections.length > 1 ? settingsMessages.t(`merged.${named}.hint`) : only.hint;
    },
    scope: sharedScope(sections),
    adminOnly: sections.every((s) => s.minRole === 'admin' || s.minRole === 'owner'),
    sections,
  };
}

export function settingsPanelInfos(isAllowed: (role: OrgRole) => boolean, off: ReadonlySet<string> = new Set()): SettingsPanelInfo[] {
  const visible = ALL_SECTIONS.filter((s) => (!s.minRole || isAllowed(s.minRole)) && !off.has(moduleOf(s) ?? ''));
  return SETTINGS_PANELS.flatMap((place) => {
    const sections = visible.filter((s) => s.panel === place.id).sort((a, b) => a.order - b.order);
    return sections.length > 0 ? [panelInfo(place, sections)] : [];
  });
}

export function useSettingsPanelInfos(): SettingsPanelInfo[] {
  const { hasRole } = useSession();
  const off = useModulesOff();
  return useMemo(() => settingsPanelInfos(hasRole, off), [hasRole, off]);
}

export interface SettingsPlace {
  panel: SettingsPanelInfo | null;
  section: SettingsSectionInfo | null;
}

export function findSettingsPlace(panels: readonly SettingsPanelInfo[], tab: unknown): SettingsPlace {
  if (typeof tab !== 'string') return { panel: null, section: null };
  const id = TAB_ALIASES[tab] ?? tab;
  const panel = panels.find((p) => p.id === id) ?? panels.find((p) => p.id === PANEL_OF_SECTION.get(id)) ?? null;
  return { panel, section: panel?.sections.find((s) => s.id === id) ?? null };
}

export function panelTabs(panel: SettingsPanelInfo): string[] {
  const ids = ALL_SECTIONS.filter((s) => s.panel === panel.id).map((s) => s.id);
  const old = Object.keys(TAB_ALIASES).filter((alias) => ids.includes(TAB_ALIASES[alias]!));
  return [...ids, ...old].filter((id) => id !== panel.id);
}
