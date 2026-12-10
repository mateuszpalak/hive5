/**
 * Shell API for web modules: import from '@/shell' (not from '@/app/*').
 * NOTE: nothing imported here may import './app/modules' (module registry); that would create an
 * import cycle with the eagerly-globbed module.tsx files.
 */
export { useSession, type SessionValue } from './app/session';
export {
  SidebarHeading,
  SidebarItem,
  SidebarLink,
  SidebarDetailLink,
  SidebarNavGroup,
  SidebarAddButton,
  SidebarMore,
  collapseList,
  useSidebarExpanded,
  useSidebarExpandedSet,
} from './app/sidebar-parts';
export { useSidebarFilter } from './app/sidebar-filter';
export { usePinnedAgents, pinAgentLabel, pinAgentMenuItem, type PinnedAgentsApi } from './app/pinned-agents';
export { REST_GROUP, arrangeGroups, createGroup, deleteGroup, groupOf, moveGroup, moveItem, newGroupId, nudgeItem, renameGroup, useSidebarGroups, type SidebarGroupsApi } from './app/sidebar-groups';
export { SidebarTree, SidebarTreeGroup, SidebarTreeItem, SidebarTreeMore, SidebarTreeOverlay, itemMoveMenu, useGroupActions, type GroupCopy, type TreeContainer } from './app/SidebarTree';
export { TopBarSlot, TopBarButton, type TopBarSlotName } from './app/top-bar-slots';
export { CreateProjectDialog } from './app/CreateProjectDialog';
export { ProjectOverrideRow } from './app/ProjectOverrideRow';
export { PickProjectState } from './app/PickProjectState';
export { ProjectScopeSelect, useProjectScope, projectScopeState, type ProjectScope, type ProjectScopeState } from './app/project-scope';
export { useProjectRepos } from './app/use-project-repos';
export { ComingSoon } from './app/ComingSoon';
export {
  defineWebModule,
  type WebModule,
  type NavItem,
  type SidebarSection,
  type SidebarFilter,
  type SettingsPanel,
  type SettingsCard,
  type SettingsCardSlot,
  type PaletteCommand,
  type PaletteCommandContext,
  type ChannelSlotProps,
  type ProjectSlotProps,
  type ChatMessageSlotProps,
  type TaskSlotProps,
  type CatalogIconSlotProps,
  type DecisionSlotProps,
  type WorkflowRunDecisionsSlotProps,
  type HostRunnerSlotProps,
  type OnboardingStepSlotProps,
  type ShellBannerSlotProps,
  type PaletteSource,
  type PaletteSourceInput,
  type PaletteSourceResult,
  type OnboardingFactContext,
  type OnboardingFactSources,
  type ModuleProvides,
  type RunnerSelectProps,
  type RunnerFieldProps,
  type RunWhereFieldProps,
  type HandoffTarget,
  type HandoffDialogProps,
  type HandoffButtonProps,
  type InstallDialogProps,
  type NewAgentRequest,
  type IslandNotice,
  type NoticeKind,
  type NoticeSlotProps,
  type AgentReplySlotProps,
  type AgentDmSlotProps,
  type ComposerToolsSlotProps,
  type AgentProfileSlotProps,
  type ModuleSlotName,
  type ModuleSlotProps,
  type ModuleSlotEntry,
  type ModuleMenuItem,
  type ModuleMenuName,
} from './module-api';
export { ModuleSlot, slotEntries, moduleMenuItems } from './lib/slots';
export { usePaletteCommands, registerPaletteCommands, openCommandPalette, openShortcutsHelp, type PaletteMode } from './lib/commands';
export { fuzzyScore, foldText } from './lib/fuzzy';
export { api, ApiError, apiUrl, ContractError } from './lib/api';
export { errorCodeMessage, type ErrorCode } from './lib/api-errors';
export { ws } from './lib/ws';
export { CAPABILITY_LABEL, serverSupports, useServerCapability, useServerContract } from './lib/server-contract';
export { useWsEvent, useWsTopic, useWsStatus, usePresence, useOnlineUsers, useTyping } from './lib/hooks';
export { queryClient, coreKeys } from './lib/query';
export { platform } from './platform';
export { useFeature, useFeatures, useFeatureState, FeatureGate, isFeatureOn, featureKeys } from './lib/features';
// PLQ-639 (D86): optional modules switched off in the current org
export { useModuleEnabled, useModulesOff, isModuleOn } from './lib/org-modules';
export { PublishButton } from './app/PublishDialog';
export { noticeIsland } from './app/notice-island/store';
export { ProfileTrigger, type ProfileTriggerProps } from './app/profile/ProfileTrigger';
export { openProfileCard, closeProfileCard, type ProfileTarget } from './app/profile/store';
export { PersonProfileCard, type PersonProfileCardProps } from './app/profile/PersonProfile';
export { useOrgMembers, useStartDm } from './app/profile/api';
export { ORG_ROLE_LABEL } from './app/profile/format';
export { InviteDialog } from './app/OrgInvites';
export type { PublishPayload } from './lib/publish';
export { runnerLabel, RunnerSettingsLink } from './app/runner-label';
/**
 * PLQ-635 (PLQ-624): what modules provide to the shell and to each other (`WebModule.provides`):
 * runners (device choices, "Add a device"), agents (server mode, sandbox warning, agent list, "New
 * agent"), team ("Hand off…"), chat (conversations, directory) and marketplace (install dialog).
 * Without the providing module these render nothing / return empty data.
 */
