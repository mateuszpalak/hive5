import type { z } from 'zod';
import type { AuthorModel, ReviewerChoice, ReviewerSpec } from './code-review.ts';
import type { RunPayer } from './payer.ts';
import type { agentRunEventSchema } from './run-events.ts';
import type { AgentStatusLine } from './statuses.ts';
import type { ChannelRouterSettings } from './channel-router.ts';
import type { StoredChatAppearance } from './chat-appearance.ts';
import type { OnboardingFlowState } from './onboarding-flow.ts';
import type { AgentNetworkSetting } from './agent-network.ts';
/**
 * Shared domain types for Hive5.
 *
 * Conventions:
 * - All ids are UUID strings (`Id`).
 * - All timestamps are ISO-8601 strings (`IsoDate`); the server's postgres client is configured
 *   to return timestamptz columns as ISO strings, so the same types work in-process and on the wire.
 * - Object keys are camelCase (the postgres client maps snake_case columns to camelCase).
 */

import type { GateRulesCard } from './gates.ts';
import type { WorkflowLongFlowDefault, WorkflowRunLongFlow } from './agent-decisions.ts';
import type { RunnerHold } from './run-where.ts';

export type Id = string;
export type IsoDate = string;
export type Json = string | number | boolean | null | Json[] | { [key: string]: Json };
export type JsonObject = { [key: string]: Json };

// ---------------------------------------------------------------------------------------------
// Identity, orgs, projects
// ---------------------------------------------------------------------------------------------

/** Roles in ascending order of privilege. */
export const ORG_ROLES = ['member', 'admin', 'owner'] as const;
export type OrgRole = (typeof ORG_ROLES)[number];

export function roleAtLeast(role: OrgRole, required: OrgRole): boolean {
  return ORG_ROLES.indexOf(role) >= ORG_ROLES.indexOf(required);
}

export interface User {
  id: Id;
  email: string;
  name: string;
  /** photo URL, or an emoji the person picked (`avatarCustom`) */
  avatarUrl: string | null;
  createdAt: IsoDate;
  // ---- profile (optional: absent from older servers and from lightweight user rows) ----------
  /** what they do in the team, e.g. "Frontend developer" ('' = not set) */
  title?: string;
  /** IANA time zone, e.g. Europe/Warsaw (null = not set) */
  timezone?: string | null;
  statusEmoji?: string | null;
  /** short status, e.g. "On holiday until Friday" ('' = none) */
  statusText?: string;
  /** F11: the status clears itself at this time (null = until changed) */
  statusExpiresAt?: IsoDate | null;
  /** the avatar is the person's own choice, not the Google photo */
  avatarCustom?: boolean;
}

export interface Org {
  id: Id;
  name: string;
  slug: string;
  createdAt: IsoDate;
}

export interface OrgWithRole extends Org {
  role: OrgRole;
}

export interface OrgMember {
  orgId: Id;
  userId: Id;
  role: OrgRole;
  joinedAt: IsoDate;
  user?: User;
}

export interface ProjectSettings {
  /** e.g. "owner/repo" */
  githubRepo?: string;
  /** default branch for worktrees */
  defaultBranch?: string;
  linearTeamId?: string;
  linearProjectId?: string;
  sentryProject?: string;
  [key: string]: unknown;
}

export interface Project {
  id: Id;
  orgId: Id;
  name: string;
  slug: string;
  description: string;
  settings: ProjectSettings;
  createdAt: IsoDate;
  archivedAt: IsoDate | null;
}

/** PLQ-451 (D36): what a repository does in its project, shown to people and (later) to agents */
export const PROJECT_REPO_ROLES = ['service', 'frontend', 'library', 'infra', 'docs', 'other'] as const;
export type ProjectRepoRole = (typeof PROJECT_REPO_ROLES)[number];

/**
 * Where the repository comes from: `github` = `source` is owner/name; `url` = a git URL;
 * `path` = an existing local clone on the server (absolute path, set by admins only).
 */
export const PROJECT_REPO_SOURCE_KINDS = ['github', 'url', 'path'] as const;
export type ProjectRepoSourceKind = (typeof PROJECT_REPO_SOURCE_KINDS)[number];

/**
 * PLQ-451 (D36): one of the project's 0..N repositories (core table `project_repos`). A project
 * with repositories has exactly one `primary` repository; its fields are mirrored into the legacy
 * `projects.settings` keys (`githubRepo`, `repoPath`, `repoUrl`, `defaultBranch`) so readers that
 * still use one repository per project keep working.
 */
export interface ProjectRepo {
  id: Id;
  orgId: Id;
  projectId: Id;
  /** short name, unique in the project (e.g. `payments`) */
  slug: string;
  name: string;
  role: ProjectRepoRole;
  /** what the repository is responsible for */
  description: string;
  sourceKind: ProjectRepoSourceKind;
  source: string;
  /** owner/name on GitHub (webhooks, pull requests, CI); always set for `github` sources */
  githubRepo: string | null;
  /** null = the repository's own default branch */
  defaultBranch: string | null;
  /**
   * PLQ-457: the Sentry project slug of this repository (Sentry webhooks map to it). Optional for
   * servers from before PLQ-457 (capability `repo-webhooks`).
   */
  sentryProject?: string | null;
  primary: boolean;
  position: number;
  createdAt: IsoDate;
  updatedAt: IsoDate;
}

export type SessionClient = 'web' | 'desktop' | 'mobile' | 'api';

export type ThemePreference = 'light' | 'dark' | 'system';

