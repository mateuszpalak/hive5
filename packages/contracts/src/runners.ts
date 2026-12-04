import type { RunGuardSpec } from './agents-v3.ts';
import { z } from 'zod';
import type { AgentPermissionMode, AgentRunEvent, Id, IsoDate, RunStatus } from './domain.ts';
import type { EgressNetworkPolicy } from './egress.ts';
import { runSnapshotSchema, type DeviceReviewRequest, type RunSnapshot } from './device-review.ts';
import type { AgentRunSandbox } from './modules.ts';
import type { AgentRunResult } from './services.ts';

/**
 * Runners (PLAN §4a): where an agent run executes.
 *
 *   runnerTarget = 'server' | 'device:<deviceId>' | 'my-device'
 *
 * The server runner executes in the server process. Device runners (the desktop app's local
 * runner) connect to `/ws/runner` with a device token, receive `run.start / run.steer /
 * run.interrupt` and stream back `AgentRunEvent`s, the SAME format the server runner produces,
 * so the run page, chat streaming and workflows do not care where a run executes.
 */

export type RunnerTarget = 'server' | 'my-device' | `device:${string}`;

export const RUNNER_TARGET_RE = /^(server|my-device|device:[A-Za-z0-9_-]{1,80})$/;

export function parseRunnerTarget(value: string | null | undefined): { kind: 'server' } | { kind: 'my-device' } | { kind: 'device'; deviceId: string } | null {
  const v = (value ?? 'server').trim() || 'server';
  if (!RUNNER_TARGET_RE.test(v)) return null;
  if (v === 'server') return { kind: 'server' };
  if (v === 'my-device') return { kind: 'my-device' };
  return { kind: 'device', deviceId: v.slice('device:'.length) };
}

/** What a runner needs to execute one agent turn (prepared by the agents module). */
export interface RunnerJob {
  runId: Id;
  agentId: Id;
  orgId: Id;
  actingUserId: Id;
  prompt: string;
  systemPrompt: string;
  provider: string;
  model: string | null;
  permissionMode: AgentPermissionMode;
  projectId: Id | null;
  taskId: Id | null;
  /** provider session to resume (conversation continuity) */
  resumeSessionId: string | null;
  // ---- protocol v2 (all optional: v1 servers/runners ignore them) -----------------------------
  /** project the run belongs to; the device maps `project.id` to a local repository path */
  project?: RunnerJobProject | null;
  /**
   * PLQ-455 (D36): the project repository the run works in, chosen by repository routing on the
   * server (never guessed by the device). A device with feature `repo_paths` maps `repo.id` to a
   * local path (`runner.json` `repos`), falling back to the project key only for the primary
   * repository. Absent or null: no repository was routed (the project key, as before PLQ-455).
   */
  repo?: RunnerJobRepo | null;
  /** 'none' = no repository needed: the runner uses its scratch directory (PLAN §4a) */
  workspace?: 'task_worktree' | 'none';
  /** remote Hive5 MCP (`/mcp`) with a run-scoped token: knowledge, tasks, chat tools */
  mcp?: RunnerJobMcp | null;
  /** files attached to the prompt (chat attachments); the runner downloads them before starting */
  attachments?: RunAttachment[];
  /** max agent turns (tool round trips) for this run */
  maxTurns?: number | null;
  /** how `systemPrompt` is passed to Claude Code: appended to its default prompt (default) or replacing it */
  systemPromptMode?: 'append' | 'replace';
  /** dedupe key: a runner that already executed a job with this key must not start it again */
  idempotencyKey?: string | null;
  /**
   * message the runner resumes an interrupted turn with after it restarted. PLQ-436: the server no
   * longer sends one; an interrupted run reports `run.done {reason: restart}` and waits for the
   * person's "Continue"; runners before PLQ-436 still resume with their own default.
   */
  recoveryPrompt?: string | null;
  /** v3 (PLAN §15.1 p.4): guard hooks for the device's Claude Code session (hive5-core with `hive5-core hook`; older runners ignore it) */
  guards?: RunGuardSpec | null;
  /**
   * PLQ-436 (feature `claude_sessions`): `claude_session` = the run continues an imported Claude
   * Code CLI conversation (`resumeSessionId`) in the directory that conversation was started in;
   * the device reads it from its own session file, the server never sends a path.
   */
  cwdSource?: 'project' | 'claude_session';
  /**
   * PLQ-555 (D53, feature `egress_proxy`): the run reaches the network only through the device
   * daemon's egress proxy with this allowlist (`isolation.network`, HIVE5-CORE.md §9.7). Absent or
   * null: direct network, as before. The server never sends a restricted job to a device without
   * the feature (an older runner would ignore the field and run unrestricted). With feature
   * `egress_mcp` (PLQ-560) `network.mcpOrigins` pins the origin of `mcp.url`, so the device reaches
   * Hive5 tools even when the server's address is private (LAN, tailnet) or loopback.
   */
  network?: EgressNetworkPolicy | null;
  /**
   * PLQ-554 (D53, feature `sandbox_settings`): the device's sandbox settings (`Device.sandbox`).
   * Absent: a device with the feature applies its default (on, no extra paths); older runners ignore it.
   */
  sandbox?: RunnerJobSandbox | null;
  /**
   * PLQ-617 (D67 c1, feature `resume_window`): how long the device keeps the run's temporary
   * worktree (a parallel run) after the run ends, for a continuation in the same session: the
   * payer's resume window. Absent or 0: removed at once (older runners ignore it).
   */
  resumeWindowMs?: number | null;
  /**
   * PLQ-617 (feature `resume_window`): this job continues that run in the same session; the device
   * works in the worktree the run kept, when it still has it.
   */
  continuesRunId?: Id | null;
  /**
   * PLQ-595 (D11, D67 c1, feature `private_retention`): the run belongs to a private conversation
   * (DM / group DM). The device runs it in that conversation's own scratch folder and removes its
   * content (hive5-core session, scratch folder, kept worktree) when the resume window ends or on
   * `run.release`; without a window at once. Absent: today's retention (older runners never get it).
   */
  privateConversation?: { channelId: Id } | null;
}

/** `RunnerJob.sandbox`: the owner's switch and extra paths, split by access (`~/` is the device user's home). */
export interface RunnerJobSandbox {
  enabled: boolean;
  readPaths: string[];
  writePaths: string[];
}

export interface RunnerJobProject {
  id: Id;
  name: string;
  slug: string;
  /** "owner/repo" when the project is linked to GitHub; helps the user pick a local path */
  githubRepo: string | null;
  defaultBranch: string | null;
}

/** PLQ-455 (D36): `RunnerJob.repo`, the repository part of a job the device needs to find its local path. */
export interface RunnerJobRepo {
  id: Id;
  projectId: Id;
  slug: string;
  name: string;
  /** "owner/repo" when the repository is on GitHub (helps the user pick a local path) */
  githubRepo: string | null;
  defaultBranch: string | null;
  /** the project's primary repository: the old per-project mapping (`projects[projectId]`) is its fallback */
  primary: boolean;
}

export interface RunnerJobMcp {
  /** absolute URL of the server's MCP endpoint, e.g. https://hive.example/mcp */
  url: string;
  /** run-scoped bearer token (`hive_run_…`), valid until `expiresAt` or the run finishes */
  token: string;
  expiresAt: IsoDate;
}

/** Prefix of run-scoped tokens accepted by `/mcp` (tools of one agent run, acting user's rights). */
export const RUN_TOKEN_PREFIX = 'hive_run_';

