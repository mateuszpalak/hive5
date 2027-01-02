import type { ComponentType, ReactNode } from 'react';
import type { AnyRoute } from '@tanstack/react-router';
import type { LucideIcon } from 'lucide-react';
import type {
  DashboardDecision,
  AgentDetails,
  CatalogItemDetail,
  CatalogItemView,
  CatalogKind,
  ChatChannelView,
  DashboardData,
  Device,
  ExternalWorkspaceSource,
  HandoffSourceKind,
  Handoff,
  Id,
  OrgRole,
} from '@hive/contracts';
import type { ButtonProps } from './ui';
import type { PaletteItem } from './lib/palette';
import type { ChatSearchQuery, ChipDirectory } from './lib/search-chips';

export interface NavView {
  id: string;
  label: string;
  to: string;
  search?: Readonly<Record<string, string>>;
  searchAliases?: readonly Readonly<Record<string, string>>[];
  match?: readonly string[];
  count?: number;
  countLabel?: string;
  waiting?: boolean;
  group?: string;
  groupId?: string;
  note?: string;
  icon?: LucideIcon;
  onSelect?: () => void;
}

export interface SectionRoute {
  path: string;
  nav: string;
  view?: Omit<NavView, 'to'>;
}

export interface NavItem {
  to: string;
  label: string;
  shortLabel?: string;
  icon: LucideIcon;
  order: number;
  useBadge?: () => number;
  badgeLabel?: (count: number) => string;
  badgeTone?: 'waiting' | 'quiet';
  match?: readonly string[];
  placement?: 'footer';
  menuPlacement?: 'more' | 'section';
  menuLabel?: string;
  phonePlacement?: 'more';
  commands?: PaletteCommand[];
  useViews?: () => readonly NavView[];
  panelAction?: ComponentType;
  foldableGroups?: { openByDefault: readonly string[] };
}

export interface PaletteCommandContext {
  navigate(to: string): void;
  close(): void;
}

export interface PaletteCommand {
  id: string;
  label: string;
  group?: string;
  hint?: string;
  keywords?: string[];
  icon?: LucideIcon;
  shortcut?: string;
  to?: string;
  run?: (ctx: PaletteCommandContext) => void | 'keep-open' | Promise<void>;
  minRole?: OrgRole;
}

export type SidebarFilter = 'all' | 'unread' | 'mentions' | 'dm' | 'agents';

export interface SidebarSection {
  id: string;
  nav: string;
  order: number;
  component: ComponentType;
  filters?: readonly SidebarFilter[];
  show?: 'always' | 'detail';
}

export type SettingsGroup = 'account' | 'agents' | 'team' | 'connections' | 'app';

export type SettingsScope = 'personal' | 'org' | 'mixed';

export type SettingsPanelId =
  | 'profile'
  | 'appearance'
  | 'notifications'
  | 'ai-accounts'
  | 'tokens'
  | 'agent-work'
  | 'agent-safety'
  | 'agents-network'
  | 'workflows-gate-rules'
  | 'org'
  | 'team'
  | 'projects'
  | 'devices'
  | 'integrations'
  | 'knowledge-search'
  | 'app'
  | 'features';

export interface SettingsSubview {
  param: string;
  component: ComponentType<{ id: string }>;
}

export interface SettingsSection {
  id: string;
  panel: SettingsPanelId;
  label: string;
  hint: string;
  scope: SettingsScope;
  keywords?: readonly string[];
  order: number;
  minRole?: OrgRole;
  component: ComponentType;
  useValue?: () => string | null;
  subview?: SettingsSubview;
}

export type SettingsCardSlot = 'profile' | 'appearance' | 'notifications' | 'tokens' | 'app' | 'experimental';

export interface SettingsCard {
  id: string;
  slot: SettingsCardSlot;
  order: number;
  minRole?: OrgRole;
  component: ComponentType;
}

export interface ChannelSlotProps {
  channelId: Id;
  channelName: string;
  canWrite: boolean;
  archived: boolean;
  projectId?: Id | null;
}

export interface ComposerToolsSlotProps {
  channelId: Id;
  channelName: string;
  composerKey: string;
  direct: boolean;
  agentId: Id | null;
  canWrite: boolean;
  archived: boolean;
  projectId?: Id | null;
  continuedSession?: boolean;
}