export {
  AddDeviceCard,
  agentTeamTemplate,
  HandoffButton,
  HandoffDialog,
  InstallDialog,
  NoDeviceHint,
  openNewAgent,
  RunnerField,
  RunnerSelect,
  RunWhereField,
  ServerSandboxWarning,
  useAgentList,
  useChatChannels,
  useChatDirectory,
  useProviderConnected,
  useRunnerDeviceList,
  useServerAgents,
} from './app/module-provided';
/** PLQ-580 (D60 h3): the first-run offer of this server's host as the admin's runner (read by the runners module) */
export { clearHostRunnerOffer, hostRunnerOffer } from './app/offer-host-runner';
/** PLQ-577 (D60): the "waiting for a device" notice (a1) */
export { DeviceWaitNotice, formatTimeLeft, useTimeLeft, WaitCountdown } from './app/DeviceWait';
export type { AttachMode, CoreScreen, LocalCoreSession, LocalHerdrStatus } from './platform';
export type { LocalServerState, LocalServerStatus } from './platform';
/** PLQ-534: "Add server (VPS)" over SSH from the desktop app (`platform.vps`, PLQ-533) */
export { VPS_INSTALL_STEPS, commandErrorMessage, vpsErrorCode, vpsHostSchema } from './platform';
export type { TailscalePeer, TailscaleStatus as LocalTailscaleStatus, VpsErrorCode, VpsHostKey, VpsInstallEvent, VpsInstallStep, VpsProbe } from './platform';
export { detectMac, editableHasText, formatShortcut, isEditableTarget, isModalOpen, isTypingEvent, matchesShortcut, shortcutKeys } from './lib/shortcuts';
export { isLinkOnScreen } from './lib/links';
/** PLQ-635: the ⌘K palette model for module palette sources (`WebModule.paletteSources`) and the chat's unread navigation */
export { adjacentUnread, channelIdFromPath, GROUP, hasUnread, isDirectKind, sidebarOrder, type PaletteItem } from './lib/palette';
export { recordRecent } from './lib/recents';
/** PLQ-635: the activity heartbeat (the chat module reports this window as actively used) */
export { clientId, startActivityHeartbeat } from './lib/activity';
export { useLeaveGuard, type LeaveGuard } from './app/leave-guard';
export { markdownToPlain } from './lib/plain-text';
export { chipAriaLabel, chipKey, hasSearchInput, OPERATOR_HELP, type ChipContext, type SearchChip } from './lib/search-chips';
export { filterMenuItems, SearchChipPill, SuggestionContent, useSearchChips } from './lib/search-chips-ui';
export { noteAgentStatus, noteRunEvent, useAgentMood } from './lib/agent-mood';
export { catalogKeys } from './lib/catalog-keys';
/** PLQ-485 (D42): server message keys (API errors, system chat messages) in the active language */
export { serverMessageText, serverText, systemMessageBody } from './lib/server.messages';
export { useCatalogItem, useCatalogItems } from './lib/catalog';
export { runnerStateLabel, PlatformCommandError } from './platform';
/**
 * PLQ-478: i18n for web modules. A module keeps its catalog in `modules/<m>/messages.ts`:
 * `export const chatMessages = defineMessages('chat', { …en… }, { …pl… })`, then `chatMessages.t(key)`
 * or `const { t } = chatMessages.useT()` in a component. Dates and numbers: the format helpers below.
 */
export {
  compareText,
  dateTimeFormat,
  defineMessages,
  formatDate,
  formatDateParts,
  formatDateTime,
  formatList,
  formatNumber,
  formatRelative,
  formatTime,
  getLocale,
  intlLocale,
  lazyRecord,
  numberFormat,
  useLocale,
  type Catalog,
  type Locale,
  type LocalePreference,
  type Messages,
  type PluralForms,
  type PolishPluralForms,
  type TFunction,
  type Translation,
} from './lib/i18n';
export { composerTargetKey, composerTokens, useComposerTokens, withTokens, type ComposerTarget, type ComposerToken } from './lib/composer-tokens';
export { composerOptions, hasComposerOptions, useComposerOptions, type ComposerOptions } from './lib/composer-options';
/** PLQ-542 (D52): the code review panel with model chips (workflow and agent run pages, chat) */
export {
  ModelChip,
  ReviewFindingsPanel,
  ReviewModelsLine,
  SeverityChip,
  modelLabel,
  reviewerNotices,
  useProviderNames,
  type ReviewFindingsPanelProps,
} from './app/review-findings/ReviewFindingsPanel';
export { reviewFindingsMessages } from './app/review-findings/messages';
/** PLQ-600 (PLQ-596 e1, D57): the one "Decide and report" form (agent start, workflow default and start) */
export { checkDecideAndReport, decideAndReportDraft, DecideAndReportFields, planAnswer, type DecideAndReportCheck, type DecideAndReportDraft, type PlanContext } from './app/DecideAndReport';
export { decideAndReportMessages } from './app/decide-and-report.messages';
