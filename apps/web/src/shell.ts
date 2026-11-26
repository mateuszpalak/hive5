/**
 * Shell API for web modules — import from '@/shell' (not from '@/app/*').
 * NOTE: nothing imported here may import './app/modules' (module registry) — that would create an
 * import cycle with the eagerly-globbed module.tsx files.
 */
export { useSession, type SessionValue } from './app/session';
export { SidebarHeading, SidebarItem, SidebarAddButton } from './app/sidebar-parts';
export { ComingSoon } from './app/ComingSoon';
export { defineWebModule, type WebModule, type NavItem, type SidebarSection, type SettingsPanel } from './module-api';
export { api, ApiError, apiUrl } from './lib/api';
export { ws } from './lib/ws';
export { useWsEvent, useWsTopic, useWsStatus, usePresence, useOnlineUsers, useTyping } from './lib/hooks';
export { queryClient, coreKeys } from './lib/query';
export { platform } from './platform';
export { useFeature, useFeatures, FeatureGate, isFeatureOn, featureKeys } from './lib/features';
export { PublishButton } from './app/PublishDialog';
export type { PublishPayload } from './lib/publish';
export { RunnerSelect, runnerLabel, useRunnerDeviceList } from './app/RunnerSelect';
export { HandoffButton, HandoffDialog, LimitBar, availableLabel, teamKeys, useTeamLimits, type HandoffTarget } from './app/HandoffDialog';
export type { AttachMode, CoreScreen, LocalCoreSession } from './platform';