export interface ProjectSlotProps {
  projectId: Id;
  projectName: string;
}

export interface TaskSlotProps {
  taskId: Id;
  projectId: Id;
}

export interface TaskTopSlotProps extends TaskSlotProps {
  onWaitingShown?: (workflowRunIds: readonly Id[]) => void;
  onRunShown?: (workflowRunId: Id | null) => void;
}

export interface CatalogIconSlotProps {
  kind: 'app' | 'provider';
  slug: string;
  icon: string | null;
  size?: 'xs' | 'sm' | 'md' | 'lg';
}

export interface AgentReplySlotProps {
  messageId: Id;
  channelId: Id;
  agentId: Id;
  runId: Id | null;
  streaming: boolean;
}

export interface ChatMessageSlotProps {
  messageId: Id;
  channelId: Id;
  threadId: Id | null;
  author: { kind: 'user' | 'agent' | 'system'; id: Id | null };
  metadata: Record<string, unknown>;
  streaming: boolean;
}

export interface AgentDmSlotProps {
  channelId: Id;
  agentId: Id;
  focusComposer: () => void;
}

export interface AgentProfileSlotProps {
  agentId: Id;
  titleId?: string;
  canMessage?: boolean;
}

export interface WorkflowRunChangesSlotProps {
  agentRunId: Id;
}

export interface WorkflowRunDecisionsSlotProps {
  workflowRunId: Id;
  flowId: Id;
}

export type RunPanelSlotProps = ({ runId: Id } | { workflowRunId: Id }) & { className?: string };

export type DashboardLimitsSlotProps = Record<string, never>;

export interface DashboardAskToolsSlotProps {
  agentId: Id;
  projectId: Id | null;
}

export interface DecisionSlotProps {
  decision: { kind: string; ref: Record<string, string> };
  onDecided: () => void;
}

export interface DecisionDetailsSlotProps {
  decision: Pick<DashboardDecision, 'kind' | 'ref'>;
}

export interface RunDiffSlotProps {
  agentRunIds: readonly Id[];
}

export type NoticeKind = 'mention' | 'dm' | 'thread' | 'approval' | 'handoff' | 'decision' | 'choice' | ExternalWorkspaceSource | 'agent_decisions' | 'agent_waiting';

export interface IslandNotice {
  key: string;
  kind: NoticeKind;
  title: string;
  body: string;
  link: string | null;
  createdAt: string;
  sticky: boolean;
}

export interface NoticeSlotProps {
  notice: IslandNotice;
  onResolved: () => void;
}

export interface HostRunnerSlotProps {
  className?: string;
  sshHost?: string;
}

export interface OnboardingStepSlotProps {
  formId: string;
  onStatus: (status: { ready: boolean; done?: boolean; busy?: boolean; label?: string }) => void;
  next: () => void;
}

export interface DeviceSessionsSlotProps {
  deviceId: string;
}

export interface DeviceToolsSlotProps {
  device: Device;
  here: boolean;
}

export interface ShellTopBarSlotProps {
  variant: 'bar' | 'mobile' | 'menu';
}

export interface RunEnvironmentSlotProps {
  runId: Id;
  active: boolean;
  place: 'bar' | 'details';
}

export interface ReviewEvidenceSlotProps {
  workflowRunId: Id;
}

