export { useSession, type SessionValue } from './app/session';
export { useWaitingDecisions } from './app/status-bar/data';
export { SidebarHeading, SidebarItem, SidebarDetailLink, SidebarNavGroup, SidebarAddButton, SidebarMore, collapseList, useSidebarExpanded, useSidebarExpandedSet } from './app/sidebar-parts';
export { useSidebarFilter } from './app/sidebar-filter';
export { usePinnedAgents, pinAgentLabel, pinAgentMenuItem, type PinnedAgentsApi } from './app/pinned-agents';
export { REST_GROUP, arrangeGroups, createGroup, deleteGroup, moveGroup, moveItem, newGroupId, nudgeItem, renameGroup, useSidebarGroups, type SidebarGroupsApi } from './app/sidebar-groups';
export { SidebarTree, SidebarTreeGroup, SidebarTreeItem, SidebarTreeMore, SidebarTreeOverlay, itemMoveMenu, useGroupActions, type GroupCopy, type TreeContainer } from './app/SidebarTree';
export { TopBarSlot, TopBarButton, type TopBarSlotName } from './app/top-bar-slots';
export { useBreadcrumbTail, type BreadcrumbInput, type BreadcrumbLink, type BreadcrumbSegment } from './app/shell/breadcrumb';
export { FormBar, PageBar, PageMenu, TopBarActions, TopBarStatus, type PageBack, type PageBarProps } from './app/shell/PageBar';
export { usePanelCollapsed } from './app/shell/layout';
export { useOwnPhoneHeader } from './app/shell/phone-chrome';
export { CompactChrome, useCompactChrome, openInMainWindow } from './app/shell/compact-chrome';
export { CreateProjectDialog } from './app/CreateProjectDialog';
export { ProjectOverrideRow } from './app/ProjectOverrideRow';
export { PickProjectState } from './app/PickProjectState';
export { useProjectScope, projectScopeState, type ProjectScope, type ProjectScopeState } from './app/project-scope';
export { useProjectRepos } from './app/use-project-repos';
export {
  defineWebModule,
  type WebModule,
  type NavItem,
  type NavView,
  type SidebarSection,
  type SidebarFilter,
  type SettingsSection,
  type SettingsGroup,
  type SettingsScope,
  type SettingsCard,
  type SettingsCardSlot,
  type PaletteCommand,
  type PaletteCommandContext,
  type ChannelSlotProps,
  type ProjectSlotProps,
  type RunEnvironmentSlotProps,
  type ReviewEvidenceSlotProps,
  type ChatMessageSlotProps,
  type TaskSlotProps,
  type TaskTopSlotProps,
  type CatalogIconSlotProps,
  type DecisionSlotProps,
  type DecisionDetailsSlotProps,
  type RunDiffSlotProps,
  type WorkflowRunChangesSlotProps,
  type RunPanelSlotProps,
  type WorkflowRunDecisionsSlotProps,
  type HostRunnerSlotProps,
  type DeviceToolsSlotProps,
  type OnboardingStepSlotProps,
  type ShellTopBarSlotProps,
  type PaletteSource,
  type PaletteSourceInput,
  type PaletteSourceResult,
  type OnboardingFactContext,
  type OnboardingFactSources,
  type ModuleProvides,
  type DeviceSetup,
  type RunnerSelectProps,
  type RunnerFieldProps,
  type RunWhereFieldProps,
  type HandoffTarget,
  type HandoffDialogProps,
  type HandoffButtonProps,
  type InstallDialogProps,
  type NewAgentRequest,
  type DmMember,
  type ProvidedQuery,
  type PublishMenuProps,
  type PublishDialogProps,
  type ChannelDocumentToggle,
  type PublishKind,
  type PublishPayload,
  type VersionBump,
  type IslandNotice,
  type NoticeKind,
  type NoticeSlotProps,
  type AgentReplySlotProps,
  type AgentDmSlotProps,
  type ComposerToolsSlotProps,
  type DashboardAskToolsSlotProps,
  type AgentProfileSlotProps,
  type ModuleSlotName,
  type ModuleSlotProps,
  type ModuleSlotEntry,
  type ModuleMenuItem,
  type ModuleMenuName,
} from './module-api';
export { usePublishMenu } from './app/publish-menu';
export { ModuleSlot, slotEntries, moduleMenuItems } from './lib/slots';
export { usePaletteCommands, registerPaletteCommands, openCommandPalette, openShortcutsHelp, type PaletteMode } from './lib/commands';
export { fuzzyScore, foldText } from './lib/fuzzy';
export { matchesMedia, prefersReducedMotion, useMediaQuery, usePrefersReducedMotion } from './lib/use-media-query';
export { copyText } from './lib/clipboard';
export { useDebounced } from './lib/use-debounced';
export { api, ApiError, apiUrl, ContractError } from './lib/api';
export { downloadAttachment, openAttachment, type AttachmentActionOptions } from './lib/attachment-actions';
export { fetchAttachment, useAttachmentSrc } from './lib/attachment-src';
export { errorCodeMessage, type ErrorCode } from './lib/api-errors';
export { ws } from './lib/ws';
export { CAPABILITY_LABEL, useServerCapability, useServerContract } from './lib/server-contract';
export { useWsEvent, useWsTopic, useWsStatus, usePresence, useOnlineUsers, useTyping } from './lib/hooks';
export { queryClient, coreKeys } from './lib/query';
export { platform } from './platform';
export type { CompanionLook } from './platform';
export { useFeature, useFeatures, useFeatureState, isFeatureOn, featureKeys } from './lib/features';
export { useModuleEnabled, useModulesOff, isModuleOn } from './lib/org-modules';
export { noticeIsland } from './app/notice-island/store';
export { ProfileTrigger, type ProfileTriggerProps } from './app/profile/ProfileTrigger';
export { openProfileCard, closeProfileCard, type ProfileTarget } from './app/profile/store';
export { PersonProfileCard, type PersonProfileCardProps } from './app/profile/PersonProfile';
export { useOrgMembers, useStartDm } from './app/profile/api';
export { ORG_ROLE_LABEL } from './app/profile/format';
export { InviteDialog } from './app/OrgInvites';
export { runnerLabel, RunnerSettingsLink } from './app/runner-label';
export { SettingsPageAction } from './app/settings/header-actions';
export { SettingsHeading } from './app/settings/SettingsHeading';
export {
  useDeviceSetup,
  agentTeamTemplate,
  HandoffButton,
  HandoffDialog,
  InstallDialog,
  NoDeviceHint,
  openNewAgent,
  useChannelDocument,
  RunnerField,
  RunnerSelect,
  RunWhereField,
  useAgentList,
  useChatChannels,
  useCatalogItem,
  useCatalogItems,
  useChatDirectory,
  useProviderConnected,
  useProviderNames,
  useRunnerDeviceList,
  startDm,
} from './app/module-provided';
export { useLimitsOnBar } from './app/status-bar/limits-on-bar';
export { clearHostRunnerOffer, hostRunnerOffer } from './app/offer-host-runner';
export { DeviceWaitNotice, formatTimeLeft, useTimeLeft, WaitCountdown } from './app/DeviceWait';
export type { AttachMode, CoreScreen, LocalCoreSession, LocalHerdrStatus, RepoCloneSignal } from './platform';
export type { LocalServerState, LocalServerStatus } from './platform';
export { VPS_INSTALL_STEPS, commandErrorMessage, vpsErrorCode, vpsHostSchema } from './platform';
export type { TailscalePeer, TailscaleStatus as LocalTailscaleStatus, VpsErrorCode, VpsHostKey, VpsInstallEvent, VpsInstallStep, VpsProbe } from './platform';
export { detectMac, editableHasText, formatShortcut, isEditableTarget, isModalOpen, isTypingEvent, matchesShortcut, shortcutKeys } from './lib/shortcuts';
export { isLinkOnScreen } from './lib/links';
export { adjacentUnread, channelIdFromPath, GROUP, hasUnread, isDirectKind, sidebarOrder, type PaletteItem } from './lib/palette';
export { recordRecent } from './lib/recents';
export { needsPath, nextInQueue, openFromNeeds, queueAfter, type NeedsReturn } from './lib/needs-return';
export { clientId, startActivityHeartbeat } from './lib/activity';
export { useUnsavedPart } from './app/unsaved-parts';
export { useLeaveGuard, type LeaveGuard } from './app/leave-guard';
export { markdownToPlain } from './lib/plain-text';
export { chipAriaLabel, chipKey, hasSearchInput, OPERATOR_HELP, type ChipContext, type SearchChip } from './lib/search-chips';
export { filterMenuItems, SearchChipPill, SuggestionContent, useSearchChips } from './lib/search-chips-ui';
export { noteAgentStatus, noteRunEvent, useAgentMood } from './lib/agent-mood';
export { catalogKeys } from './lib/catalog-keys';
export { serverMessageText, serverText, systemMessageBody } from './lib/server.messages';
export { runnerStateLabel, PlatformCommandError } from './platform';
export {
  compareText,
  dateTimeFormat,
  defineMessages,
  formatDate,
  formatDateParts,
  formatDateTime,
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
export { ModelChip, ReviewFindingsPanel, ReviewModelsLine, SeverityChip, modelLabel, reviewerNotices, type ReviewFindingsPanelProps } from './app/review-findings/ReviewFindingsPanel';
export { reviewFindingsMessages } from './app/review-findings/messages';
export { checkDecideAndReport, decideAndReportDraft, DecideAndReportFields, planAnswer, type DecideAndReportCheck, type DecideAndReportDraft, type PlanContext } from './app/DecideAndReport';
export { decideAndReportMessages } from './app/decide-and-report.messages';