/**
 * File given to an agent run (from a chat message or a task). `url` is server-relative
 * (`/api/...`); device runners download it with their device token, the server runner reads the
 * stored file directly. Images are passed to Claude inline; other files are saved into the
 * workspace (`.hive/attachments/<runId>/<name>`) and listed in the prompt.
 */
export interface RunAttachment {
  id: Id;
  name: string;
  mimeType: string;
  size: number;
  url: string;
  sha256?: string | null;
}

/** A tool approval a runner asks for (ask-first; protocol v2 `run.approval`). */
export interface RunnerApprovalRequest {
  /** runner-side id, echoed in the decision */
  requestId: string;
  tool: string;
  input: unknown;
  /** short human readable summary (Polish) */
  title: string;
  detail?: string;
}

export interface RunnerApprovalDecision {
  decision: 'allow' | 'deny';
  message: string | null;
}

/** Events a runner reports for one execution. */
export interface RunnerSink {
  event(event: AgentRunEvent): void;
  /** PLQ-554: the OS sandbox the device's session got (`run.accepted.sandbox`; devices before PLQ-554 do not say) */
  isolation?(info: { sandbox: AgentRunSandbox }): void;
  /** `interrupted: restart` (PLQ-436): the runner's daemon restarted mid-turn; the run waits for "Continue" */
  done(result: Omit<AgentRunResult, 'runId'> & { providerSessionId?: string | null; interrupted?: 'restart' }): void;
  /** answer a tool approval the runner asks for (a sink without it = the runner auto-denies) */
  approval?(request: RunnerApprovalRequest): Promise<RunnerApprovalDecision>;
  /** highest event seq persisted for the run (v2; used to resume after a server restart) */
  progress?(seq: number): void;
  /** PLQ-572: the device's snapshot of the run's repository before the run (`run.snapshot`) */
  snapshot?(info: Omit<RunSnapshot, 't' | 'runId'>): void;
}

export interface RunnerExecution {
  steer(text: string): Promise<void>;
  interrupt(reason?: string): Promise<void>;
}

/**
 * A place that executes agent runs. The server runner and device runners implement it; the
 * agents module only talks to this interface.
 */
export interface Runner {
  readonly id: string;
  readonly kind: 'server' | 'device';
  isAvailable(): boolean;
  start(job: RunnerJob, sink: RunnerSink): Promise<RunnerExecution>;
}

// ---------------------------------------------------------------------------------------------
// Devices
// ---------------------------------------------------------------------------------------------

export interface Device {
  id: Id;
  orgId: Id;
  ownerId: Id;
  ownerName?: string | null;
  name: string;
  os: string;
  online: boolean;
  /** users the owner shared the device with */
  sharedWith: Id[];
  createdAt: IsoDate;
  lastSeenAt: IsoDate | null;
  revokedAt: IsoDate | null;
  /** runner version reported on connect */
  runnerVersion?: string | null;
  /** v2: may runs with runner `my-device` go here? (devices paired through a link: only after the owner confirms) */
  myDevice?: boolean;
  /**
   * External workspace integrations of this device, keyed by tool (PLQ-543, D12, D54); a missing
   * tool = off. Absent on servers older than PLQ-543 (they send only `herdr`).
   */
  integrations?: DeviceIntegrationSettings;
  /** herdr integration of this device (opt-in, docs/HIVE5-CORE.md §17); absent = off. Same as `integrations.herdr` */
  herdr?: DeviceHerdrSettings;
  /** PLQ-554 (D53): the owner's sandbox settings (on by default, extra paths); absent on older servers */
  sandbox?: DeviceSandboxSettings;
  /**
   * PLQ-554: what the device's runner reported on connect: the sandbox a run gets there with the
   * sandbox on. null = offline, or a runner older than PLQ-554 (no sandbox by default there).
   */
  sandboxStatus?: DeviceSandboxStatus | null;
  /**
   * PLQ-589: can the owner sign this device in to a provider from Hive5 (`provider_login`)?
   * null = offline (unknown); false = its hive5-core is older (update the device). Absent on older servers.
   */
  providerLogin?: boolean | null;
}

// ---------------------------------------------------------------------------------------------
// Device sandbox (PLQ-554, D53: on by default on desktop, extra paths added explicitly)
// ---------------------------------------------------------------------------------------------

export type DeviceSandboxKind = 'bwrap' | 'seatbelt' | 'none';

export interface DeviceSandboxStatus {
  kind: DeviceSandboxKind;
  /** why `kind` is `none` (bubblewrap missing, user namespaces blocked, Windows …), in English from the device */
  reason: string | null;
}

export const deviceSandboxStatusSchema = z.object({
  kind: z.enum(['bwrap', 'seatbelt', 'none']),
  reason: z.string().max(500).nullable().optional(),
});

/** One extra path the sandboxed agent may see: read-only or read-write. */
export interface DeviceSandboxPath {
  path: string;
  access: 'read' | 'write';
}

export interface DeviceSandboxSettings {
  /** D53: on by default; the owner may switch it off for the device */
  enabled: boolean;
  paths: DeviceSandboxPath[];
}

export const DEFAULT_DEVICE_SANDBOX: DeviceSandboxSettings = { enabled: true, paths: [] };
export const MAX_DEVICE_SANDBOX_PATHS = 32;

/** Why an extra sandbox path is refused (the web maps each code to a message). */
export type SandboxPathProblem = 'empty' | 'too_long' | 'control' | 'absolute' | 'root' | 'home' | 'dots';

/**
 * Checks one extra sandbox path as typed (the device checks again: existence, the state dir,
 * write access only inside its workspace roots). Absolute (`/data`) or in the device user's home
 * (`~/datasets`); never `/` or the whole home (it holds the device token), no `.` / `..` parts.
 */
export function sandboxPathProblem(raw: string): SandboxPathProblem | null {
  const path = normalizeSandboxPath(raw);
  if (!path) return 'empty';
  if (path.length > 1024) return 'too_long';
  // eslint-disable-next-line no-control-regex
  if (/[\u0000-\u001f\u007f]/.test(path)) return 'control';
  if (path === '~') return 'home';
  if (!path.startsWith('/') && !path.startsWith('~/')) return 'absolute';
  if (path === '/') return 'root';
  if (path.split('/').some((part) => part === '.' || part === '..')) return 'dots';
  return null;
}

/** Trimmed, without trailing slashes (`/` and `~` stay). */
export function normalizeSandboxPath(raw: string): string {
  const t = raw.trim();
  if (t === '/' || t === '~') return t;
  return t.replace(/\/+$/, '') || (t ? '/' : '');
}

/** Paths that hold keys or tokens: allowed, but the settings show a warning. */
export const SENSITIVE_SANDBOX_PATHS = ['~/.ssh', '~/.aws', '~/.gnupg', '~/.kube', '~/.docker', '~/.config/gcloud', '~/.azure', '~/Library/Keychains'] as const;

export function isSensitiveSandboxPath(raw: string): boolean {
  const path = normalizeSandboxPath(raw);
  return SENSITIVE_SANDBOX_PATHS.some((s) => path === s || path.startsWith(`${s}/`) || s.startsWith(`${path}/`));
}

export const deviceSandboxPathSchema = z
  .object({ path: z.string().max(1100), access: z.enum(['read', 'write']) })
  .transform((p) => ({ path: normalizeSandboxPath(p.path), access: p.access }))
  .refine((p) => sandboxPathProblem(p.path) === null, { message: 'Invalid sandbox path' });

