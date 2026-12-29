import type { ComponentType } from 'react';
import { parseLocalePreference } from '@/lib/i18n';
import { soundPrefs } from '@/lib/notification-sound';
import { useTheme } from '@/lib/theme';
import { ExperimentalPanel, useExperimentalValue } from '../ExperimentalPanel';
import { ModulesPanel, useModulesValue } from '../ModulesPanel';
import { NOTIFICATION_KINDS } from '../NotificationsSettings';
import { OwnProfileCard } from '../profile/OwnProfileCard';
import { useSession } from '../session';
import { settingsMessages } from '../settings.messages';
import { AppearancePanel, LANGUAGES } from './AppearancePanel';
import { AppPanel } from './AppPanel';
import { OrgPanel, useOrgMembers } from './OrgPanel';
import type { CoreSectionId, SettingsSectionInfo } from './panels';
import { PasswordSection } from './PasswordSection';
import { ProjectsPanel } from './ProjectsPanel';
import { NotificationsPanel, withSlot } from './SlotCards';
import { TokensPanel, useApiTokens } from './TokensPanel';

const { t } = settingsMessages;

interface CoreSectionParts {
  component: ComponentType;
  useValue?: () => string | null;
}

function useProfileValue(): string | null {
  return useSession().user.name;
}

function useAppearanceValue(): string | null {
  const { settings } = useSession();
  const [theme] = useTheme();
  const wanted = parseLocalePreference(settings.locale) ?? 'en';
  const language = LANGUAGES.find((l) => l.id === wanted)?.label() ?? wanted;
  return t('value.appearance', { theme: t(`theme.${theme}`), language });
}

function useNotificationsValue(): string | null {
  const { settings } = useSession();
  const off = NOTIFICATION_KINDS.filter((k) => settings.notifications?.[k] === false).map((k) => t(`notif.kind.${k}`));
  const kinds = off.length ? t('value.notifications.off', { list: off.join(', ') }) : t('value.notifications.all');
  return `${kinds} · ${soundPrefs(settings).enabled ? t('value.soundsOn') : t('value.soundsOff')}`;
}

function useTokensValue(): string | null {
  const { data, isError } = useApiTokens();
  return data && !isError ? t('value.tokens', { count: data.tokens.length }) : null;
}

function useMembersValue(): string | null {
  const { data, isError } = useOrgMembers();
  return data && !isError ? t('org.memberCount', { count: data.members.length }) : null;
}

function useProjectsValue(): string | null {
  return t('projectsCount', { count: useSession().projects.length });
}

function ProfilePanel() {
  return <OwnProfileCard />;
}

const ProfileSlot = withSlot('profile', ProfilePanel);

function ProfileSection() {
  return (
    <div className="space-y-5">
      <ProfileSlot />
      <PasswordSection />
    </div>
  );
}

const CORE: Readonly<Record<CoreSectionId, CoreSectionParts>> = {
  profile: { component: ProfileSection, useValue: useProfileValue },
  appearance: { component: withSlot('appearance', AppearancePanel), useValue: useAppearanceValue },
  notifications: { component: NotificationsPanel, useValue: useNotificationsValue },
  tokens: { component: withSlot('tokens', TokensPanel), useValue: useTokensValue },
  org: { component: OrgPanel, useValue: useMembersValue },
  projects: { component: ProjectsPanel, useValue: useProjectsValue },
  modules: { component: ModulesPanel, useValue: useModulesValue },
  app: { component: withSlot('app', AppPanel) },
  experimental: { component: withSlot('experimental', ExperimentalPanel), useValue: useExperimentalValue },
};

export function sectionComponent(section: SettingsSectionInfo): ComponentType {
  return section.component ?? CORE[section.id as CoreSectionId].component;
}

export function sectionValueHook(section: SettingsSectionInfo): (() => string | null) | undefined {
  return section.component ? section.useValue : CORE[section.id as CoreSectionId].useValue;
}
