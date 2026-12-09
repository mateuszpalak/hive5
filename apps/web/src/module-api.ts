import type { ComponentType, ReactNode } from 'react';
import type { AnyRoute } from '@tanstack/react-router';
import type { LucideIcon } from 'lucide-react';
import type { CatalogKind, ChatChannelView, Device, HandoffSourceKind, Handoff, Id, OrgRole } from '@hive/contracts';
import type { ButtonProps } from './ui';
import type { PaletteItem } from './lib/palette';
import type { ChatSearchQuery, ChipDirectory } from './lib/search-chips';

/**
 * Contract between the app shell and a web module (apps/web/src/modules/<name>/module.tsx).
 *
 *   export default defineWebModule({
 *     id: 'tasks',
 *     routes: (parent) => [createRoute({ getParentRoute: () => parent, path: '/tasks', component: TasksPage })],
 *     navItems: [{ to: '/tasks', label: 'Zadania', icon: KanbanSquare, order: 20 }],
 *     sidebarSections: [{ id: 'tasks.boards', nav: '/tasks', order: 10, component: BoardsSection }],
 *   });
 *
 * Desktop shell (PLQ-493, D44, D59): one sidebar lists every nav item as a labeled section, and only
 * the sections. A section's sub-pages, views and categories are tabs at the top of its screen:
 * `<NavTabs>` from '@/ui', one link per tab to the tab's own route (path or `?tab=`), so deep links,
 * back / forward and ⌘K commands keep working; counters that need attention go on the tab (`count`).
 * Only sections whose sub-items are a list of entities (Chat: channels and DMs; Tasks: boards)
 * register `sidebarSections`, nested below the active section's row. Collapsed (⌘\), the sidebar
 * shows icons only. A module whose routes have no nav item of their own attaches them to a section
 * with `sectionRoutes`.
 *
 * D61: there is no right sidebar. A screen's details and secondary content sit on the page itself
 * (its header, a details card or an aside), actions and settings go in a "…" menu in the page
 * header (`Menu` from '@/ui'), longer forms in a `Dialog` opened from that menu. A module that adds
 * content to another module's screen does it through a slot (e.g. `channel.header`), which keeps
 * working wherever that screen puts it.
 *
 * PLQ-478: user-facing strings in these static definitions (nav labels, settings panel labels,
 * palette commands, slot titles) must follow the app language. Read them from the module's catalog
 * with a getter so they are translated when the shell renders them, never once at import:
 *
 *   navItems: [{ to: '/tasks', get label() { return tasksMessages.t('nav'); }, icon: KanbanSquare, order: 20 }],
 */
export interface NavItem {
  /** path the item links to; also used for the active state (prefix match) */
  to: string;
  label: string;
  /** shorter label for the phone bottom bar (default: label) */
  shortLabel?: string;
  icon: LucideIcon;
  /** ordering in the sidebar (Dashboard 1, Chat 10, Agents 15, Tasks 20, Workflow 30, Automations 40, Knowledge 50, Files 55, Marketplace 60, at the bottom) */
  order: number;
  /** optional hook returning a badge count (e.g. unread); must be a React hook-safe function */
  useBadge?: () => number;
  /**
   * extra path prefixes that belong to this section besides `to`: the sidebar highlights the item and
   * keeps its entity lists open there (chat: `['/channels', '/canvas']`)
   */
  match?: readonly string[];
  /**
   * Where the item sits in the desktop sidebar. Default: the sections at the top.
   * `'footer'` puts it at the bottom, right above the user menu (Marketplace, PLQ-446; Support;
   * Settings). It still appears in the phone bottom bar, the ⌘K palette and the home page.
   */
  placement?: 'footer';
  /**
   * extra ⌘K palette commands of this section (PLAN §15.1 p.1), e.g.
   * `{ id: 'tasks.new', label: 'Nowe zadanie', to: '/tasks?new=1' }`
   */
  commands?: PaletteCommand[];
}

/** Context passed to `PaletteCommand.run`. */
export interface PaletteCommandContext {
  /** in-app navigation (path with optional query, e.g. `/tasks?new=1`) */
  navigate(to: string): void;
  /** close the palette (done automatically after `run` unless it returns `'keep-open'`) */
  close(): void;
}