export const deviceSandboxSettingsSchema = z
  .object({ enabled: z.boolean(), paths: z.array(deviceSandboxPathSchema).max(MAX_DEVICE_SANDBOX_PATHS) })
  .refine((s) => new Set(s.paths.map((p) => `${p.access}:${p.path}`)).size === s.paths.length, { message: 'Duplicate sandbox path' });

/** `RunnerJob.sandbox` from the stored settings. */
export function runnerJobSandbox(settings: DeviceSandboxSettings): RunnerJobSandbox {
  return {
    enabled: settings.enabled,
    readPaths: settings.paths.filter((p) => p.access === 'read').map((p) => p.path),
    writePaths: settings.paths.filter((p) => p.access === 'write').map((p) => p.path),
  };
}

/**
 * External workspace tools Hive5 integrates with (PLQ-543, D54): terminal workspace managers that
 * show Hive5 sessions (export) and whose agent sessions Hive5 shows read-only (import). Each one is
 * an experimental feature of its own, off by default (D46, D54). herdr, Orca since PLQ-544
 * (import; export and live view since PLQ-545) and Rex since PLQ-547 (an experiment: export,
 * import, preview and live view).
 */
export const EXTERNAL_WORKSPACE_SOURCES = ['herdr', 'orca', 'rex'] as const;
export type ExternalWorkspaceSource = (typeof EXTERNAL_WORKSPACE_SOURCES)[number];
export const externalWorkspaceSourceSchema = z.enum(EXTERNAL_WORKSPACE_SOURCES);

/**
 * One external workspace tool on a device:
 * `export` = Hive5 sessions on the device appear in the tool ("Show sessions in herdr"),
 * `import` = the tool's agent sessions appear in Hive5 ("Show sessions from herdr").
 */
export interface DeviceWorkspaceSettings {
  export: boolean;
  import: boolean;
}

export const deviceWorkspaceSettingsSchema = z.object({ export: z.boolean(), import: z.boolean() }) satisfies z.ZodType<DeviceWorkspaceSettings>;

/** herdr (https://herdr.dev, terminal workspace manager for coding agents) on a device */
export type DeviceHerdrSettings = DeviceWorkspaceSettings;
export const deviceHerdrSettingsSchema = deviceWorkspaceSettingsSchema;

/** Per-device integration switches keyed by tool (`runner_devices.integrations`); a missing tool = off. */
export type DeviceIntegrationSettings = Partial<Record<ExternalWorkspaceSource, DeviceWorkspaceSettings>>;

export const deviceIntegrationSettingsSchema = z.object({
  herdr: deviceWorkspaceSettingsSchema.optional(),
  /** PLQ-544, PLQ-545: Orca (https://github.com/stablyai/orca), both directions */
  orca: deviceWorkspaceSettingsSchema.optional(),
  /** PLQ-547: Rex (https://www.superlogical.com/rex), both directions */
  rex: deviceWorkspaceSettingsSchema.optional(),
}) satisfies z.ZodType<DeviceIntegrationSettings>;

// ---------------------------------------------------------------------------------------------
// Local sessions (agent sessions running outside Hive5 on a device, read-only)
// ---------------------------------------------------------------------------------------------

/** the tool's agent state (`done` = finished, not yet seen in the tool) */
export type LocalSessionStatus = 'idle' | 'working' | 'blocked' | 'done' | 'unknown';

/** An agent session the device found in an external workspace tool (reported by hive5-core, kept in server memory). */
export interface LocalSession {
  /**
   * `<source>:<workspace>:<pane id>`, unique per device (herdr: `herdr:<herdr session>:<pane id or
   * hc terminal address>`; Orca: `orca:local:<terminal handle>`; Rex: `rex:local:<block id>`)
   */
  id: string;
  /** the tool that runs the session (PLQ-543) */
  source: ExternalWorkspaceSource;
  /**
   * The tool's own instance the session lives in (herdr: its session, `hc` / `hc-<session>` for
   * herdr core (the Herdr app), `default` / a name for the herdr TUI; Orca: its host, `local`;
   * Rex: `local`, its own server).
   */
  workspace: string;
  /** @deprecated herdr only, the same as `workspace`; kept for clients and devices older than PLQ-543 */
  herdrSession?: string;
  paneId: string;
  workspaceId: string;
  tabId: string;
  /** agent the tool detected: claude, codex, pi … */
  agent: string | null;
  title: string | null;
  status: LocalSessionStatus;
  cwd: string | null;
  focused: boolean;
}

export const LOCAL_SESSION_STATUSES = ['idle', 'working', 'blocked', 'done', 'unknown'] as const satisfies readonly LocalSessionStatus[];

const nullableText = (max: number) =>
  z
    .string()
    .max(max * 4)
    .nullable()
    .transform((v) => (v === null ? null : v.slice(0, max)));

/**
 * A local session from a device. Devices older than PLQ-543 send only `herdrSession`, newer ones
 * send `workspace` (and `herdrSession` for herdr, for older servers): the result always has
 * `workspace`, and herdr sessions keep `herdrSession` for older clients.
 */
export const localSessionSchema = z
  .object({
    id: z.string().min(1).max(200),
    source: externalWorkspaceSourceSchema,
    workspace: z.string().min(1).max(64).optional(),
    herdrSession: z.string().min(1).max(64).optional(),
    paneId: z.string().min(1).max(64),
    workspaceId: z.string().max(64),
    tabId: z.string().max(64),
    agent: nullableText(80),
    title: nullableText(200),
    status: z.enum(LOCAL_SESSION_STATUSES).catch('unknown'),
    cwd: nullableText(1000),
    focused: z.boolean(),
  })
  .refine((s) => (s.workspace ?? s.herdrSession) !== undefined, { message: 'workspace is required', path: ['workspace'] })
  .transform(({ workspace, herdrSession, ...rest }): LocalSession => {
    const ws = workspace ?? herdrSession ?? '';
    return rest.source === 'herdr' ? { ...rest, workspace: ws, herdrSession: ws } : { ...rest, workspace: ws };
  });

/** Local sessions of one device and one tool, as the web UI gets them. */
export interface DeviceLocalSessions {
  /** the tool (PLQ-544; absent from servers older than that = herdr) */
  source?: ExternalWorkspaceSource;
  deviceId: Id;
  deviceName: string;
  online: boolean;
  /** the tool answered on the device */
  available: boolean;
  /** why the tool did not answer (text from the device) */
  error: string | null;
  sessions: LocalSession[];
  updatedAt: IsoDate | null;
  /** PLQ-470: the device relays a live view and typing (absent = an older server: preview only) */
  live?: boolean;
  /** the tool's version the device found (Orca, PLQ-544), null when unknown */
  version?: string | null;
  /** PLQ-544: the device is online but its hive5-core does not report this tool (update the app) */
  outdated?: boolean;
}

/** `GET /api/runners/local-sessions?source=` (PLQ-544): one tool's sessions; no `source` = herdr (older clients) */
export const localSessionsQuerySchema = z.object({ source: externalWorkspaceSourceSchema.default('herdr') });

/** `GET /api/runners/local-sessions/:id/screen` */
export const localSessionScreenQuerySchema = z.object({
  sessionId: z.string().min(1).max(200),
  lines: z.coerce.number().int().min(1).max(400).optional(),
  /** PLQ-544: the tool of the session; no `source` = herdr (older clients) */
  source: externalWorkspaceSourceSchema.default('herdr'),
});

export interface LocalSessionsResponse {
  devices: DeviceLocalSessions[];
}

export interface LocalSessionScreenResponse {
  text: string;
}

