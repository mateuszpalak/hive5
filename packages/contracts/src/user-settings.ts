import type { StoredChatAppearance } from './chat-appearance.ts';
import type { OnboardingFlowState } from './onboarding-flow.ts';
import type { Id, IsoDate } from './primitives.ts';
import type { User, OrgWithRole } from './identity.ts';

export type SessionClient = 'web' | 'desktop' | 'mobile' | 'api';

export type ThemePreference = 'light' | 'dark' | 'system';

export interface UserSettings {
  theme?: ThemePreference;
  locale?: 'en' | 'pl' | 'system';
  currentOrgId?: Id;
  currentProjectId?: Id;
  notifications?: { mentions?: boolean; dms?: boolean; approvals?: boolean };
  notificationSound?: NotificationSoundSettings;
  previewFeatures?: Record<string, boolean>;
  agentReplyStyle?: 'simple' | 'technical';
  onboarding?: Record<Id, OnboardingState>;
  agentSetup?: Record<Id, AgentSetupState>;
  chatAppearance?: StoredChatAppearance;
  tasks?: { lastBoard?: Record<Id, Id | 'all'> };
  runEnd?: { mode?: 'end' | 'wait'; window?: '1h' | '24h' | '7d' };
  pinnedAgents?: Record<Id, Id[]>;
  lastSeenRelease?: string;
  onboardingFlow?: OnboardingFlowState;
  [key: string]: unknown;
}

export interface OnboardingState {
  dismissed?: boolean;
  resumed?: boolean;
}

export const AGENT_SETUP_STEPS = ['instructions', 'skills', 'apps', 'permissions', 'project', 'first-task'] as const;
export type AgentSetupStep = (typeof AGENT_SETUP_STEPS)[number];

export interface AgentSetupState {
  createdAt: IsoDate;
  done?: AgentSetupStep[];
  dismissed?: boolean;
  collapsed?: boolean;
}

export interface NotificationSoundSettings {
  enabled?: boolean;
  volume?: number;
  mentions?: boolean;
  dms?: boolean;
  decisions?: boolean;
  sent?: boolean;
  approved?: boolean;
  runDone?: boolean;
  errors?: boolean;
  handoffs?: boolean;
}

export const NOTIFICATION_SOUND_DEFAULTS: Required<NotificationSoundSettings> = {
  enabled: true,
  volume: 0.6,
  mentions: true,
  dms: true,
  decisions: true,
  sent: false,
  approved: true,
  runDone: true,
  errors: true,
  handoffs: true,
};

export interface Me {
  user: User;
  orgs: OrgWithRole[];
  settings: UserSettings;
}