/**
 * A command in the ⌘K palette. Either `to` (navigate) or `run` (any action) must be set.
 * Contributed statically via `NavItem.commands` / `WebModule.paletteCommands`, or at runtime with
 * `usePaletteCommands()` from '@/shell' while a screen is mounted.
 */
export interface PaletteCommand {
  /** unique, namespaced by module: `tasks.new`, `chat.mark-read` */
  id: string;
  label: string;
  /** group heading in the palette (default "Commands") */
  group?: string;
  /** secondary text on the right / below */
  hint?: string;
  /** extra search terms (synonyms, English names) */
  keywords?: string[];
  icon?: LucideIcon;
  /** shortcut shown next to the command, e.g. `mod+shift+k` (display only) */
  shortcut?: string;
  to?: string;
  run?: (ctx: PaletteCommandContext) => void | 'keep-open' | Promise<void>;
  /** hide unless the user has at least this org role */
  minRole?: OrgRole;
}

/** The switch above the chat sidebar's conversation lists: All / Unread / Mentions / DM / Agents. */
export type SidebarFilter = 'all' | 'unread' | 'mentions' | 'dm' | 'agents';

/**
 * A block of entity lists the sidebar nests below the active section's row (Chat: Unread / Channels
 * / Messages; Tasks: boards; Agents: the active sessions on each device, D80). D59 (supersedes the sub-item part of D44 / PLQ-445): only sections whose
 * sub-items are a list of entities register blocks; views and sub-pages (Workflow's Definitions /
 * Runs / To approve, Settings' panels, Marketplace's categories …) are `<NavTabs>` on the section's
 * screen instead. The entities stay reachable without the sidebar (the phone drawer shows the same
 * blocks; collapsed to icons, the section's own screen lists them).
 */
export interface SidebarSection {
  id: string;
  /** the section (`NavItem.to`) the block belongs to, e.g. `'/chat'`, `'/agents'` */
  nav: string;
  /** order among the section's sub-items (Unread 5, Channels 10, Messages 20 …) */
  order: number;
  component: ComponentType;
  /**
   * Filters of the switch the block stays visible under (default: only "All"). The block
   * narrows its own rows to the filter (`useSidebarFilter()`) and shows every match, no "+N
   * more". A section shows the switch only when one of its blocks declares filters.
   */
  filters?: readonly SidebarFilter[];
}

export interface SettingsPanel {
  id: string;
  label: string;
  icon?: LucideIcon;
  order: number;
  /** hide unless the user has at least this org role */
  minRole?: OrgRole;
  component: ComponentType;
}

/** Slots of the settings page that modules can put cards into (`WebModule.settingsCards`). */
export type SettingsCardSlot = 'profile' | 'appearance' | 'notifications' | 'tokens' | 'app' | 'experimental';

/** A card inside an existing settings tab (instead of a whole new tab like `SettingsPanel`). */
export interface SettingsCard {
  id: string;
  slot: SettingsCardSlot;
  /** ordering inside the slot; core cards use 0 (first) and 1000 (last) */
  order: number;
  minRole?: OrgRole;
  component: ComponentType;
}

/** Props of the chat channel slots (`channel.header`, `channel.panel`); never DMs. */
export interface ChannelSlotProps {
  channelId: Id;
  channelName: string;
  /** the viewer may post (member or public, not archived) */
  canWrite: boolean;
  archived: boolean;
  /** PLQ-459: the project the channel belongs to (absent on callers that do not know it) */
  projectId?: Id | null;
}

/**
 * D82, PLQ-627: props of `chat.composer.tools`: controls in the bar of a conversation's composer
 * where agents answer (a channel, a DM with an agent, a group DM with an agent): "Plan" for the next
 * message, where the agents work (repository, my device), the autonomy level, the model. Options
 * for the next message go through `composerOptions` under `composerKey`.
 */