// ---------------------------------------------------------------------------------------------
// Live view of / typing into a herdr session (PLQ-470, D38, docs/HIVE5-CORE.md §17.8)
// ---------------------------------------------------------------------------------------------

/** `observe` only watches (the default); `control` sends what the person types to the pane */
export type LocalLiveMode = 'observe' | 'control';
export const LOCAL_LIVE_MODES = ['observe', 'control'] as const satisfies readonly LocalLiveMode[];
/** one input message (a paste included); the device enforces the same limit */
export const LOCAL_LIVE_MAX_INPUT = 16 * 1024;
/** how long a live view stays open without a keep-alive from the page */
export const LOCAL_LIVE_LEASE_MS = 60_000;

const liveSize = z.number().int().min(10).max(1000);

/** `POST /api/runners/local-sessions/:deviceId/live` */
export const localLiveAttachRequestSchema = z.object({
  sessionId: z.string().min(1).max(200),
  mode: z.enum(LOCAL_LIVE_MODES).default('observe'),
  cols: liveSize.default(120),
  rows: z.number().int().min(4).max(500).default(32),
  /**
   * `control` without resizing the pane: it keeps its size and the page scales the view to fit
   * (phones, D38). Otherwise herdr core takes the view's size and gets its own back afterwards.
   */
  keepSize: z.boolean().default(false),
});
export type LocalLiveAttachRequest = z.input<typeof localLiveAttachRequestSchema>;

/** `POST …/live/:attachId/input` */
export const localLiveInputRequestSchema = z.object({ data: z.string().min(1).max(LOCAL_LIVE_MAX_INPUT) });
/** `POST …/live/:attachId/resize` */
export const localLiveResizeRequestSchema = z.object({ cols: liveSize, rows: z.number().int().min(4).max(500) });

export interface LocalLiveAttachResponse {
  attachId: string;
  mode: LocalLiveMode;
  /** `core` = herdr core (the Herdr app, a live stream), `legacy` = a polled screen whose size the tool keeps (herdr TUI, Orca: PLQ-545) */
  flavor: 'core' | 'legacy';
  /** the pane's size when herdr says it (herdr core) */
  cols: number | null;
  rows: number | null;
  /** the view's size changes the pane (herdr core with control); otherwise it keeps herdr's size */
  resizable: boolean;
}

/** why a live view ended (`runner.local_live.detached`) */
export type LocalLiveEndReason = 'exited' | 'removed' | 'lost' | 'slow' | 'shutdown' | 'taken_over' | 'offline' | 'expired' | (string & {});

// ---------------------------------------------------------------------------------------------
// Claude Code CLI conversations on a device (PLQ-436, docs/HIVE5-CORE.md §18): read-only import
// ---------------------------------------------------------------------------------------------

/** Most conversations a device lists (newest first). */
export const CLAUDE_CLI_LIST_MAX = 200;
/** Most messages of one imported transcript (the latest are kept). */
export const CLAUDE_CLI_MESSAGES_MAX = 400;

export const CLAUDE_SESSION_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** A conversation `claude` (the CLI) keeps in `~/.claude/projects/<encoded cwd>/<id>.jsonl`. */
export const claudeCliSessionSchema = z.object({
  id: z.string().regex(CLAUDE_SESSION_ID_RE),
  title: nullableText(200),
  projectPath: nullableText(1000),
  gitBranch: nullableText(200),
  lastActivityAt: z.string().max(40).nullable(),
  messageCount: z.number().int().nonnegative(),
  /** `cli` = interactive Claude Code, `sdk-cli` = a script / another app */
  entrypoint: nullableText(40),
});
export type ClaudeCliSession = z.infer<typeof claudeCliSessionSchema>;

export const claudeCliMessageSchema = z.object({
  role: z.enum(['user', 'assistant']),
  text: z.string().max(80_000),
  at: z.string().max(40).nullable(),
});
export type ClaudeCliMessage = z.infer<typeof claudeCliMessageSchema>;

export const claudeCliTranscriptSchema = z.object({
  session: claudeCliSessionSchema,
  messages: z.array(claudeCliMessageSchema).max(CLAUDE_CLI_MESSAGES_MAX),
  truncated: z.boolean(),
});
export type ClaudeCliTranscript = z.infer<typeof claudeCliTranscriptSchema>;

/** `GET /api/runners/devices/:deviceId/claude-sessions` */
export const claudeCliSessionsResponseSchema = z.looseObject({ deviceId: z.string(), sessions: z.array(claudeCliSessionSchema).max(CLAUDE_CLI_LIST_MAX) });
export type ClaudeCliSessionsResponse = z.infer<typeof claudeCliSessionsResponseSchema>;

/** `POST /api/runners/devices/:deviceId/claude-sessions/:sessionId/import` */
export const importClaudeSessionBodySchema = z.object({
  /** the agent the conversation continues with (a new DM tab with it is created) */
  agentId: z.string().uuid(),
});

export const importClaudeSessionResponseSchema = z.looseObject({
  channelId: z.string(),
  conversationId: z.string(),
  /** messages copied into the tab */
  imported: z.number().int().nonnegative(),
  truncated: z.boolean(),
});
export type ImportClaudeSessionResponse = z.infer<typeof importClaudeSessionResponseSchema>;

export const registerDeviceBodySchema = z.object({
  name: z.string().trim().min(1, 'Enter a device name').max(80),
  os: z.string().trim().max(40).default(''),
});

export const shareDeviceBodySchema = z.object({ userId: z.string().uuid() });

/**
 * D60 (PLQ-573, d1): GET / PUT /api/runners/preferred-device: the person's preferred device in the
 * org. Runs without a device choice go there when it is online, else to any of their online
 * devices. null = no preference.
 */
export interface PreferredDeviceResponse {
  deviceId: Id | null;
}
export const preferredDeviceBodySchema = z.object({ deviceId: z.string().uuid().nullable() });

export const updateDeviceBodySchema = z.object({
  name: z.string().trim().min(1).max(80).optional(),
  myDevice: z.boolean().optional(),
  /** PLQ-543: the switches per tool; a tool given here wins over the older `herdr` field */
  integrations: deviceIntegrationSettingsSchema.optional(),
  /** the herdr switches (before PLQ-543; still accepted) */
  herdr: deviceHerdrSettingsSchema.optional(),
  /** PLQ-554 (D53): the sandbox switch and extra paths (owner only) */
  sandbox: deviceSandboxSettingsSchema.optional(),
});

export interface RegisterDeviceResponse {
  device: Device;
  /** shown once; the runner authenticates /ws/runner with it */
  token: string;
}

export interface DevicesResponse {
  devices: Device[];
}

// ---------------------------------------------------------------------------------------------
// Device pairing (headless `hive5-core pair` / one-click pairing from the desktop app)
// ---------------------------------------------------------------------------------------------

/**
 * Headless pairing (device-code flow):
 *   1. runner:  POST /api/runners/pairings {name, os}            (no auth, rate limited) → PairingStartResponse
 *   2. human:   opens `verificationUrl` (or types `userCode` in Settings → Devices) and approves:
 *               POST /api/runners/pairings/approve {userCode, name?} (session auth)    → { device }
 *   3. runner:  POST /api/runners/pairings/:pairingId/poll {pollToken} every `intervalSeconds`
 *               → PairingPollResponse (`approved` carries the device token exactly once)
 * The desktop app, which already has the user's session, skips this and calls
 * POST /api/runners/devices directly ("Connect this device": one click).
 */