export interface UserSettings {
  theme?: ThemePreference;
  /** PLQ-478: app language; 'system' = the browser / OS language; absent = English (the default) */
  locale?: 'en' | 'pl' | 'system';
  /** last selected org/project in the UI */
  currentOrgId?: Id;
  currentProjectId?: Id;
  notifications?: { mentions?: boolean; dms?: boolean; approvals?: boolean };
  /** PLQ-411: the bee-buzz notification sound (absent fields = defaults, see NOTIFICATION_SOUND_DEFAULTS) */
  notificationSound?: NotificationSoundSettings;
  /** v3 (PLAN §15.1 p.7): per-user preview feature toggles (feature id → on/off); absent = default */
  previewFeatures?: Record<string, boolean>;
  /** how agents answer this person ("Simple / Technical", see agent-learning.ts); absent = the agent's own style */
  agentReplyStyle?: 'simple' | 'technical';
  /** U7: the "First steps" bar on the Dashboard, per org (absent = shown to new users until every step is done) */
  onboarding?: Record<Id, OnboardingState>;
  /** U6: setup checklists of agents this person created in the "New agent" dialog (agent id → state) */
  agentSetup?: Record<Id, AgentSetupState>;
  /** W5: how the chat looks for this person (layout, text size, density, wallpaper; D72: `version`); read it with chatAppearanceOf() */
  chatAppearance?: StoredChatAppearance;
  /** D36: Tasks screen; `lastBoard` = the last board this person opened per project (board id or 'all' for "All boards") */
  tasks?: { lastBoard?: Record<Id, Id | 'all'> };
  /**
   * PLQ-617 (D67 b1 c1): what happens when this person's run ends: `mode` is the default of the
   * "Wait for me" switch at the start (`end` = ends by itself), `window` how long its session and
   * folder stay for "Add an instruction". Read it with `runEndOf()` (run-continue.ts).
   */
  runEnd?: { mode?: 'end' | 'wait'; window?: '1h' | '24h' | '7d' };
  /** D71: agents pinned to the top of the chat sidebar, per org (org id → agent ids, in order); read it with pinnedAgentsOf() */
  pinnedAgents?: Record<Id, Id[]>;
  /** D77: the newest app version whose "What's new" this person has seen (semver; only moves forward); read it with lastSeenReleaseOf() */
  lastSeenRelease?: string;
  /** D76: the first-run onboarding (completion, skipped steps); read it with onboardingFlowOf() (onboarding-flow.ts) */
  onboardingFlow?: OnboardingFlowState;
  [key: string]: unknown;
}

export interface OnboardingState {
  /** hidden with "Hide" (brought back from the account menu → "First steps") */
  dismissed?: boolean;
  /** reopened from the account menu: shown even for older accounts and once everything is done */
  resumed?: boolean;
}

/** The optional steps a new agent's checklist offers after the two-step dialog (U6). */
export const AGENT_SETUP_STEPS = ['instructions', 'skills', 'apps', 'permissions', 'project', 'first-task'] as const;
export type AgentSetupStep = (typeof AGENT_SETUP_STEPS)[number];

export interface AgentSetupState {
  createdAt: IsoDate;
  /** steps the person saved in their editor even when the agent's settings don't show it (e.g. kept the default permissions) */
  done?: AgentSetupStep[];
  dismissed?: boolean;
  collapsed?: boolean;
}