export interface ComposerToolsSlotProps {
  channelId: Id;
  channelName: string;
  /** the composer's key (`composerTargetKey`) */
  composerKey: string;
  /** a DM or group DM (no channel settings) */
  direct: boolean;
  /** the agent of a 1:1 DM with an agent */
  agentId: Id | null;
  canWrite: boolean;
  archived: boolean;
  projectId?: Id | null;
  /** a continued Claude Code tab (PLQ-436): it runs where it lives, no device or repository choice */
  continuedSession?: boolean;
}

/** Props of `project.settings`: sections of a project's settings dialog (Settings → Projekty): the autonomy level, and read-only summaries of the project's overrides kept in other tabs (PLQ-602). */
export interface ProjectSlotProps {
  projectId: Id;
  projectName: string;
}

/** Props of the task page slot (`task.panel`). */
export interface TaskSlotProps {
  taskId: Id;
  projectId: Id;
}

/** Props of the `catalog.icon` slot: the logo of a marketplace item outside the marketplace. */
export interface CatalogIconSlotProps {
  kind: 'app' | 'provider';
  slug: string;
  /** manifest `icon` of the catalog item */
  icon: string | null;
  size?: 'sm' | 'md' | 'lg';
}

/** Props of the `chat.agent-reply` slot: under an agent's reply in chat (channels, threads and DMs). */
export interface AgentReplySlotProps {
  messageId: Id;
  channelId: Id;
  agentId: Id;
  /** the run behind the reply (known once it started; absent on old or refused replies) */
  runId: Id | null;
  /** the reply is still streaming */
  streaming: boolean;
}

/**
 * Props of `chat.message.after`: one chat message (agent reply or system post), rendered under its
 * body. Entries decide themselves whether the message is theirs (agent approvals, workflow gates)
 * and render nothing otherwise.
 */
export interface ChatMessageSlotProps {
  messageId: Id;
  channelId: Id;
  threadId: Id | null;
  author: { kind: 'user' | 'agent' | 'system'; id: Id | null };
  metadata: Record<string, unknown>;
  streaming: boolean;
}

/**
 * Props of `chat.dm.top`: pinned above the messages of a DM with an agent (the agents module's
 * setup checklist, idea U6). Entries decide themselves whether to show anything.
 */
export interface AgentDmSlotProps {
  channelId: Id;
  agentId: Id;
  /** puts the cursor in the conversation's composer */
  focusComposer: () => void;
}

/**
 * Props of `profile.agent`: an agent's profile shown in place of a navigation (the chat's right
 * sidebar when a person clicks an agent's name (PLQ-463). The agents module renders its agent page's
 * "Agent profile" block; render only the first entry and keep a fallback.
 */
export interface AgentProfileSlotProps {
  agentId: Id;
  /** id for the agent's name heading (the host labels its region with it) */
  titleId?: string;
}

/**
 * Extension points rendered by one module and filled by others (`<ModuleSlot>` from '@/shell'):
 * - `chat.agent-reply`: under an agent's reply in chat (the agents module's work block, idea W1)
 * - `channel.header`: buttons / chips in a channel header (canvas button, pinned workflows)
 * - `channel.panel`: side dock next to the messages (channel canvas)
 * - `project.settings`: sections of a project's settings dialog (autonomy level, PLQ-430; read-only override summaries with `ProjectOverrideRow`, PLQ-602)
 * - `task.panel`: cards on the task page (gate rules card)
 * - `chat.message.after`: cards under a chat message (agent approvals, workflow gate summary)
 * - `notice.avatar` / `notice.actions`: the face and in-place actions of a Notice Island notice
 * - `chat.dm.top`: pinned above the messages of a DM with an agent (new agent's setup checklist)
 * - `profile.agent`: an agent's profile outside the agent page (the chat's profile dialog, PLQ-463, D61)
 * - `workflow.run.decisions`: the agent decisions of a workflow run (run page, PLQ-561 part 6)
 * - `dashboard.limits`: actions in the header of the Dashboard's "My limits" card (the link to team limits, D59)
 * - `onboarding.device` / `onboarding.ai` / `onboarding.agents`: steps of the first-run onboarding (D76, `OnboardingStepSlotProps`)
 * - `shell.banner`: a strip above the content of every screen (the transitional server mode warning, PLQ-635)
 * - `catalog.icon`   : the marketplace's logo of an app/provider (Settings → AI accounts, Integrations); render
 *   only the first entry (`slotEntries('catalog.icon')[0]`) and keep a fallback
 */