export const pairingStartBodySchema = z.object({
  name: z.string().trim().min(1, 'Enter a device name').max(80),
  os: z.string().trim().max(40).default(''),
  runnerVersion: z.string().trim().max(40).optional(),
});
export type PairingStartBody = z.input<typeof pairingStartBodySchema>;

export interface PairingStartResponse {
  pairingId: Id;
  /** short code shown to the user, e.g. "KQ7M-4XPD" */
  userCode: string;
  /** page where a logged-in user approves the device (contains the code) */
  verificationUrl: string;
  /** secret only the runner knows; required to poll */
  pollToken: string;
  intervalSeconds: number;
  expiresAt: IsoDate;
}

export const PAIRING_USER_CODE_RE = /^[A-Z0-9]{4}-[A-Z0-9]{4}$/;

export const pairingApproveBodySchema = z.object({
  userCode: z.string().trim().toUpperCase().regex(PAIRING_USER_CODE_RE, 'Invalid pairing code'),
  /** rename the device while approving */
  name: z.string().trim().min(1).max(80).optional(),
  /** the owner confirms it is their own machine: `my-device` runs may go there */
  useAsMyDevice: z.boolean().optional(),
});

export const pairingPollBodySchema = z.object({ pollToken: z.string().min(16).max(200) });

export type PairingPollResponse = { status: 'pending'; expiresAt: IsoDate } | { status: 'approved'; device: Device; token: string } | { status: 'denied' } | { status: 'expired' };

/**
 * One-time runner pairing tokens (PLQ-506): non-interactive pairing of a headless machine (a VPS
 * installed with `runner.sh --token-file …`, Settings → Devices → "Add VPS" in PLQ-507).
 *   1. admin:   POST /api/runners/pairing-tokens {name?, ttlMinutes?, useAsMyDevice?} (session auth, org admin)
 *               → RunnerPairingTokenCreated (the token is shown once; only its HMAC is stored)
 *   2. runner:  POST /api/runners/pairing-tokens/redeem {name, os, runnerVersion?}
 *               with `Authorization: Bearer hive_rpt_…` (no session) → RegisterDeviceResponse
 * A token is single use, expires after `ttlMinutes` (default 15, max 60), has scope `runner` and
 * pairs a device owned by the admin who minted it, in that admin's org. Redeeming an unknown, used,
 * expired or revoked token answers 401 without saying which.
 * Also: GET /api/runners/pairing-tokens (recent tokens, no secrets), DELETE /api/runners/pairing-tokens/:id (revoke).
 */
export const RUNNER_PAIRING_TOKEN_PREFIX = 'hive_rpt_';
export const RUNNER_PAIRING_TOKEN_TTL_DEFAULT_MIN = 15;
export const RUNNER_PAIRING_TOKEN_TTL_MAX_MIN = 60;

export const createRunnerPairingTokenBodySchema = z.object({
  /** device name to use instead of the machine's host name */
  name: z.string().trim().min(1).max(80).optional(),
  ttlMinutes: z.number().int().min(1).max(RUNNER_PAIRING_TOKEN_TTL_MAX_MIN).default(RUNNER_PAIRING_TOKEN_TTL_DEFAULT_MIN),
  /** the paired device may receive `my-device` runs of its owner (default: only `device:<id>`) */
  useAsMyDevice: z.boolean().default(false),
});
export type CreateRunnerPairingTokenBody = z.input<typeof createRunnerPairingTokenBodySchema>;

export type RunnerPairingTokenStatus = 'active' | 'used' | 'expired' | 'revoked';

export interface RunnerPairingTokenInfo {
  id: Id;
  scope: 'runner';
  name: string | null;
  useAsMyDevice: boolean;
  createdBy: Id;
  createdAt: IsoDate;
  expiresAt: IsoDate;
  usedAt: IsoDate | null;
  deviceId: Id | null;
  status: RunnerPairingTokenStatus;
}

export interface RunnerPairingTokenCreated extends RunnerPairingTokenInfo {
  /** `hive_rpt_…`, shown once */
  token: string;
}

export interface RunnerPairingTokensResponse {
  tokens: RunnerPairingTokenInfo[];
}

/** redeem body: what the machine says about itself (same shape as a device-code pairing start) */
export const redeemRunnerPairingTokenBodySchema = pairingStartBodySchema;

/**
 * PLQ-590 (D64 2b, extends D48): the host runner `server.sh` sets up at install time, unpaired.
 * `server.sh` (root) generates a host secret (`hive_host_…`), keeps it only on the host (the
 * runner's state, mode 0600) and puts only its SHA-256 into the server's `.env`
 * (`HIVE_HOST_RUNNER_SECRET_HASH`). The runner presents it and waits as "this server's host, not
 * claimed"; it has no device and gets no runs.
 *   1. runner:  POST /api/runners/host/poll {name, os, runnerVersion?} with
 *               `Authorization: Bearer hive_host_…` (no session) every `intervalSeconds`
 *               → HostRunnerPollResponse; 401 unknown secret, 410 removed (the runner stops)
 *   2. admin:   GET /api/runners/host → HostRunnerInfo; POST /api/runners/host/claim (only the
 *               first admin, once, audited) mints a one-time pairing token (D48, `useAsMyDevice`)
 *               for the claimant; the runner's next poll receives it once and redeems it
 *               (`hive5-core pair --token-file -`), so the host becomes the claimant's own device.
 *               POST /api/runners/host/remove: the runner stops at its next poll (audited).
 */
export const HOST_RUNNER_SECRET_PREFIX = 'hive_host_';
/** how often the unclaimed host runner asks */
export const HOST_RUNNER_POLL_INTERVAL_S = 10;
/** the claim's pairing token: the runner picks it up within one poll interval */
export const HOST_RUNNER_CLAIM_TTL_MIN = 15;

export const hostRunnerPollBodySchema = pairingStartBodySchema;

export type HostRunnerPollResponse = { status: 'unclaimed'; intervalSeconds: number } | { status: 'claimed'; pairingToken: string };

/**
 * `none`: the installer set up no host runner (or the person is not in the server's first org);
 * `unclaimed`: waiting for the first admin; `connecting`: claimed, the runner has not paired yet;
 * `claimed`: a device of `claimedBy`; `removed`: an admin removed it, the runner stopped.
 */
export type HostRunnerState = 'none' | 'unclaimed' | 'connecting' | 'claimed' | 'removed';

export interface HostRunnerInfo {
  state: HostRunnerState;
  /** the runner asked within the last few poll intervals */
  online: boolean;
  /** what the runner says about itself (host name, OS, hive5-core version) */
  name: string | null;
  os: string | null;
  runnerVersion: string | null;
  lastSeenAt: IsoDate | null;
  /** the signed-in person may claim or remove it (the server's first admin) */
  canClaim: boolean;
  claimedBy: Id | null;
  claimedAt: IsoDate | null;
  /** the device it became, once the runner paired */
  deviceId: Id | null;
}

// ---------------------------------------------------------------------------------------------
// /ws/runner protocol
// ---------------------------------------------------------------------------------------------

/**
 * Protocol versions:
 *  1: run.start / run.steer / run.interrupt, run.event / run.done (v1 desktop runner).
 *  2: Hive5 Core runner (docs/HIVE5-CORE.md §8): per-run event `seq` + `run.ack`, reconnect with
 *      `activeRuns` and `run.resume`, tool approvals relayed to the server
 *      (`run.approval.request` → `run.approval.decision`), `run.rejected`, attachments and MCP in
 *      the job. A v2 server talks v1 to runners whose hello has no `protocol` (or `protocol: 1`).
 */