export interface ModuleSlotProps {
  'shell.topbar.before-search': ShellTopBarSlotProps;
  'shell.topbar.end': ShellTopBarSlotProps;
  'notice.avatar': NoticeSlotProps;
  'notice.actions': NoticeSlotProps;
  'channel.header': ChannelSlotProps;
  'channel.panel': ChannelSlotProps;
  'channel.options': ChannelSlotProps;
  'chat.composer.tools': ComposerToolsSlotProps;
  'project.settings': ProjectSlotProps;
  'project.settings.repositories': ProjectSlotProps;
  'project.settings.integrations': ProjectSlotProps;
  'project.autonomy': ProjectSlotProps;
  'task.top': TaskTopSlotProps;
  'task.panel': TaskSlotProps;
  'task.card': TaskSlotProps;
  'task.card.edge': TaskSlotProps;
  'catalog.icon': CatalogIconSlotProps;
  'chat.message.after': ChatMessageSlotProps;
  'chat.agent-reply': AgentReplySlotProps;
  'chat.dm.top': AgentDmSlotProps;
  'profile.agent': AgentProfileSlotProps;
  'dashboard.decision': DecisionSlotProps;
  'dashboard.decision.details': DecisionDetailsSlotProps;
  'dashboard.limits': DashboardLimitsSlotProps;
  'dashboard.ask.tools': DashboardAskToolsSlotProps;
  'workflow.run.changes': WorkflowRunChangesSlotProps;
  'workflow.run.diff': RunDiffSlotProps;
  'run.panel': RunPanelSlotProps;
  'workflow.run.decisions': WorkflowRunDecisionsSlotProps;
  'devices.hostRunner': HostRunnerSlotProps;
  'onboarding.device': OnboardingStepSlotProps;
  'onboarding.ai': OnboardingStepSlotProps;
  'onboarding.agents': OnboardingStepSlotProps;
  'agents.device.sessions': DeviceSessionsSlotProps;
  'agents.run.environment': RunEnvironmentSlotProps;
  'agents.review.evidence': ReviewEvidenceSlotProps;
  'devices.device.tools': DeviceToolsSlotProps;
}
export type ModuleSlotName = keyof ModuleSlotProps;

export interface ModuleSlotEntry<K extends ModuleSlotName> {
  id: string;
  order: number;
  component: ComponentType<ModuleSlotProps[K]>;
}

export type ModuleMenuName = 'channel.create';

export interface ModuleMenuItem {
  id: string;
  label: string;
  icon?: LucideIcon;
  order: number;
  to: string;
}

export interface PaletteSource {
  id: string;
  mode?: 'search' | 'new-message';
  useItems: (input: PaletteSourceInput) => PaletteSourceResult;
}

export interface PaletteSourceInput {
  open: boolean;
  query: string;
  remote: boolean;
  messageQuery: ChatSearchQuery | null;
  filtered: boolean;
  pathname: string;
}

export interface PaletteSourceResult {
  items: PaletteItem[];
  searching?: boolean;
}

export interface OnboardingFactContext {
  orgId: Id;
  userId: Id;
  admin: boolean;
}
export interface OnboardingFactSources {
  devices: (ctx: OnboardingFactContext) => Promise<number | null>;
  claudeConnected: (ctx: OnboardingFactContext) => Promise<boolean | null>;
  agents: (ctx: OnboardingFactContext) => Promise<{ id: Id; name: string }[] | null>;
}

export interface RunnerSelectProps {
  value: string | null | undefined;
  onChange: (value: string | null) => void;
  id?: string;
  className?: string;
  'aria-label'?: string;
  'aria-describedby'?: string;
  autoFocus?: boolean;
}

export interface RunnerFieldProps {
  label: string;
  value: string | null | undefined;
  onChange: (value: string | null) => void;
  autoFocus?: boolean;
}

export interface RunWhereFieldProps {
  value: string | null | undefined;
  onChange: (value: string | null) => void;
  authorId: string | null | undefined;
  disabled?: boolean;
}

export interface HandoffTarget {
  kind: HandoffSourceKind;
  id?: Id;
  nodeId?: string;
  channelId?: Id;
  threadId?: Id | null;
  conversationId?: Id | null;
  title: string;
}

export interface HandoffDialogProps {
  target: HandoffTarget;
  executorId?: Id;
  agentId?: Id | null;
  prompt?: string;
  needsPrompt?: boolean;
  onSent?: (handoff: Handoff) => void;
  onClose: () => void;
}

export type HandoffButtonProps = { target: HandoffTarget; agentId?: Id | null; prompt?: string; needsPrompt?: boolean; label?: string } & Omit<ButtonProps, 'onClick' | 'children'>;

export interface InstallDialogProps {
  open: boolean;
  onClose: () => void;
  onDone?: () => void;
  kind: CatalogKind;
  slug: string;
  name: string;
  version?: string;
  mode: 'install' | 'update';
}

export type NewAgentRequest = { template?: string; team?: string; start?: 'blank' };

export interface ProvidedQuery<T> {
  data: T | undefined;
  isLoading: boolean;
  isError: boolean;
  error: Error | null;
}