/** Props of `workflow.run.decisions`: the "Agent decisions" section of a workflow run page (PLQ-561, D57). */
export interface WorkflowRunDecisionsSlotProps {
  workflowRunId: Id;
  /** the "Decide and report" flow of the run (the first run of its revision chain) */
  flowId: Id;
}

/**
 * Props of `dashboard.limits`: compact actions in the header of the Dashboard's "My limits" card (the
 * team module's "Team limits" link with its pending-requests badge, D59). Nothing to pass: entries read
 * their own data.
 */
export type DashboardLimitsSlotProps = Record<string, never>;

/** Props of `dashboard.decision`: extra content of a decision in the Skrzynka details panel. */
export interface DecisionSlotProps {
  decision: { kind: string; ref: Record<string, string> };
  /** the decision was made in the slot (the host refreshes its list) */
  onDecided: () => void;
}

/**
 * Idea U4: something that needs me while I'm elsewhere, shown in the Notice Island at the top of
 * the window (app/notice-island). Decisions (`sticky`) stay until they are resolved or dismissed.
 */
/**
 * `herdr`: a herdr agent waits for the person (PLQ-470); answered in its live view, never by Hive5.
 * `orca`: an Orca agent waits for the person (PLQ-544); answered in Orca, Hive5 only points at it.
 * `rex`: a Rex agent waits for the person (PLQ-547); answered in Rex or in its live view.
 * `agent_decisions`: a "Decide and report" flow ended or parked with agent decisions to review
 * (PLQ-561, D57); nothing waits on them, so it is never sticky and makes no decision sound.
 */
export type NoticeKind = 'mention' | 'dm' | 'thread' | 'approval' | 'handoff' | 'decision' | 'choice' | 'herdr' | 'orca' | 'rex' | 'agent_decisions' | 'agent_waiting';

export interface IslandNotice {
  /** dedupe key: `chat:<messageId>`, `run:<runId>`, `handoff:<id>`, `n:<notification id>`, `herdr:<device>:<session>`, `orca:<device>:<session>`, `rex:<device>:<session>` */
  key: string;
  kind: NoticeKind;
  title: string;
  body: string;
  /** in-app path of the source ("Open"); also decides whether it is already on screen */
  link: string | null;
  createdAt: string;
  /** waits for my decision: never auto-dismissed */
  sticky: boolean;
}

/**
 * Props of `notice.avatar` / `notice.actions`: the face and the in-place actions of a notice.
 * Entries decide themselves whether the notice is theirs (by `kind` / `link`) and render nothing
 * otherwise. `onResolved` removes the notice (answered, approved, accepted, or decided elsewhere).
 */
export interface NoticeSlotProps {
  notice: IslandNotice;
  onResolved: () => void;
}

/**
 * Props of `devices.hostRunner` (PLQ-580, D60 h3): the steps that register this server's host as
 * the signed-in admin's own runner, inside the "Add a device" card. The runners module fills it.
 */
export interface HostRunnerSlotProps {
  className?: string;
  /** the SSH host of this server's host when the app knows it (PLQ-588: the VPS wizard installed the server there) */
  sshHost?: string;
}

/**
 * Props of the onboarding step slots (D76): `onboarding.device` (the runners module: this computer
 * or the ways to add a device), `onboarding.ai` (the agents module: the Claude account) and
 * `onboarding.agents` (the marketplace module: the first agents from templates). The flow renders
 * only the first entry of a slot and leaves the step out when no module fills it.
 *
 * The entry renders a `<form id={formId}>`; the flow's primary button ("Continue") submits it, so
 * Enter in a field works too. The entry reports whether its work is done (`onStatus`), does its
 * work on submit and calls `next()` when the flow may move on. "Skip" is the flow's, not the entry's.
 */