export const RUNNER_PROTOCOL_VERSION = 2;
export const RUNNER_PROTOCOL_MIN_VERSION = 1;

/** optional capabilities a runner announces in its hello (protocol ≥ 2) */
export const RUNNER_FEATURES = [
  'seq',
  'resume',
  'approvals',
  'steer',
  'attachments',
  'mcp',
  'terminal',
  'local_sessions',
  'claude_sessions',
  'local_sessions_live',
  'repo_paths',
  'local_sessions_orca',
  'egress_proxy',
  'local_sessions_rex',
  /** PLQ-545: live views of (and a person's typing into) Orca terminals (`local.attach` with an `orca:` id) */
  'local_sessions_orca_live',
  'sandbox_settings',
  'egress_mcp',
  /** PLQ-546 (D54): a person hands a task over to Orca and the server reads the result back (`orca.handoff`) */
  'orca_handoff',
  /** PLQ-571 (D60 f2): one short tool-less model turn on the device owner's login (`judge.start`) */
  'judge',
  /** PLQ-572 (D60 i1): result reviews of device runs: `run.snapshot` and `review.git` (device-review.ts) */
  'result_snapshots',
  /** PLQ-576 (D60): the device reports its own provider logins (`device.providers`); the server keeps none */
  'provider_status',
  /** PLQ-589 (D64 f1, 4a): the owner signs the device in to a provider from Hive5 (`provider.login.*`); credentials stay on the device */
  'provider_login',
  /** PLQ-617 (D67 c1): a parallel run's worktree stays for the resume window (`job.resumeWindowMs`, `job.continuesRunId`, `run.release`) */
  'resume_window',
  /** PLQ-595 (D11): a DM / group DM run's content on the device goes when its resume window ends (`job.privateConversation`) */
  'private_retention',
] as const;
export type RunnerFeature = (typeof RUNNER_FEATURES)[number];

/**
 * PLQ-571 (D60 f2, docs/HIVE5-CORE.md §10.7): bounds of a judge job (`judge.start`), the same on
 * the device (`crates/hive5-core/src/judge.rs`). Characters, not bytes.
 */
export const RUNNER_JUDGE_LIMITS = {
  systemChars: 32_000,
  promptChars: 200_000,
  outputChars: 100_000,
  minTimeoutMs: 1_000,
  maxTimeoutMs: 300_000,
} as const;

/** why a device did not answer a judge job (`judge.result.code`) */
export const RUNNER_JUDGE_ERROR_CODES = ['invalid', 'unsupported', 'busy', 'timeout', 'unavailable', 'failed'] as const;
export type RunnerJudgeErrorCode = (typeof RUNNER_JUDGE_ERROR_CODES)[number];

/** a judge job's outcome on one device (runners hub; `offline` / `outdated` / `cancelled` are the server's own) */
export type RunnerJudgeAnswer = { ok: true; text: string; model: string | null } | { ok: false; code: RunnerJudgeErrorCode | 'offline' | 'outdated' | 'cancelled'; error: string };

/** PLQ-571: a judge job for a person (`RunnersService.judge`); runs only on a device that person owns */
export interface RunnerJudgeInput {
  orgId: Id;
  /** the payer (D9): the device must be theirs */
  userId: Id;
  /** model id (the provider's cheapest, or absent = the CLI default) */
  model?: string | null;
  system: string;
  prompt: string;
  timeoutMs: number;
  signal?: AbortSignal;
}

/**
 * `no_device`: the person has no online device of their own; `outdated`: their online devices run
 * a hive5-core without judge jobs; `error`: the device tried and failed (`code` says why).
 */
export type RunnerJudgeOutcome =
  { ok: true; text: string; model: string | null; deviceId: Id } | { ok: false; reason: 'no_device' | 'outdated' | 'error'; code?: Extract<RunnerJudgeAnswer, { ok: false }>['code']; error?: string };

/** PLQ-576 (D60): one provider login as a device reports it (`device.providers`) */
export const deviceProviderReportSchema = z.object({
  /** provider slug (`claude`) */
  id: z.string().regex(/^[a-z0-9][a-z0-9-]{0,39}$/),
  /** null: the device could not tell (`error` says why) */
  loggedIn: z.boolean().nullable(),
  email: z.string().max(320).optional(),
  plan: z.string().max(80).optional(),
  error: z.string().max(500).optional(),
});
export type DeviceProviderReport = z.infer<typeof deviceProviderReportSchema>;

// ---------------------------------------------------------------------------------------------
// Provider login on a device, driven from Hive5 (PLQ-589, D64 f1 step 4a, D60; HIVE5-CORE.md §10.10)
// ---------------------------------------------------------------------------------------------

/** providers a device can sign in to from Hive5 */
export const DEVICE_PROVIDER_LOGIN_PROVIDERS = ['claude'] as const;
export type DeviceProviderLoginProvider = (typeof DEVICE_PROVIDER_LOGIN_PROVIDERS)[number];

/** bounds of a device login (the same on the device: `crates/hive5-core/src/provider_login.rs`) */
export const DEVICE_PROVIDER_LOGIN_LIMITS = {
  /** a started login stays valid this long */
  ttlMs: 10 * 60_000,
  /** the device has this long to hand out the sign-in URL */
  urlTimeoutMs: 30_000,
  /** after the code was typed, the CLI has this long to confirm */
  confirmTimeoutMs: 90_000,
  /** longest code accepted */
  codeChars: 2048,
} as const;

/** why a device login did not finish (`provider.login.done.code`); `offline` / `outdated` are the server's own */
export const DEVICE_PROVIDER_LOGIN_ERROR_CODES = [
  'invalid',
  'unsupported',
  'unavailable',
  'no_link',
  'not_waiting',
  'expired',
  'refused',
  'cancelled',
  'failed',
  'offline',
  'outdated',
  'timeout',
] as const;
export type DeviceProviderLoginErrorCode = (typeof DEVICE_PROVIDER_LOGIN_ERROR_CODES)[number];

/**
 * Hosts a sign-in URL from a device may point to. The device's answer is untrusted: the owner's
 * browser opens only an https URL of the provider's own sign-in pages (no credentials in it).
 */
export const DEVICE_PROVIDER_LOGIN_HOSTS: Record<DeviceProviderLoginProvider, readonly string[]> = {
  claude: ['claude.ai', 'claude.com', 'anthropic.com'],
};

/** Whether `raw` is a sign-in URL of `provider` the owner's browser may open (https, the provider's own domains, no credentials). */
export function isDeviceProviderLoginUrl(provider: DeviceProviderLoginProvider, raw: string): boolean {
  if (raw.length > 4000) return false;
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return false;
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.port) return false;
  const host = url.hostname.toLowerCase();
  return DEVICE_PROVIDER_LOGIN_HOSTS[provider].some((d) => host === d || host.endsWith(`.${d}`));
}

/**
 * What the person pasted from the provider's page: the code (`code#state`) with whitespace removed;
 * a pasted callback URL (`…?code=X&state=Y`) becomes `X#Y`. `null` when it cannot be a code.
 */
export function normalizeDeviceLoginCode(input: string): string | null {
  let value = input.trim();
  if (/^https?:\/\//i.test(value)) {
    try {
      const url = new URL(value);
      const code = url.searchParams.get('code');
      const state = url.searchParams.get('state');
      if (code) value = state ? `${code}#${state}` : code;
    } catch {
      // not a URL after all: checked as a code below
    }
  }
  value = value.replace(/\s+/g, '');
  if (!value || [...value].length > DEVICE_PROVIDER_LOGIN_LIMITS.codeChars) return null;
  for (const ch of value) {
    const c = ch.charCodeAt(0);
    if (c < 0x20 || c === 0x7f) return null;
  }
  return value;
}