export type DmMember = { kind: 'user' | 'agent'; id: Id };

export type PublishKind = 'agent' | 'skill' | 'workflow' | 'automation' | 'guideline';
export type VersionBump = 'patch' | 'minor' | 'major';

export interface PublishPayload {
  kind: PublishKind;
  slug: string;
  name: string;
  description?: string;
  icon?: string | null;
  category?: string;
  tags?: string[];
  content: string;
  agent?: { role: string; persona?: string; model?: string; provider?: string; permissions?: 'read_only' | 'ask_first' | 'full'; skills?: string[]; apps?: string[]; avatar?: string | null };
}

export interface PublishMenuProps {
  kind: PublishKind;
  slug: string;
  name: string;
  build: () => Promise<PublishPayload> | PublishPayload;
  disabledReason?: string;
}

export type PublishDialogProps = Omit<PublishMenuProps, 'disabledReason'> & { onClose: () => void };

export interface ChannelDocumentToggle {
  label: string;
  hasContent: boolean;
  toggle: () => void;
}

export interface DeviceSetup {
  loading: boolean;
  hasDevice: boolean | null;
  needed: boolean;
  serverJustInstalled: boolean;
  actions: ReactNode;
  hostSteps: ReactNode;
  hide: () => void;
}

export interface ModuleProvides {
  useRunnerDevices: () => { data: Device[] | undefined };
  RunnerSelect: ComponentType<RunnerSelectProps>;
  RunnerField: ComponentType<RunnerFieldProps>;
  RunWhereField: ComponentType<RunWhereFieldProps>;
  NoDeviceHint: ComponentType<{ className?: string }>;
  useDeviceSetup: () => DeviceSetup;
  useAgentList: () => { data: { id: Id; name: string; slug: string; avatar: string | null }[] | undefined; isLoading: boolean };
  useProviderConnected: (provider: string) => { connected: boolean | undefined; isLoading: boolean };
  openNewAgent: (req?: NewAgentRequest) => void;
  agentTeamTemplate: (id: string) => { id: string; name: string } | null;
  HandoffButton: ComponentType<HandoffButtonProps>;
  HandoffDialog: ComponentType<HandoffDialogProps>;
  useChatChannels: () => { data: ChatChannelView[] | undefined; isLoading: boolean };
  useChatDirectory: (enabled?: boolean) => { data: ChipDirectory | undefined };
  InstallDialog: ComponentType<InstallDialogProps>;
  useAgentProfile: (agentId: Id | null | undefined) => ProvidedQuery<{ agent: AgentDetails }>;
  useOrgAgents: () => ProvidedQuery<AgentDetails[]>;
  useProviderNames: () => Record<string, string>;
  startDm: (members: DmMember[]) => Promise<{ id: Id }>;
  fetchDashboard: (projectId: Id | null) => Promise<DashboardData>;
  useCatalogItems: (kind?: CatalogKind, q?: string) => ProvidedQuery<CatalogItemView[]>;
  useCatalogItem: (kind: string, slug: string, version?: string) => ProvidedQuery<CatalogItemDetail>;
  PublishDialog: ComponentType<PublishDialogProps>;
  useChannelDocument: (channelId: Id) => ChannelDocumentToggle | null;
}
export type ModuleProvidesKey = keyof ModuleProvides;

export interface WebModule {
  id: string;
  routes?: (parent: AnyRoute) => AnyRoute[];
  navItems?: NavItem[];
  sidebarSections?: SidebarSection[];
  sectionRoutes?: SectionRoute[];
  useSidebarCounts?: () => Partial<Record<SidebarFilter, number>>;
  settingsSections?: SettingsSection[];
  settingsCards?: SettingsCard[];
  paletteCommands?: PaletteCommand[];
  paletteSources?: PaletteSource[];
  provides?: Partial<ModuleProvides>;
  onboardingFacts?: Partial<OnboardingFactSources>;
  slots?: { [K in ModuleSlotName]?: ModuleSlotEntry<K>[] };
  menuItems?: { [K in ModuleMenuName]?: ModuleMenuItem[] };
  Provider?: ComponentType<{ children: ReactNode }>;
  Background?: ComponentType;
}

export function defineWebModule(module: WebModule): WebModule {
  return module;
}