export interface OnboardingStepSlotProps {
  formId: string;
  /**
   * `ready`: Continue is enabled (the work is done or a choice is made); `done`: the step's work is
   * done, so "Skip" goes away (default: `ready`); `busy`: Continue shows a spinner; `label` replaces "Continue"
   */
  onStatus: (status: { ready: boolean; done?: boolean; busy?: boolean; label?: string }) => void;
  next: () => void;
}

/**
 * D80: one device's group in the Agents section of the sidebar. The agents module lists its runs on
 * the device; other modules add their sessions there (runners: Orca / Rex / herdr sessions), as
 * `SidebarDetailLink` rows, and render nothing when the device has none.
 */
export interface DeviceSessionsSlotProps {
  deviceId: string;
}

/**
 * PLQ-635: props of `shell.banner`: a strip above the content of every screen (the agents module's
 * "transitional server mode" warning for admins). Entries decide themselves whether to show anything.
 */
export type ShellBannerSlotProps = Record<string, never>;

export interface ModuleSlotProps {
  'shell.banner': ShellBannerSlotProps;
  'notice.avatar': NoticeSlotProps;
  'notice.actions': NoticeSlotProps;
  'channel.header': ChannelSlotProps;
  'channel.panel': ChannelSlotProps;
  /** D82: the channel's options in its settings dialog (e.g. "Always plan first") */
  'channel.options': ChannelSlotProps;
  'chat.composer.tools': ComposerToolsSlotProps;
  'project.settings': ProjectSlotProps;
  'task.panel': TaskSlotProps;
  'catalog.icon': CatalogIconSlotProps;
  'chat.message.after': ChatMessageSlotProps;
  'chat.agent-reply': AgentReplySlotProps;
  'chat.dm.top': AgentDmSlotProps;
  'profile.agent': AgentProfileSlotProps;
  'dashboard.decision': DecisionSlotProps;
  'dashboard.limits': DashboardLimitsSlotProps;
  'workflow.run.decisions': WorkflowRunDecisionsSlotProps;
  'devices.hostRunner': HostRunnerSlotProps;
  'onboarding.device': OnboardingStepSlotProps;
  'onboarding.ai': OnboardingStepSlotProps;
  'onboarding.agents': OnboardingStepSlotProps;
  'agents.device.sessions': DeviceSessionsSlotProps;
}
export type ModuleSlotName = keyof ModuleSlotProps;

export interface ModuleSlotEntry<K extends ModuleSlotName> {
  id: string;
  order: number;
  component: ComponentType<ModuleSlotProps[K]>;
}

/** Menus other modules can add entries to (`WebModule.menuItems`). */
export type ModuleMenuName = 'channel.create';

/** An entry in another module's menu: navigates to `to` (e.g. "New channel from a template"). */
export interface ModuleMenuItem {
  id: string;
  label: string;
  icon?: LucideIcon;
  order: number;
  to: string;
}

/**
 * PLQ-635 (PLQ-624): a source of ⌘K palette items that belongs to a module (chat: channels, DMs,
 * agents and message hits; tasks, workflows, knowledge: their search hits). The shell owns the
 * palette, its core items, the ranking and the debounce; modules add their items through
 * `WebModule.paletteSources` instead of the shell calling their HTTP API.
 *
 * `useItems` is a React hook. The list of sources is fixed once the modules are registered, so the
 * palette calls every source's hook on every render, in the same order.
 */
export interface PaletteSource {
  id: string;
  /** the palette mode the source fills (default `search`; `new-message` = people to write to, ⇧⌘K) */
  mode?: 'search' | 'new-message';
  useItems: (input: PaletteSourceInput) => PaletteSourceResult;
}

export interface PaletteSourceInput {
  /** the palette is open in the source's mode: load local lists */
  open: boolean;
  /** the typed words without search operators, debounced and trimmed */
  query: string;
  /** server searches for `query` are on (2+ characters, no filter chips) */
  remote: boolean;
  /** the message search (the words, or the filter chips), debounced; null = off */
  messageQuery: ChatSearchQuery | null;
  /** the message search is narrowed by filter chips (only message hits are shown) */
  filtered: boolean;
  /** the current path (commands about the open conversation) */
  pathname: string;
}