export const deviceProviderLoginStartBodySchema = z.object({ provider: z.enum(DEVICE_PROVIDER_LOGIN_PROVIDERS).default('claude') });
export const deviceProviderLoginCompleteBodySchema = z.object({ code: z.string().min(1).max(4000) });

/** `POST /api/runners/devices/:id/provider-login`: open the URL, sign in, paste the code shown there */
export interface DeviceProviderLoginStartResponse {
  loginId: string;
  provider: DeviceProviderLoginProvider;
  /** the provider's sign-in page (https, its own domain) */
  url: string;
  expiresAt: IsoDate;
}

/** `POST /api/runners/devices/:id/provider-login/:loginId/complete` */
export interface DeviceProviderLoginCompleteResponse {
  ok: true;
}

/** How long the server keeps a device run alive after the device disconnected (it may resume). */
export const RUNNER_RESUME_GRACE_MS = 120_000;

/** server → device */
export type RunnerServerMessage =
  | {
      t: 'hello';
      deviceId: Id;
      protocol: number;
      /** v2: features the server supports (intersection decides what is used) */
      features?: RunnerFeature[];
      /** PLQ-421: the server's REST/WS contract revision and capabilities (informational for the runner) */
      contractRevision?: number;
      capabilities?: string[];
    }
  | { t: 'run.start'; job: RunnerJob }
  | { t: 'run.steer'; runId: Id; text: string }
  | { t: 'run.interrupt'; runId: Id; reason?: string }
  /** feature `resume_window` (PLQ-617): "End": the ended run's resume window ends now (its kept worktree is saved on its ref and removed) */
  | { t: 'run.release'; runId: Id }
  /** v2: the user decided a tool approval the runner asked for */
  | { t: 'run.approval.decision'; runId: Id; requestId: string; decision: 'allow' | 'deny'; message?: string }
  /** v2: events up to and including `seq` are persisted; the runner may drop them from its outbox */
  | { t: 'run.ack'; runId: Id; seq: number }
  /**
   * v2: answer to `activeRuns` in the device hello. `resume` = keep going and (re)send events after
   * `lastSeq`; `abandon` = the server gave up on the run (grace expired / cancelled): stop it.
   */
  | { t: 'run.resume'; runId: Id; action: 'resume' | 'abandon'; lastSeq: number }
  /**
   * feature `local_sessions`: the device's opt-ins (sent after the hello and on every change).
   * `integrations` has every tool (PLQ-543); `herdr` repeats `integrations.herdr` for devices older than PLQ-543.
   */
  | { t: 'device.settings'; herdr: DeviceHerdrSettings; integrations: Required<DeviceIntegrationSettings> }
  /** feature `local_sessions`: recent text of a local session; answered with `local.read.result` */
  | { t: 'local.read'; requestId: string; sessionId: string; lines?: number }
  /** feature `local_sessions_live` (PLQ-470): open a live view of a herdr session; answered with `local.attach.result` */
  | { t: 'local.attach'; attachId: string; sessionId: string; mode: LocalLiveMode; cols: number; rows: number; keepSize?: boolean }
  /** feature `local_sessions_live`: what the person typed (control views only) */
  | { t: 'local.input'; attachId: string; data: string }
  | { t: 'local.resize'; attachId: string; cols: number; rows: number }
  | { t: 'local.detach'; attachId: string }
  /** feature `claude_sessions`: the device's Claude Code conversations (asked when the person opens the import) */
  | { t: 'claude.list'; requestId: string; limit?: number }
  /** feature `claude_sessions`: one conversation's transcript (asked when the person imports it) */
  | { t: 'claude.read'; requestId: string; sessionId: string }
  /**
   * feature `orca_handoff` (PLQ-546, D54): Orca's repositories and agents (`options`), a task handed
   * over by a person (`create`), the handed-off agent's state and, once done, transcript (`status`);
   * answered with `orca.handoff.result`
   */
  | { t: 'orca.handoff'; requestId: string; op: 'options' }
  | { t: 'orca.handoff'; requestId: string; op: 'create'; repoId: string; name: string; agent: string; prompt: string; linearIssue?: string }
  | { t: 'orca.handoff'; requestId: string; op: 'status'; worktreeId: string; paneKey?: string }
  /**
   * feature `judge` (PLQ-571, D60 f2): one short tool-less model turn on the device owner's own
   * provider login (no workspace, no tools, bounds in `RUNNER_JUDGE_LIMITS`); answered with `judge.result`
   */
  | { t: 'judge.start'; requestId: string; provider: 'claude'; model?: string; system: string; prompt: string; timeoutMs: number }
  /**
   * feature `provider_login` (PLQ-589, D64 f1 4a): the owner signs the device in to a provider.
   * `start` runs the CLI's login in a PTY on the device (answered with `provider.login.url`, or
   * `provider.login.done` when it cannot); `complete` types the code the owner pasted; `cancel`
   * stops it. Every started login ends with one `provider.login.done`.
   */
  | { t: 'provider.login.start'; loginId: string; provider: DeviceProviderLoginProvider }
  | { t: 'provider.login.complete'; loginId: string; code: string }
  | { t: 'provider.login.cancel'; loginId: string }
  /** feature `result_snapshots` (PLQ-572): a git operation of a result review in a mapped repository; answered with `review.git.result` */
  | ({ t: 'review.git'; requestId: string } & DeviceReviewRequest)
  | { t: 'pong'; id?: string }
  | { t: 'error'; code: string; message: string };

const runStatusSchema = z.enum(['queued', 'running', 'blocked', 'waiting_for_runner', 'succeeded', 'failed', 'cancelled']) satisfies z.ZodType<RunStatus>;

const usageSchema = z.object({
  inputTokens: z.number().nonnegative(),
  outputTokens: z.number().nonnegative(),
  cacheReadTokens: z.number().nonnegative().optional(),
  cacheWriteTokens: z.number().nonnegative().optional(),
  costUsd: z.number().nonnegative().optional(),
});

export const runnerActiveRunSchema = z.object({
  runId: z.string().uuid(),
  /** last event seq the runner produced for the run */
  lastSeq: z.number().int().nonnegative(),
  /** the run already finished on the device; `run.done` follows from the outbox */
  finished: z.boolean().default(false),
});
export type RunnerActiveRun = z.infer<typeof runnerActiveRunSchema>;