/** When the notification sound plays: off for plain channel messages, threads, tasks and status updates. */
export interface NotificationSoundSettings {
  /** master switch */
  enabled?: boolean;
  /** 0…1 */
  volume?: number;
  /** someone @mentioned me */
  mentions?: boolean;
  /** a message in my DM (a person, or an agent replying) */
  dms?: boolean;
  /** a decision waiting for me: workflow gate / manual review, agent tool approval, handoff request */
  decisions?: boolean;
  /** my own message went out (a quiet tick; off by default) */
  sent?: boolean;
  /** an approval I asked for (or gave) was granted */
  approved?: boolean;
  /** an agent run I started finished */
  runDone?: boolean;
  /** an agent run I started failed */
  errors?: boolean;
  /** someone accepted work I handed off to them */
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

/** Who did something. Agents act on behalf of a user (see AgentRun.actingUserId). */
export type Actor = { kind: 'user'; id: Id } | { kind: 'agent'; id: Id } | { kind: 'system'; id?: undefined };

export type PresenceStatus = 'online' | 'away' | 'offline';

export interface AuditEntry {
  id: Id;
  orgId: Id | null;
  actor: Actor;
  action: string;
  target: string | null;
  data: JsonObject;
  createdAt: IsoDate;
}

// ---------------------------------------------------------------------------------------------
// Chat
// ---------------------------------------------------------------------------------------------

export type ChannelKind = 'public' | 'private' | 'dm' | 'group_dm';

export interface Channel {
  id: Id;
  orgId: Id;
  projectId: Id | null;
  kind: ChannelKind;
  name: string;
  topic: string;
  createdBy: Id;
  createdAt: IsoDate;
  archivedAt: IsoDate | null;
  // ---- v3 (PLAN §15.1 p.5, p.10; optional: v1/v2 channels are stored without them) -----------
  /** temporary channel: archived automatically after `ttlDays` without activity */
  ephemeral?: boolean;
  /** inactivity TTL in days (null = never expires) */
  ttlDays?: number | null;
  /** when the channel will be archived if nothing happens (null = never) */
  expiresAt?: IsoDate | null;
  /** last message / extension (the TTL counts from here) */
  lastActivityAt?: IsoDate | null;
  /** why `archivedAt` is set */
  archiveReason?: ChannelArchiveReason | null;
  /** channel-template slug the channel was created from */
  templateSlug?: string | null;
  /** idea F3: agents may answer messages without an @mention (opt-in, off by default) */
  agentRouter?: ChannelRouterSettings;
}

/** `manual` = archived by a person, `ttl` = auto-archived after the inactivity TTL */
export type ChannelArchiveReason = 'manual' | 'ttl';

export type MemberKind = 'user' | 'agent';

export interface ChannelMember {
  channelId: Id;
  memberKind: MemberKind;
  memberId: Id;
  lastReadAt: IsoDate | null;
  joinedAt: IsoDate;
  /** v3 (PLAN §15.1 p.6): per-member notification level; absent = default for the channel kind */
  notificationLevel?: ChannelNotificationLevel;
}

/**
 * v3 (PLAN §15.1 p.6), quiet by default:
 * - all:       every message notifies
 * - mentions:  only @mentions, DMs and replies in followed threads (default for channels)
 * - none:      muted (nothing, not even mentions)
 */
export type ChannelNotificationLevel = 'all' | 'mentions' | 'none';
export const CHANNEL_NOTIFICATION_LEVELS = ['all', 'mentions', 'none'] as const satisfies readonly ChannelNotificationLevel[];

export interface Mention {
  kind: MemberKind;
  id: Id;
  /**
   * v3: generated by the system (e.g. a workflow mentioning the run owner), rendered as a mention
   * but does NOT count as one for notifications (PLAN §15.1 p.6)
   */
  auto?: boolean;
}

export interface Reaction {
  emoji: string;
  userIds: Id[];
}

export interface Attachment {
  id: Id;
  name: string;
  mimeType: string;
  size: number;
  /** server-relative download URL (`/api/chat/attachments/<id>/<name>`), authorized per channel */
  url: string;
  // ---- v2 (optional; v1 messages stored without them) ----------------------------------------
  /** SHA-256 of the content (hex) */
  sha256?: string | null;
  /** images: pixel size and a small preview (`…?thumb=1`) */
  width?: number | null;
  height?: number | null;
  thumbnailUrl?: string | null;
}

export interface Message {
  id: Id;
  channelId: Id;
  /** id of the root message when this is a thread reply */
  threadId: Id | null;
  author: Actor;
  body: string;
  mentions: Mention[];
  reactions: Reaction[];
  attachments: Attachment[];
  replyCount: number;
  metadata: JsonObject;
  editedAt: IsoDate | null;
  deletedAt: IsoDate | null;
  createdAt: IsoDate;
  /** v3: thread reply that was also posted to the channel ("Also send to the channel") */
  alsoSentToChannel?: boolean;
  /**
   * PLQ-407: the tab of a private conversation the message belongs to (absent / null = the main
   * tab "Main"). Thread replies share the conversation of their root.
   */
  conversationId?: Id | null;
}

/** PLQ-407: one tab of a DM / group DM: a separate conversation with its own history. */
export interface ChatConversation {
  id: Id;
  channelId: Id;
  /** '' until the first message names it */
  title: string;
  /** 'auto' = taken from the first message (may still change once), 'manual' = renamed by someone */
  titleSource: 'auto' | 'manual';
  createdBy: Id;
  createdAt: IsoDate;
  lastMessageAt: IsoDate | null;
  /** archived conversations are read-only and listed under "Archived" */
  archivedAt: IsoDate | null;
  /** PLQ-436: the tab holds a conversation imported from Claude Code CLI on a device (absent = a normal tab) */
  import?: ChatConversationImport | null;
}

/**
 * A Claude Code CLI conversation imported into a DM tab with an agent (PLQ-436). The history is a
 * read-only copy; "Continue in Hive5" (`continuedAt`) lets new messages continue the same Claude
 * session (`claude --resume <sessionId>`) on the importer's device, in the conversation's folder,
 * on the importer's account (the caller pays).
 */
export interface ChatConversationImport {
  source: 'claude_code';
  deviceId: Id;
  /** Claude Code session id on the device */
  sessionId: string;
  title: string | null;
  projectPath: string | null;
  gitBranch: string | null;
  importedBy: Id;
  importedAt: IsoDate;
  /** messages of the original conversation / copied into the tab */
  messageCount: number;
  imported: number;
  /** older messages (or the end of long ones) were left out */
  truncated: boolean;
  /** null = read-only history */
  continuedAt: IsoDate | null;
}

/** A conversation tab as one person sees it. */
export interface ChatConversationSummary extends ChatConversation {
  /** I closed the tab (it reopens on a new message) */
  hidden: boolean;
  lastReadAt: IsoDate | null;
  unread: number;
  mentions: number;
}

export interface Transcript {
  channelId: Id;
  threadId: Id | null;
  messages: Message[];
  /** human/agent readable rendering ("**Jan** (12:01): …") */
  markdown: string;
}

// ---------------------------------------------------------------------------------------------
// Agents & providers
// ---------------------------------------------------------------------------------------------

/** Status in the agent sidebar (herdr pattern). `blocked` = waiting for a human. */
export type AgentStatus = 'working' | 'blocked' | 'done' | 'idle';
export type AgentPermissionMode = 'read_only' | 'ask_first' | 'full';
export type KnowledgeScopeRef = { kind: 'org' } | { kind: 'project'; projectId: Id };

export interface Agent {
  id: Id;
  orgId: Id;
  slug: string;
  name: string;
  avatar: string | null;
  role: string;
  description: string;
  persona: string;
  instructions: string;
  model: string;
  provider: string;
  /** skill slugs */
  skills: string[];
  /** app (integration) slugs */
  apps: string[];
  permissions: AgentPermissionMode;
  knowledgeScope: KnowledgeScopeRef;
  authorId: Id | null;
  version: string;
  source: 'marketplace' | 'custom';
  status: AgentStatus;
  createdAt: IsoDate;
  updatedAt: IsoDate;
  // ---- v3 (PLAN §15.1 p.3; optional) ---------------------------------------------------------
  /** the person responsible for the agent (approvals by the agent count as theirs); default authorId */
  ownerId?: Id | null;
  /** who may start the agent from chat (absent = DEFAULT_AGENT_INVOCATION_POLICY) */
  invocationPolicy?: AgentInvocationPolicy;
  /** `!off` / disabled by the owner: mentions do not start runs */
  disabledAt?: IsoDate | null;
  /** F11: one-line status the agent set with `set_status` (null / absent = none) */
  statusLine?: AgentStatusLine | null;
  /** PLQ-433: runs of this agent start read-only and wait for a human-approved plan (absent = false) */
  planFirst?: boolean;
  /**
   * PLQ-540 (D52): the model this agent reviews code with: a concrete provider / model or "different
   * from the author". Null / empty = the agent's own model. Up to 3: a workflow review step then
   * starts one run per reviewer and merges the findings (PLQ-541); a single run (chat, automation
   * `run_agent`) uses the first.
   */
  reviewModels?: ReviewerSpec[] | null;
  /**
   * PLQ-562: "Network access" of the agent's runs (agent-network.ts). Absent = `allowlist` (the
   * org / project allowlist, as before).
   */
  network?: AgentNetworkSetting;
}

/**
 * v3 (PLAN §15.1 p.3c) "who may call me":
 * - owner:            only the agent's owner
 * - allowlist:        the owner + `allowlist`
 * - channel_members:  any human member of the channel where the agent is mentioned (v2 behaviour)
 * - nobody:           chat invocations are off (workflows/automations of the owner still work)
 */
export type AgentInvocationMode = 'owner' | 'allowlist' | 'channel_members' | 'nobody';
export const AGENT_INVOCATION_MODES = ['owner', 'allowlist', 'channel_members', 'nobody'] as const satisfies readonly AgentInvocationMode[];

export interface AgentInvocationPolicy {
  mode: AgentInvocationMode;
  /** user ids (used when mode = allowlist) */
  allowlist: Id[];
}

export const DEFAULT_AGENT_INVOCATION_POLICY: AgentInvocationPolicy = { mode: 'channel_members', allowlist: [] };

/** `waiting_for_runner`: the run targets a device that is offline (resume later or move to the server) */
export type RunStatus = 'queued' | 'running' | 'blocked' | 'waiting_for_runner' | 'succeeded' | 'failed' | 'cancelled';

export interface AgentRunContext {
  /**
   * PLQ-540 (D52): providers / models that wrote the code this run reviews (set by the caller,
   * e.g. a workflow review step); merged with the task's recorded result versions (D28)
   */
  authorModels?: AuthorModel[];
  /**
   * PLQ-541 (D52): models the other reviewers of the same multi-model review already use;
   * "different from the author" avoids them when it can
   */
  otherReviewers?: AuthorModel[];
  /** PLQ-540 (D52): the resolved reviewer of this run (set by the run manager, never by callers) */
  reviewer?: ReviewerChoice;
  projectId?: Id;
  taskId?: Id;
  workflowRunId?: Id;
  workflowNodeId?: string;
  automationId?: Id;
  /** chat place where the run was triggered / should reply */
  channelId?: Id;
  threadId?: Id;
  transcript?: string;
  /**
   * where the agent works: 'task_worktree' = git worktree of the task's project repo (default
   * when a taskId is given), 'none' = the agent's scratch directory (no code checkout needed)
   */
  workspace?: 'task_worktree' | 'none';
  /** files attached to the triggering message / task; given to the agent with the prompt */
  attachments?: Attachment[];
  /** attachments whose text the prompt already contains (chat inlines text files) */
  inlinedAttachmentIds?: Id[];
  /** dedupe key of the trigger (workflow step attempt, automation delivery) */
  idempotencyKey?: string;
  /** v3: why the run exists (PLAN §15.1 p.3b); also stored on AgentRun.provenance */
  provenance?: RunProvenance;
  /**
   * Human-readable title of the run for lists (run history, usage, inbox) when the prompt is an
   * internal wrapper, e.g. "Mention in #channel: …" for a chat mention.
   */
  runTitle?: string;
  /** PLQ-433: this run plans first (read-only until a person approves its plan); only `true` has an effect */
  planFirst?: boolean;
  /**
   * PLQ-453 (D36): the repository the run works in (a `project_repos` row of the run's project).
   * It wins over the task's and the board's repository; with it a run without a task still gets
   * a git worktree of that repository.
   */
  repoId?: Id;
  /** PLQ-612 (D67): this run continues a finished run (set by the server only, `RunContinuation`) */
  continuation?: { runId: Id; session: 'same' | 'new' };
  /**
   * PLQ-617 (D67 b1): the person who started the run asked it to "Wait for me" after it ends (Inbox
   * item and Notice Island until the resume window ends, "End" on the run page). Set by the run
   * manager only, never for workflow or unattended starts.
   */
  waitForMe?: boolean;
  [key: string]: unknown;
}

/**
 * v3 (PLAN §15.1 p.3b): why an agent / workflow / automation run started.
 * - user     : a person (`actorId` = user id) started it directly (chat, task, "Run")
 * - schedule:  a cron/interval trigger (`sourceId` = automation id)
 * - webhook:   an external delivery or poll item (`sourceId` = automation id / delivery key)
 * - event:     an internal event (`sourceId` = event name or automation id)
 * - agent:     another agent (`actorId` = agent id, `sourceId` = its run id)
 * - workflow:  a workflow step (`sourceId` = workflow run id)
 *
 * `onBehalfOfOwner` = the run may use the owner's authority (their account, integrations, private
 * knowledge). It is true only when the owner started it themselves or through their own trusted
 * schedule/workflow, never for webhooks or a third person (see `provenanceHasOwnerAuthority`).
 */
export type RunTriggerKind = 'user' | 'schedule' | 'webhook' | 'event' | 'agent' | 'workflow';
export const RUN_TRIGGER_KINDS = ['user', 'schedule', 'webhook', 'event', 'agent', 'workflow'] as const satisfies readonly RunTriggerKind[];

export interface RunProvenance {
  kind: RunTriggerKind;
  /** user id (kind user) or agent id (kind agent) */
  actorId?: Id;
  /** automation id, workflow run id, parent agent run id, delivery key … */
  sourceId?: string;
  onBehalfOfOwner: boolean;
}

export interface TokenUsage {
  inputTokens: number;
  outputTokens: number;
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
  costUsd?: number;
}

export interface AgentRun {
  id: Id;
  agentId: Id;
  orgId: Id;
  actingUserId: Id;
  /** v2 (PLAN §5a): whose account/device executed the run when it was handed off (null = actingUserId) */
  executorUserId?: Id | null;
  status: RunStatus;
  prompt: string;
  context: AgentRunContext;
  result: string | null;
  error: string | null;
  usage: TokenUsage | null;
  startedAt: IsoDate;
  finishedAt: IsoDate | null;
  /** v3: why the run started (absent for runs recorded before v3) */
  provenance?: RunProvenance | null;
  /** PLQ-414: whose Claude limit pays for the run ("on the limit of: …"), filled by the API */
  payer?: RunPayer;
  /**
   * PLQ-609: the project the run worked for (its own `projectId`, else its task's, workflow run's
   * or channel's project; null = no project). Run lists filter by it. Absent on older servers.
   */
  projectId?: Id | null;
  /**
   * PLQ-607 (D66): the viewer is not a participant of the run and sees it without its
   * content (empty prompt, no result, no title). Absent = the viewer reads the whole run.
   */
  privateView?: RunPrivateView;
}

/**
 * PLQ-607: what a viewer who is not a participant of a run sees of it. `usage`: status, error,
 * usage and cost (org admins, the agent's owner); `status`: only that it ran and its status
 * (readers of the channel it answered in, org members for task / workflow / automation runs).
 */
export type RunPrivateView = 'usage' | 'status';

/** one item of a run's stream; inferred from `agentRunEventSchema` (run-events.ts, PLQ-515) */
export type AgentRunEvent = z.infer<typeof agentRunEventSchema>;

export interface ProviderAccountStatus {
  provider: string;
  connected: boolean;
  account?: { email?: string; plan?: string; organization?: string };
  /** login flow in progress */
  pendingLogin?: boolean;
  error?: string;
  checkedAt: IsoDate;
  /**
   * PLQ-576 (D60): where `connected` comes from. `devices`: the person's own devices report their
   * provider login (`devices`); `server`: a login stored on the server (the transitional server
   * mode only). Absent on older servers (= `server`).
   */
  source?: 'server' | 'devices';
  /** PLQ-576: the person's own devices and what each reported about this provider's login */
  devices?: ProviderDeviceLogin[];
  /** PLQ-576 (D60): the deprecated login stored on the server */
  serverLogin?: ProviderServerLogin;
}

/** PLQ-576 (D60): one of the person's own devices and its provider login (reported by the device) */
export interface ProviderDeviceLogin {
  deviceId: Id;
  name: string;
  online: boolean;
  /** null: the device never reported it (a Hive5 app older than PLQ-576) */
  loggedIn: boolean | null;
  account?: { email?: string; plan?: string };
  /** the device could not read its login (e.g. the CLI is missing) */
  error?: string;
  /** when the device last reported it */
  checkedAt: IsoDate | null;
}

/** PLQ-576 (D60): the server-side provider login, deprecated and removed with the server runtime */
export interface ProviderServerLogin {
  /** a login is stored on the server for this person (`<HIVE_DATA_DIR>/users/<id>/<provider>`) */
  stored: boolean;
  /** signing in on the server is offered (only the transitional server mode, `HIVE_LEGACY_SERVER_RUNTIME=1`) */
  allowed: boolean;
}

export interface ProviderLimitWindow {
  /** e.g. five_hour, seven_day, seven_day_opus, seven_day_sonnet */
  id: string;
  label: string;
  /** 0..100, null when unknown */
  usedPercent: number | null;
  resetsAt: IsoDate | null;
}

export interface ProviderLimits {
  provider: string;
  windows: ProviderLimitWindow[];
  fetchedAt: IsoDate;
  /** served from cache after a failed refresh */
  stale: boolean;
  /**
   * PLQ-576 (D60): where the reading came from: a run on one of the person's devices (`device`),
   * or the server (its own login, the transitional server mode). Absent: unknown (older readings).
   */
  origin?: ProviderLimitsOrigin;
}

export type ProviderLimitsOrigin = { kind: 'device'; deviceId: Id; deviceName: string } | { kind: 'server' };

export interface ProviderLoginStart {
  loginId: string;
  /** URL the user must open in a browser */
  url: string;
  /** e.g. "Paste the code from the browser" */
  instructions?: string;
  expiresAt: IsoDate;
  /**
   * PLQ-427: `paste_code` (default): the page shows a code the user pastes back into Hive5;
   * `device_code`: the user types `userCode` on the page, then confirms in Hive5 (Codex).
   */
  mode?: 'paste_code' | 'device_code';
  /** device_code: the one-time code the user enters on the provider page */
  userCode?: string;
}

// ---------------------------------------------------------------------------------------------
// Marketplace
// ---------------------------------------------------------------------------------------------

export const MARKETPLACE_KINDS = [
  'agent',
  'skill',
  'app',
  'workflow',
  'automation',
  'guideline',
  'provider',
  /** v3 (PLAN §15.1 p.10): channel templates in catalog/channel-templates (marketplace migration 301) */
  'channel-template',
] as const;
export type MarketplaceKind = (typeof MARKETPLACE_KINDS)[number];

export interface Installation {
  id: Id;
  orgId: Id;
  kind: MarketplaceKind;
  slug: string;
  version: string;
  enabled: boolean;
  /** app/provider settings (secrets are stored encrypted server side and never returned) */
  settings: JsonObject;
  installedBy: Id;
  installedAt: IsoDate;
  updatedAt: IsoDate;
}

export interface CatalogItem {
  kind: MarketplaceKind;
  slug: string;
  name: string;
  description: string;
  author: string;
  icon: string | null;
  category: string;
  latestVersion: string;
  versions: string[];
  source: 'builtin' | 'org';
  installed: Installation | null;
  updateAvailable: boolean;
}

// ---------------------------------------------------------------------------------------------
// Tasks
// ---------------------------------------------------------------------------------------------

export const DEFAULT_TASK_COLUMNS = ['backlog', 'todo', 'in_progress', 'in_review', 'done'] as const;
/** Columns are configurable per project; these are the defaults. */
export type TaskStatus = (typeof DEFAULT_TASK_COLUMNS)[number] | (string & {});
export type TaskPriority = 'none' | 'low' | 'medium' | 'high' | 'urgent';
export type TaskSourceKind = 'hive' | 'linear' | 'sentry' | 'github';

export interface TaskConversationContext {
  channelId: Id;
  messageId: Id;
  threadId: Id | null;
  transcript: string;
}

export interface TaskContext {
  conversation?: TaskConversationContext;
  [key: string]: unknown;
}

export type TaskLink = { kind: 'message'; channelId: Id; messageId: Id } | { kind: 'workflow_run'; runId: Id } | { kind: 'knowledge'; docId: Id } | { kind: 'url'; url: string; title?: string };

export interface Task {
  id: Id;
  orgId: Id;
  projectId: Id;
  /** D36: the board (stream of work) the task is on; numbering stays per project */
  boardId: Id;
  /** PLQ-453 (D36): the repository an agent works in for this task (a `project_repos` row of the project); null = not chosen */
  repoId: Id | null;
  /** per-project sequential number (HIVE-12) */
  number: number;
  title: string;
  description: string;
  status: TaskStatus;
  priority: TaskPriority;
  assignee: Actor | null;
  labels: string[];
  source: { kind: TaskSourceKind; externalId?: string; url?: string };
  context: TaskContext;
  links: TaskLink[];
  position: number;
  createdBy: Actor;
  createdAt: IsoDate;
  updatedAt: IsoDate;
  dueAt: IsoDate | null;
}

export interface CreateTaskInput {
  orgId: Id;
  projectId: Id;
  /** D36: target board of the project; absent = the channel's default board (`channelId`), else the project's default board */
  boardId?: Id;
  /**
   * PLQ-459 (D36): the chat channel the task comes from (a message, or an agent answering there).
   * Without `boardId` the task lands on the channel's default board when that board belongs to
   * the task's project. Not stored on the task.
   */
  channelId?: Id;
  /** PLQ-453 (D36): a repository of the project; absent = not chosen */
  repoId?: Id | null;
  title: string;
  description?: string;
  status?: TaskStatus;
  priority?: TaskPriority;
  assignee?: Actor | null;
  labels?: string[];
  source?: Task['source'];
  context?: TaskContext;
  links?: TaskLink[];
  dueAt?: IsoDate | null;
  /** start this workflow for the task right away */
  startWorkflowId?: Id;
  /**
   * v3 (PLAN §15.1 p.3b): why that workflow starts (automations pass their trigger: a task
   * created by a webhook must not start a workflow with the owner's authority)
   */
  startWorkflowProvenance?: RunProvenance;
  /**
   * v2 de-duplication key (automations: "sentry:<issue id>", workflow steps: their idempotency
   * key). Stored on the task; `TasksService.createTaskDeduped` reuses an open task with the same key.
   */
  dedupeKey?: string;
}

/**
 * `boardId` moves the task to another board of the same project (it keeps its number and key);
 * `repoId` sets the task's repository (a repository of the same project, null clears it)
 */
export type UpdateTaskInput = Partial<Pick<Task, 'title' | 'description' | 'status' | 'priority' | 'assignee' | 'labels' | 'links' | 'position' | 'dueAt' | 'context' | 'boardId' | 'repoId'>>;

// ---------------------------------------------------------------------------------------------
// Workflows
// ---------------------------------------------------------------------------------------------

export type WorkflowNodeKind = 'start' | 'end' | 'agent' | 'approval' | 'condition' | 'action' | 'human_task' | 'decision';

export interface WorkflowNode {
  id: string;
  kind: WorkflowNodeKind;
  label: string;
  position: { x: number; y: number };
  /**
   * agent: { agentSlug | agentId, instruction }   (instruction may use {{variables}})
   * approval: { approvers: Id[] | 'project_admins', criteria: string, requiredArtifacts?: string[] }
   * condition: { expression }
   * action: { action: 'github.comment' | 'linear.update' | …, params }
   * human_task: { assignee, instruction }
   * decision: { question, agentSlug | agentId (default: the agent of the step that led here), context? }
   *   PLQ-561 (D57): advisory decision point; its options are its outgoing edges (each labelled).
   *   An agent recommends one with a reason; in `ask` mode a person picks, in "Decide and report"
   *   mode the recommendation is taken and recorded as an agent decision. Never a gate (D7).
   */
  config: JsonObject;
}

export interface WorkflowEdge {
  id: string;
  source: string;
  target: string;
  /** expression evaluated against run context; empty = always */
  condition?: string;
  label?: string;
}

export interface WorkflowGraph {
  nodes: WorkflowNode[];
  edges: WorkflowEdge[];
}

export interface WorkflowDefinition {
  id: Id;
  orgId: Id;
  projectId: Id | null;
  slug: string;
  name: string;
  description: string;
  version: number;
  graph: WorkflowGraph;
  source: 'marketplace' | 'custom';
  createdBy: Id | null;
  createdAt: IsoDate;
  updatedAt: IsoDate;
  /** PLQ-561 (D57): the workflow's "Decide and report" default (absent / null: `ask`) */
  longFlow?: WorkflowLongFlowDefault | null;
  /**
   * PLQ-574 (D60, b2): "Where to run" for event / schedule / webhook starts: `device:<id>` of the
   * author, or null / absent = any online device of the author (`run-where.ts`)
   */
  runWhere?: string | null;
}

export type WorkflowRunStatus = 'pending' | 'running' | 'blocked' | 'succeeded' | 'failed' | 'cancelled';
/**
 * `needs_review`: the step produced output but a human must look at it before the run continues
 * (agent output that failed validation / missing required artifact / `review: true` on the node).
 * The run is `blocked` meanwhile; accept → `succeeded`, reject → retry or `failed`.
 */
export type WorkflowStepStatus = 'pending' | 'running' | 'blocked' | 'needs_review' | 'succeeded' | 'failed' | 'skipped';
export const WORKFLOW_STEP_STATUSES = ['pending', 'running', 'blocked', 'needs_review', 'succeeded', 'failed', 'skipped'] as const satisfies readonly WorkflowStepStatus[];

/** Why a step waits for review and what the reviewer decided (WorkflowStep.review). */
export interface WorkflowStepReview {
  reason: string;
  requestedAt: IsoDate;
  decision?: 'accept' | 'reject' | 'retry';
  decidedBy?: Id;
  comment?: string;
  decidedAt?: IsoDate;
}

/**
 * Idempotency key of a side effect performed by a step (agent run, integration action):
 * `<runId>:<nodeId>:<attempt>`. Re-executing a step after a restart reuses the key, so actions
 * (github.comment, linear.update …) and agent runs are not duplicated.
 */
export function workflowStepIdempotencyKey(runId: Id, nodeId: string, attempt: number): string {
  return `${runId}:${nodeId}:${attempt}`;
}

export interface WorkflowStep {
  id: Id;
  runId: Id;
  nodeId: string;
  status: WorkflowStepStatus;
  attempt: number;
  input: JsonObject;
  output: JsonObject | null;
  log: string;
  error: string | null;
  startedAt: IsoDate | null;
  finishedAt: IsoDate | null;
  /** v2: see workflowStepIdempotencyKey */
  idempotencyKey?: string | null;
  /** v2: set while/after the step is `needs_review` */
  review?: WorkflowStepReview | null;
  /** v3 (PLAN §15.1 p.12): rules card of an approval step (the gate passes only when satisfied) */
  rules?: GateRulesCard | null;
}

export interface WorkflowRun {
  id: Id;
  workflowId: Id;
  workflowVersion: number;
  orgId: Id;
  projectId: Id | null;
  taskId: Id | null;
  status: WorkflowRunStatus;
  context: JsonObject;
  startedBy: Actor;
  startedAt: IsoDate;
  finishedAt: IsoDate | null;
  steps: WorkflowStep[];
  /** v2: key given to startRun; a second start with the same key returns this run */
  idempotencyKey?: string | null;
  /** v3: why the run started (absent for runs recorded before v3) */
  provenance?: RunProvenance | null;
  /** PLQ-561 (D57): the run works in "Decide and report" mode (absent / null: `ask`) */
  longFlow?: WorkflowRunLongFlow | null;
  /**
   * PLQ-561 part 6 (D57): the "Decide and report" flow the run belongs to: the first run of a
   * revision chain (a revision keeps counting against the same flow budget), else the run itself.
   */
  flowId?: Id;
  /** PLQ-561 part 6: this run revises another one from a decision point (absent / null: not a revision) */
  revisionOf?: WorkflowRunRevision | null;
  /** PLQ-561 part 6: the runs that revise this one, oldest first */
  revisions?: WorkflowRunRevisionRef[];
  /**
   * PLQ-578 (D60, D15): set on a `blocked` run whose only open steps wait for (`waiting`), or have no
   * (`blocked`), device of the author: nobody has to decide anything, so the run chip is not amber
   * (`runDeviceHold`). Absent / null: not blocked, or a person is needed.
   */
  deviceHold?: 'waiting' | 'blocked' | null;
  /**
   * PLQ-608 (D66): the viewer does not take part in the run, so it carries only its existence and
   * status: no context, no step input / output / log (error only for admins).
   */
  restricted?: boolean;
}

/**
 * PLQ-561 part 6 (D57): a revision run of a workflow run. A person changed the choice of a decision
 * point ("Change to…"); the revision copies the steps before that point (results, artifacts by
 * reference), takes the changed option there and runs on from it. The original run stays as the record.
 */
export interface WorkflowRunRevision {
  /** the run this one revises */
  runId: Id;
  /** the decision point the revision starts from */
  nodeId: string;
  /** the option taken there now, and the one taken in the original run */
  key: string;
  previousKey: string | null;
  /** the agent decision record that was changed (null when the change did not come from one) */
  decisionId: Id | null;
  /** the person who clicked: started the revision and pays for it (D9) */
  requestedBy: Id;
  comment: string | null;
}

/** PLQ-561 part 6: a run that revises this one ("Revised in …"). */
export interface WorkflowRunRevisionRef {
  id: Id;
  nodeId: string;
  status: WorkflowRunStatus;
  startedAt: IsoDate;
}

export type ApprovalDecision = 'approve' | 'reject';

// ---------------------------------------------------------------------------------------------
// Automations
// ---------------------------------------------------------------------------------------------

export type AutomationTrigger =
  | { kind: 'schedule'; cron: string; timezone?: string }
  | { kind: 'webhook'; source: string; event: string; filter?: JsonObject }
  | { kind: 'event'; event: string; filter?: JsonObject }
  | AutomationPollTrigger;

/**
 * v2: periodic pull from an integration when webhooks are not available (e.g. GitHub without a
 * public URL, an RSS feed). The app plugin's poller `event` (e.g. `pull_request.opened`) returns
 * items; every item not seen before (by `dedupeKey`, default the item's `id`) fires the automation
 * like a webhook with the same `source`/`event` would.
 */
export interface AutomationPollTrigger {
  kind: 'poll';
  /** app slug (github, linear, sentry, rss …) */
  source: string;
  /** poller id of the app, also the event name the items are emitted as */
  event: string;
  /** seconds between polls (min AUTOMATION_POLL_MIN_INTERVAL_SECONDS) */
  intervalSeconds: number;
  /** poller parameters (repo, query, feed URL …); may use {{settings.*}} */
  params?: JsonObject;
  /** template over the item that identifies it, e.g. "{{item.id}}" (default: item.id) */
  dedupeKey?: string;
  filter?: JsonObject;
}

export const AUTOMATION_POLL_MIN_INTERVAL_SECONDS = 60;
export const AUTOMATION_POLL_MAX_INTERVAL_SECONDS = 7 * 24 * 3600;

/** State of a poll trigger (stored by the automations module, shown in the UI). */
export interface AutomationPollState {
  automationId: Id;
  lastPolledAt: IsoDate | null;
  nextPollAt: IsoDate | null;
  /** opaque cursor returned by the poller (etag, since-timestamp …) */
  cursor: string | null;
  lastError: string | null;
  /** number of consecutive failures (backoff) */
  failures: number;
}

export type AutomationAction =
  | { kind: 'run_agent'; agentId: Id; instruction: string }
  | { kind: 'run_workflow'; workflowId: Id; context?: JsonObject }
  | { kind: 'create_task'; projectId: Id; title: string; description?: string }
  | { kind: 'post_message'; channelId: Id; body: string };

export interface Automation {
  id: Id;
  orgId: Id;
  projectId: Id | null;
  name: string;
  description: string;
  enabled: boolean;
  trigger: AutomationTrigger;
  actions: AutomationAction[];
  /** user on whose behalf actions run (their Claude account etc.) */
  ownerId: Id;
  /** PLQ-574 (D60, b2): "Where to run" for automatic starts: `device:<id>` of the owner, or null = any online device of the owner */
  runWhere?: string | null;
  createdAt: IsoDate;
  updatedAt: IsoDate;
  lastRunAt: IsoDate | null;
}

export interface AutomationRun {
  id: Id;
  automationId: Id;
  /**
   * PLQ-574 (D60, a1): `waiting` = an automatic start waits up to 24 h for an online device of the
   * owner; `blocked` = it cannot run on any (no device, no sandbox, the wait ran out): see `runnerHold`
   */
  status: 'running' | 'succeeded' | 'failed' | 'no_changes' | 'waiting' | 'blocked';
  /** PLQ-574: why a `waiting` / `blocked` run has no runner (`RunnerHold`, run-where.ts) */
  runnerHold?: RunnerHold | null;
  triggerPayload: JsonObject;
  /** v2: delivery/poll item key; a trigger with an already-run key is skipped */
  idempotencyKey?: string | null;
  output: JsonObject | null;
  error: string | null;
  startedAt: IsoDate;
  finishedAt: IsoDate | null;
  /** v3: why the run started (absent for runs recorded before v3) */
  provenance?: RunProvenance | null;
}

// ---------------------------------------------------------------------------------------------
// Knowledge
// ---------------------------------------------------------------------------------------------

export type KnowledgeScope = { kind: 'org'; orgId: Id } | { kind: 'project'; orgId: Id; projectId: Id } | { kind: 'user'; orgId: Id; userId: Id } | { kind: 'agent'; orgId: Id; agentId: Id };

export type KnowledgeDocType = 'note' | 'prd' | 'adr' | 'acceptance_criteria' | 'guideline' | 'artifact' | 'memory';

export interface KnowledgeDoc {
  id: Id;
  scope: KnowledgeScope;
  type: KnowledgeDocType;
  title: string;
  body: string;
  tags: string[];
  /** ids of linked documents */
  links: Id[];
  author: Actor;
  version: number;
  createdAt: IsoDate;
  updatedAt: IsoDate;
}

export interface KnowledgeSearchHit {
  doc: KnowledgeDoc;
  snippet: string;
  rank: number;
  /** v2: normalized relevance 0..1 (hybrid: fused score) */
  score?: number;
  /** v2: which retrievers found the doc */
  matchedBy?: SearchRetriever[];
}

/**
 * v2 search modes: `fulltext` = Postgres tsvector (v1 behaviour, default), `semantic` = vector
 * similarity over local embeddings (pgvector), `hybrid` = both fused with reciprocal rank fusion.
 */
export type SearchMode = 'fulltext' | 'semantic' | 'hybrid';
export type SearchRetriever = 'fulltext' | 'semantic';
export const SEARCH_MODES = ['fulltext', 'semantic', 'hybrid'] as const satisfies readonly SearchMode[];

export interface MemoryItem {
  id: Id;
  orgId: Id;
  owner: { kind: 'user' | 'agent'; id: Id };
  content: string;
  tags: string[];
  createdAt: IsoDate;
  /**
   * PLQ-414. Agent memories: `team` = shared with everyone who calls the agent, `owner` = private
   * to the agent's owner (all memories written before PLQ-414). User memories are always `owner`.
   * PLQ-610 (D66): `pending` = written by the agent in a private conversation (DM / group DM);
   * only `pendingFor` (the person who asked) sees it and decides: "Save for the team" or "Keep
   * personal". No run recalls it for anyone else.
   */
  visibility?: MemoryVisibility;
  /** PLQ-610: project of the run that wrote the memory (null: no project, or written by a person) */
  projectId?: Id | null;
  /** PLQ-610: the run that wrote the memory (null: written by a person or before PLQ-610) */
  sourceRunId?: Id | null;
  /** PLQ-610: who decides a `pending` memory (null otherwise) */
  pendingFor?: Id | null;
}

export type MemoryVisibility = 'owner' | 'team' | 'pending';

/** PLQ-610: what the person decides about a memory an agent kept from a private conversation */
export type PendingMemoryChoice = 'team' | 'personal' | 'discard';
export const PENDING_MEMORY_CHOICES = ['team', 'personal', 'discard'] as const satisfies readonly PendingMemoryChoice[];

// ---------------------------------------------------------------------------------------------
// Notifications (rendered as toast in web and as a native notification on desktop/mobile)
// ---------------------------------------------------------------------------------------------

export type NotificationKind = 'mention' | 'dm' | 'approval' | 'task' | 'workflow' | 'agent' | 'system' | 'thread' | 'reminder';

export interface HiveNotification {
  id: Id;
  kind: NotificationKind;
  title: string;
  body: string;
  /** in-app path, e.g. /chat/<channelId>?message=<id> */
  link?: string;
  createdAt: IsoDate;
  /**
   * v3 (PLAN §15.1 p.6) delivery hints: the recipient was active in Hive5 within the last 2
   * minutes on some client (including the receiving one); clients decide from `activeClientIds`
   */
  activeElsewhere?: boolean;
  /** opaque per-window ids (POST /api/chat/activity) active in that window */
  activeClientIds?: string[];
}