export interface PaletteSourceResult {
  items: PaletteItem[];
  /** a server search of this source is still running */
  searching?: boolean;
}

/**
 * PLQ-635 (D76): what the first-run onboarding (`app/onboarding`) needs to know to skip steps that
 * are already done, read by the module that owns the data. A fact without a source (module missing)
 * is `null` and its step is left out. Each reader returns null when the server does not answer.
 */
export interface OnboardingFactContext {
  orgId: Id;
  userId: Id;
  admin: boolean;
}
export interface OnboardingFactSources {
  /** my own devices (runners) */
  devices: (ctx: OnboardingFactContext) => Promise<number | null>;
  /** my Claude account is connected (agents); null when Claude is not offered to me */
  claudeConnected: (ctx: OnboardingFactContext) => Promise<boolean | null>;
  /** the agents of the org (agents) */
  agents: (ctx: OnboardingFactContext) => Promise<{ id: Id; name: string }[] | null>;
}

/** PLQ-635: props of the runners module's per-start device choice (`RunnerSelect` from '@/shell'). */
export interface RunnerSelectProps {
  value: string | null | undefined;
  onChange: (value: string | null) => void;
  id?: string;
  className?: string;
  'aria-label'?: string;
  'aria-describedby'?: string;
  autoFocus?: boolean;
}

/** `RunnerSelect` with its label and help line (`RunnerField` from '@/shell'). */
export interface RunnerFieldProps {
  label: string;
  value: string | null | undefined;
  onChange: (value: string | null) => void;
  autoFocus?: boolean;
}

/** "Where to run" of a workflow or an automation (`RunWhereField` from '@/shell'). */
export interface RunWhereFieldProps {
  value: string | null | undefined;
  onChange: (value: string | null) => void;
  authorId: string | null | undefined;
  disabled?: boolean;
}

/** What a hand-off request is about (`HandoffButton` / `HandoffDialog` from '@/shell'). */
export interface HandoffTarget {
  kind: HandoffSourceKind;
  id?: Id;
  nodeId?: string;
  channelId?: Id;
  threadId?: Id | null;
  /** PLQ-407: tab of a DM (null / absent = the main tab) */
  conversationId?: Id | null;
  title: string;
}

export interface HandoffDialogProps {
  target: HandoffTarget;
  /** preselect the executor (Team limits → "Hand off…" at a person) */
  executorId?: Id;
  /** agent of the work (run sources carry their own) */
  agentId?: Id | null;
  prompt?: string;
  /** ask for an instruction (chat / manual) */
  needsPrompt?: boolean;
  /** the request was sent (e.g. a paused run marks itself handed off) */
  onSent?: (handoff: Handoff) => void;
  onClose: () => void;
}

export type HandoffButtonProps = { target: HandoffTarget; agentId?: Id | null; prompt?: string; needsPrompt?: boolean; label?: string } & Omit<ButtonProps, 'onClick' | 'children'>;

/** The marketplace's install / update dialog with its dependency plan (`InstallDialog` from '@/shell'). */
export interface InstallDialogProps {
  open: boolean;
  onClose: () => void;
  /** called after a successful install/update (e.g. to open the settings tab) */
  onDone?: () => void;
  kind: CatalogKind;
  slug: string;
  name: string;
  version?: string;
  mode: 'install' | 'update';
}

/** Where "New agent" opens: the gallery, one template or team, or a blank agent. */
export type NewAgentRequest = { template?: string; team?: string; start?: 'blank' };

/**
 * PLQ-635 (PLQ-624): components, hooks and actions one module provides to the shell and to other
 * modules (`WebModule.provides`). Modules never import each other: the consumer imports the
 * same-named facade from '@/shell', which uses the provider's implementation, or a quiet fallback
 * (nothing rendered, empty data) when the providing module is not installed. One provider per key.
 */