/** device → server (events are validated loosely: same AgentRunEvent union as the server runner) */
export const runnerClientMessageSchema = z.discriminatedUnion('t', [
  z.object({
    t: z.literal('hello'),
    runnerVersion: z.string().max(40).optional(),
    os: z.string().max(40).optional(),
    // v2
    protocol: z.number().int().min(1).max(100).optional(),
    features: z.array(z.string().max(40)).max(40).optional(),
    /** runs still alive (or finished but not yet reported) on the device after a reconnect */
    activeRuns: z.array(runnerActiveRunSchema).max(200).optional(),
    maxConcurrentRuns: z.number().int().min(1).max(64).optional(),
    /** PLQ-554 (feature `sandbox_settings`): the sandbox a run gets on the device with the sandbox on */
    sandbox: deviceSandboxStatusSchema.optional(),
  }),
  z.object({ t: z.literal('ping'), id: z.string().max(40).optional() }),
  /** `sandbox` (PLQ-554): what the run's session got; tolerant of values a newer device may add */
  z.object({ t: z.literal('run.accepted'), runId: z.string().uuid(), sandbox: z.string().max(40).optional() }),
  /** v2: the runner cannot execute the job (no project mapping, busy, unsupported provider …) */
  z.object({
    t: z.literal('run.rejected'),
    runId: z.string().uuid(),
    code: z.enum(['no_project_mapping', 'busy', 'unsupported', 'duplicate', 'invalid_job', 'internal']),
    message: z.string().max(2000),
  }),
  z.object({
    t: z.literal('run.event'),
    runId: z.string().uuid(),
    event: z.object({ type: z.string().min(1).max(40) }).passthrough(),
    /** v2: per-run sequence number (1, 2, …); the server ignores seq ≤ the last one it stored */
    seq: z.number().int().positive().optional(),
  }),
  /** v2: ask-first tool use waiting for a human: the server creates an AgentApproval and blocks the run */
  z.object({
    t: z.literal('run.approval.request'),
    runId: z.string().uuid(),
    requestId: z.string().min(1).max(100),
    tool: z.string().min(1).max(200),
    input: z.unknown(),
    title: z.string().min(1).max(500),
    detail: z.string().max(20_000).optional(),
    seq: z.number().int().positive().optional(),
  }),
  z.object({
    t: z.literal('run.done'),
    runId: z.string().uuid(),
    status: runStatusSchema,
    result: z.string().max(1_000_000).nullable().default(null),
    error: z.string().max(20_000).nullable().default(null),
    providerSessionId: z.string().max(200).nullable().optional(),
    // v2
    usage: usageSchema.nullable().optional(),
    seq: z.number().int().positive().optional(),
    /** PLQ-436: the device's hive5-core restarted mid-turn; the run waits for "Continue" */
    reason: z.enum(['restart']).optional(),
  }),
  /** feature `local_sessions`: one tool's sessions on the device (full snapshot, replaces the previous one) */
  z.object({
    t: z.literal('local.sessions'),
    source: externalWorkspaceSourceSchema,
    available: z.boolean(),
    sessions: z.array(localSessionSchema).max(200),
    error: z.string().max(2000).nullable().optional(),
    /** PLQ-544: the tool's version (Orca) */
    version: z.string().max(64).nullable().optional(),
  }),
  z.object({
    t: z.literal('local.read.result'),
    requestId: z.string().min(1).max(100),
    text: z.string().max(1_000_000).optional(),
    error: z.string().max(2000).optional(),
  }),
  /** feature `local_sessions_live` (PLQ-470): the view is open (`flavor` …) or could not be (`error`) */
  z.object({
    t: z.literal('local.attach.result'),
    attachId: z.string().min(1).max(100),
    flavor: z.enum(['core', 'legacy']).optional(),
    cols: z.number().int().min(1).max(10_000).nullable().optional(),
    rows: z.number().int().min(1).max(10_000).nullable().optional(),
    resizable: z.boolean().optional(),
    error: z.string().max(2000).optional(),
    reason: z.string().max(64).optional(),
  }),
  /** terminal bytes for the view (≤ 64 KiB per message) */
  z.object({ t: z.literal('local.output'), attachId: z.string().min(1).max(100), seq: z.number().int().positive(), dataBase64: z.string().max(100_000) }),
  z.object({ t: z.literal('local.resized'), attachId: z.string().min(1).max(100), cols: z.number().int().min(1).max(10_000), rows: z.number().int().min(1).max(10_000) }),
  z.object({ t: z.literal('local.detached'), attachId: z.string().min(1).max(100), reason: z.string().max(40) }),
  z.object({ t: z.literal('local.input.rejected'), attachId: z.string().min(1).max(100), error: z.string().max(2000), reason: z.string().max(64).optional() }),
  z.object({
    t: z.literal('claude.list.result'),
    requestId: z.string().min(1).max(100),
    sessions: z.array(claudeCliSessionSchema).max(CLAUDE_CLI_LIST_MAX).optional(),
    error: z.string().max(2000).optional(),
  }),
  /** feature `orca_handoff`: the answer to `orca.handoff` (`result` is checked per `op` by the server) */
  z.object({
    t: z.literal('orca.handoff.result'),
    requestId: z.string().min(1).max(100),
    result: z.unknown().optional(),
    error: z.string().max(2000).optional(),
  }),
  /** feature `result_snapshots` (PLQ-572): the start snapshot of a run, right after `run.accepted` */
  runSnapshotSchema,
  /** feature `result_snapshots`: the answer to `review.git` (`result` is checked per `op` by the server) */
  z.object({
    t: z.literal('review.git.result'),
    requestId: z.string().min(1).max(100),
    result: z.unknown().optional(),
    error: z.string().max(2000).optional(),
  }),
  z.object({
    t: z.literal('claude.read.result'),
    requestId: z.string().min(1).max(100),
    transcript: claudeCliTranscriptSchema.optional(),
    error: z.string().max(2000).optional(),
  }),
  /** feature `judge` (PLQ-571): the answer of `judge.start` (`text`), or why there is none (`code`, `error`) */
  z.object({
    t: z.literal('judge.result'),
    requestId: z.string().min(1).max(100),
    /** UTF-16 units: a character outside the BMP counts twice */
    text: z
      .string()
      .max(RUNNER_JUDGE_LIMITS.outputChars * 2)
      .optional(),
    model: z.string().max(200).nullable().optional(),
    truncated: z.boolean().optional(),
    durationMs: z.number().int().nonnegative().optional(),
    /** tolerant of codes a newer device may add (an unknown one counts as `failed`) */
    code: z.string().max(40).optional(),
    error: z.string().max(2000).optional(),
  }),
  /**
   * feature `provider_status` (PLQ-576, D60): the device's own provider logins (after the hello and
   * every 15 minutes while connected, docs/HIVE5-CORE.md §10.9). Untrusted: it only says whether the person can run on this
   * device; it never grants anything.
   */
  z.object({
    t: z.literal('device.providers'),
    providers: z.array(deviceProviderReportSchema).max(10),
  }),
  /** feature `provider_login` (PLQ-589): the provider's sign-in URL for the owner's browser (checked by the server, never logged) */
  z.object({
    t: z.literal('provider.login.url'),
    loginId: z.string().min(1).max(100),
    url: z.string().min(1).max(4000),
    expiresAt: z.string().max(40),
  }),
  /** feature `provider_login`: how a login ended (`ok`), or why it did not (`code`, `error`; an unknown code counts as `failed`) */
  z.object({
    t: z.literal('provider.login.done'),
    loginId: z.string().min(1).max(100),
    ok: z.boolean(),
    code: z.string().max(40).optional(),
    error: z.string().max(2000).optional(),
  }),
]);
export type RunnerClientMessage = z.infer<typeof runnerClientMessageSchema>;

export const DEVICE_TOKEN_PREFIX = 'hive_dev_';

/** A device run the server process does not know (it restarted while the device kept working). */
export interface RunnerOrphan {
  deviceId: Id;
  runId: Id;
  /** last event seq the device has for the run */
  lastSeq: number;
  /** the device already finished the run (only the final result is missing) */
  finished: boolean;
}

export interface RunnerOrphanAdoption {
  sink: RunnerSink;
  /** last seq already persisted; the device resends everything after it */
  lastSeq: number;
  attach(execution: RunnerExecution): void;
  /** approvals the device was waiting for before the restart; asked again */
  approvals?: RunnerApprovalRequest[];
}

export type RunnerOrphanHandler = (orphan: RunnerOrphan) => Promise<RunnerOrphanAdoption | null>;