export interface ModuleProvides {
  // runners
  /** GET /api/runners/devices of the org (shared cache with the Devices settings) */
  useRunnerDevices: () => { data: Device[] | undefined };
  RunnerSelect: ComponentType<RunnerSelectProps>;
  RunnerField: ComponentType<RunnerFieldProps>;
  RunWhereField: ComponentType<RunWhereFieldProps>;
  /** inline "no device" line with the ways to add one (renders nothing when I have a device) */
  NoDeviceHint: ComponentType<{ className?: string }>;
  /** the Dashboard's "Add a device" card (D60 a1, h3) */
  AddDeviceCard: ComponentType<{ className?: string }>;
  // agents
  /** D60 h2: the transitional server mode is on (agents may run on the Hive5 server) */
  useServerAgents: () => boolean;
  /** the "No sandbox" warning where a run's runner is chosen */
  ServerSandboxWarning: ComponentType<{ target: string | null | undefined; className?: string }>;
  /** the agents of the org */
  useAgentList: () => { data: { id: Id; name: string }[] | undefined; isLoading: boolean };
  /** my account of a provider is connected (undefined while loading or unknown) */
  useProviderConnected: (provider: string) => { connected: boolean | undefined; isLoading: boolean };
  /** open the "New agent" dialog */
  openNewAgent: (req?: NewAgentRequest) => void;
  /** a team template of "New agent" (id and translated name), null when it does not exist */
  agentTeamTemplate: (id: string) => { id: string; name: string } | null;
  // team
  HandoffButton: ComponentType<HandoffButtonProps>;
  HandoffDialog: ComponentType<HandoffDialogProps>;
  // chat
  /** my conversations (channels and DMs) with their unread counters */
  useChatChannels: () => { data: ChatChannelView[] | undefined; isLoading: boolean };
  /** people and agents to mention or search by (the chat directory) */
  useChatDirectory: (enabled?: boolean) => { data: ChipDirectory | undefined };
  // marketplace
  InstallDialog: ComponentType<InstallDialogProps>;
}
export type ModuleProvidesKey = keyof ModuleProvides;

export interface WebModule {
  /** module directory name (chat, agents, tasks …) */
  id: string;
  /** child routes of the app shell (use createRoute with getParentRoute: () => parent) */
  routes?: (parent: AnyRoute) => AnyRoute[];
  navItems?: NavItem[];
  sidebarSections?: SidebarSection[];
  /**
   * routes without a nav item of their own that belong to a section (its row is highlighted, its
   * entity lists stay open): `{ path: '/team', nav: '/dashboard' }` (prefix match like `NavItem.match`)
   */
  sectionRoutes?: { path: string; nav: string }[];
  /** hook: how many items need attention under each sidebar filter (summed across modules, shown on the switch) */
  useSidebarCounts?: () => Partial<Record<SidebarFilter, number>>;
  settingsPanels?: SettingsPanel[];
  /** cards placed in core settings tabs (e.g. notification preferences in "Notifications") */
  settingsCards?: SettingsCard[];
  /** ⌘K palette commands not tied to a nav item */
  paletteCommands?: PaletteCommand[];
  /** PLQ-635: items of the ⌘K palette read from this module's data (channels, tasks, documents …) */
  paletteSources?: PaletteSource[];
  /** PLQ-635: components, hooks and actions this module provides to the shell and other modules (see `ModuleProvides`) */
  provides?: Partial<ModuleProvides>;
  /** PLQ-635 (D76): the onboarding facts this module reads (see `OnboardingFactSources`) */
  onboardingFacts?: Partial<OnboardingFactSources>;
  /** components placed into other modules' extension points (see `ModuleSlotProps`) */
  slots?: { [K in ModuleSlotName]?: ModuleSlotEntry<K>[] };
  /** entries for other modules' menus, e.g. `'channel.create'` in the sidebar "Channels" menu */
  menuItems?: { [K in ModuleMenuName]?: ModuleMenuItem[] };
  /** context provider wrapped around the whole authenticated app */
  Provider?: ComponentType<{ children: ReactNode }>;
  /** component mounted once in the authenticated shell (global listeners, e.g. unread badge sync) */
  Background?: ComponentType;
}

export function defineWebModule(module: WebModule): WebModule {
  return module;
}
