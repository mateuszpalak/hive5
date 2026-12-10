import type { RunGuardSpec } from './agents-v3.ts';
import { z } from 'zod';
import type { AgentPermissionMode, AgentRunEvent, Id, IsoDate, RunStatus } from './domain.ts';
import type { EgressNetworkPolicy } from './egress.ts';
import { runSnapshotSchema, type DeviceReviewRequest, type RunSnapshot } from './device-review.ts';
import type { AgentRunSandbox } from './modules.ts';
import type { AgentRunResult } from './services.ts';

export type RunnerTarget = 'server' | 'my-device' | `device:${string}`;

export const RUNNER_TARGET_RE = /^(server|my-device|device:[A-Za-z0-9_-]{1,80})$/;

export function parseRunnerTarget(value: string | null | undefined): { kind: 'server' } | { kind: 'my-device' } | { kind: 'device'; deviceId: string } | null {
  const v = (value ?? 'server').trim() || 'server';
  if (!RUNNER_TARGET_RE.test(v)) return null;
  if (v === 'server') return { kind: 'server' };
  if (v === 'my-device') return { kind: 'my-device' };
  return { kind: 'device', deviceId: v.slice('device:'.length) };
}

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
  resumeSessionId: string | null;
  project?: RunnerJobProject | null;
  repo?: RunnerJobRepo | null;
  workspace?: 'task_worktree' | 'none';
  mcp?: RunnerJobMcp | null;
  attachments?: RunAttachment[];
  maxTurns?: number | null;
  systemPromptMode?: 'append' | 'replace';
  idempotencyKey?: string | null;
  recoveryPrompt?: string | null;
  guards?: RunGuardSpec | null;
  cwdSource?: 'project' | 'claude_session';
  network?: EgressNetworkPolicy | null;
  sandbox?: RunnerJobSandbox | null;
  resumeWindowMs?: number | null;
  continuesRunId?: Id | null;
  privateConversation?: { channelId: Id } | null;
}

export interface RunnerJobSandbox {
  enabled: boolean;
  readPaths: string[];
  writePaths: string[];
}

export interface RunnerJobProject {
  id: Id;
  name: string;
  slug: string;
  githubRepo: string | null;
  defaultBranch: string | null;
}

export interface RunnerJobRepo {
  id: Id;
  projectId: Id;
  slug: string;
  name: string;
  githubRepo: string | null;
  defaultBranch: string | null;
  primary: boolean;
}

export interface RunnerJobMcp {
  url: string;
  token: string;
  expiresAt: IsoDate;
}

export const RUN_TOKEN_PREFIX = 'hive_run_';

export interface RunAttachment {
  id: Id;
  name: string;
  mimeType: string;
  size: number;
  url: string;
  sha256?: string | null;
}

export interface RunnerApprovalRequest {
  requestId: string;
  tool: string;
  input: unknown;
  title: string;
  detail?: string;
}

export interface RunnerApprovalDecision {
  decision: 'allow' | 'deny';
  message: string | null;
}

export interface RunnerSink {
  event(event: AgentRunEvent): void;
  isolation?(info: { sandbox: AgentRunSandbox }): void;
  done(result: Omit<AgentRunResult, 'runId'> & { providerSessionId?: string | null; interrupted?: 'restart' }): void;
  approval?(request: RunnerApprovalRequest): Promise<RunnerApprovalDecision>;
  progress?(seq: number): void;
  snapshot?(info: Omit<RunSnapshot, 't' | 'runId'>): void;
}

export interface RunnerExecution {
  steer(text: string): Promise<void>;
  interrupt(reason?: string): Promise<void>;
}

export interface Runner {
  readonly id: string;
  readonly kind: 'server' | 'device';
  isAvailable(): boolean;
  start(job: RunnerJob, sink: RunnerSink): Promise<RunnerExecution>;
}

export interface Device {
  id: Id;
  orgId: Id;
  ownerId: Id;
  ownerName?: string | null;
  name: string;
  os: string;
  online: boolean;
  sharedWith: Id[];
  createdAt: IsoDate;
  lastSeenAt: IsoDate | null;
  revokedAt: IsoDate | null;
  runnerVersion?: string | null;
  myDevice?: boolean;
  integrations?: DeviceIntegrationSettings;
  herdr?: DeviceHerdrSettings;
  sandbox?: DeviceSandboxSettings;
  sandboxStatus?: DeviceSandboxStatus | null;
  providerLogin?: boolean | null;
}

export type DeviceSandboxKind = 'bwrap' | 'seatbelt' | 'none';

export interface DeviceSandboxStatus {
  kind: DeviceSandboxKind;
  reason: string | null;
}

export const deviceSandboxStatusSchema = z.object({
  kind: z.enum(['bwrap', 'seatbelt', 'none']),
  reason: z.string().max(500).nullable().optional(),
});

export interface DeviceSandboxPath {
  path: string;
  access: 'read' | 'write';
}

export interface DeviceSandboxSettings {
  enabled: boolean;
  paths: DeviceSandboxPath[];
}

export const DEFAULT_DEVICE_SANDBOX: DeviceSandboxSettings = { enabled: true, paths: [] };
export const MAX_DEVICE_SANDBOX_PATHS = 32;

export type SandboxPathProblem = 'empty' | 'too_long' | 'control' | 'absolute' | 'root' | 'home' | 'dots';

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

export function normalizeSandboxPath(raw: string): string {
  const t = raw.trim();
  if (t === '/' || t === '~') return t;
  return t.replace(/\/+$/, '') || (t ? '/' : '');
}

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

export function runnerJobSandbox(settings: DeviceSandboxSettings): RunnerJobSandbox {
  return {
    enabled: settings.enabled,
    readPaths: settings.paths.filter((p) => p.access === 'read').map((p) => p.path),
    writePaths: settings.paths.filter((p) => p.access === 'write').map((p) => p.path),
  };
}

export const EXTERNAL_WORKSPACE_SOURCES = ['herdr', 'orca', 'rex'] as const;
export type ExternalWorkspaceSource = (typeof EXTERNAL_WORKSPACE_SOURCES)[number];
export const externalWorkspaceSourceSchema = z.enum(EXTERNAL_WORKSPACE_SOURCES);

export interface DeviceWorkspaceSettings {
  export: boolean;
  import: boolean;
}

export const deviceWorkspaceSettingsSchema = z.object({ export: z.boolean(), import: z.boolean() }) satisfies z.ZodType<DeviceWorkspaceSettings>;

export type DeviceHerdrSettings = DeviceWorkspaceSettings;
export const deviceHerdrSettingsSchema = deviceWorkspaceSettingsSchema;

export type DeviceIntegrationSettings = Partial<Record<ExternalWorkspaceSource, DeviceWorkspaceSettings>>;

export const deviceIntegrationSettingsSchema = z.object({
  herdr: deviceWorkspaceSettingsSchema.optional(),
  orca: deviceWorkspaceSettingsSchema.optional(),
  rex: deviceWorkspaceSettingsSchema.optional(),
}) satisfies z.ZodType<DeviceIntegrationSettings>;

export type LocalSessionStatus = 'idle' | 'working' | 'blocked' | 'done' | 'unknown';

export interface LocalSession {
  id: string;
  source: ExternalWorkspaceSource;
  workspace: string;
  herdrSession?: string;
  paneId: string;
  workspaceId: string;
  tabId: string;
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

export interface DeviceLocalSessions {
  source?: ExternalWorkspaceSource;
  deviceId: Id;
  deviceName: string;
  online: boolean;
  available: boolean;
  error: string | null;
  sessions: LocalSession[];
  updatedAt: IsoDate | null;
  live?: boolean;
  version?: string | null;
  outdated?: boolean;
}

export const localSessionsQuerySchema = z.object({ source: externalWorkspaceSourceSchema.default('herdr') });

export const localSessionScreenQuerySchema = z.object({
  sessionId: z.string().min(1).max(200),
  lines: z.coerce.number().int().min(1).max(400).optional(),
  source: externalWorkspaceSourceSchema.default('herdr'),
});

export interface LocalSessionsResponse {
  devices: DeviceLocalSessions[];
}

export const localSessionScreenResponseSchema = z.looseObject({ text: z.string() });
export type LocalSessionScreenResponse = z.infer<typeof localSessionScreenResponseSchema>;

export type LocalLiveMode = 'observe' | 'control';
export const LOCAL_LIVE_MODES = ['observe', 'control'] as const satisfies readonly LocalLiveMode[];
export const LOCAL_LIVE_MAX_INPUT = 16 * 1024;
export const LOCAL_LIVE_LEASE_MS = 60_000;

const liveSize = z.number().int().min(10).max(1000);

export const localLiveAttachRequestSchema = z.object({
  sessionId: z.string().min(1).max(200),
  mode: z.enum(LOCAL_LIVE_MODES).default('observe'),
  cols: liveSize.default(120),
  rows: z.number().int().min(4).max(500).default(32),
  keepSize: z.boolean().default(false),
});
export type LocalLiveAttachRequest = z.input<typeof localLiveAttachRequestSchema>;

export const localLiveInputRequestSchema = z.object({ data: z.string().min(1).max(LOCAL_LIVE_MAX_INPUT) });
export const localLiveResizeRequestSchema = z.object({ cols: liveSize, rows: z.number().int().min(4).max(500) });

export interface LocalLiveAttachResponse {
  attachId: string;
  mode: LocalLiveMode;
  flavor: 'core' | 'legacy';
  cols: number | null;
  rows: number | null;
  resizable: boolean;
}

export type LocalLiveEndReason = 'exited' | 'removed' | 'lost' | 'slow' | 'shutdown' | 'taken_over' | 'offline' | 'expired' | (string & {});

export const CLAUDE_CLI_LIST_MAX = 200;
export const CLAUDE_CLI_MESSAGES_MAX = 400;

export const CLAUDE_SESSION_ID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const claudeCliSessionSchema = z.object({
  id: z.string().regex(CLAUDE_SESSION_ID_RE),
  title: nullableText(200),
  projectPath: nullableText(1000),
  gitBranch: nullableText(200),
  lastActivityAt: z.string().max(40).nullable(),
  messageCount: z.number().int().nonnegative(),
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

export const claudeCliSessionsResponseSchema = z.looseObject({ deviceId: z.string(), sessions: z.array(claudeCliSessionSchema).max(CLAUDE_CLI_LIST_MAX) });
export type ClaudeCliSessionsResponse = z.infer<typeof claudeCliSessionsResponseSchema>;

export const importClaudeSessionBodySchema = z.object({
  agentId: z.string().uuid(),
});

export const importClaudeSessionResponseSchema = z.looseObject({
  channelId: z.string(),
  conversationId: z.string(),
  imported: z.number().int().nonnegative(),
  truncated: z.boolean(),
});
export type ImportClaudeSessionResponse = z.infer<typeof importClaudeSessionResponseSchema>;

export const registerDeviceBodySchema = z.object({
  name: z.string().trim().min(1, 'Enter a device name').max(80),
  os: z.string().trim().max(40).default(''),
});

export const shareDeviceBodySchema = z.object({ userId: z.string().uuid() });

export interface PreferredDeviceResponse {
  deviceId: Id | null;
}
export const preferredDeviceBodySchema = z.object({ deviceId: z.string().uuid().nullable() });

export const updateDeviceBodySchema = z.object({
  name: z.string().trim().min(1).max(80).optional(),
  myDevice: z.boolean().optional(),
  integrations: deviceIntegrationSettingsSchema.optional(),
  herdr: deviceHerdrSettingsSchema.optional(),
  sandbox: deviceSandboxSettingsSchema.optional(),
});

export interface RegisterDeviceResponse {
  device: Device;
  token: string;
}

export interface DevicesResponse {
  devices: Device[];
}

export const pairingStartBodySchema = z.object({
  name: z.string().trim().min(1, 'Enter a device name').max(80),
  os: z.string().trim().max(40).default(''),
  runnerVersion: z.string().trim().max(40).optional(),
});
export type PairingStartBody = z.input<typeof pairingStartBodySchema>;

export interface PairingStartResponse {
  pairingId: Id;
  userCode: string;
  verificationUrl: string;
  pollToken: string;
  intervalSeconds: number;
  expiresAt: IsoDate;
}

export const PAIRING_USER_CODE_RE = /^[A-Z0-9]{4}-[A-Z0-9]{4}$/;

export const pairingApproveBodySchema = z.object({
  userCode: z.string().trim().toUpperCase().regex(PAIRING_USER_CODE_RE, 'Invalid pairing code'),
  name: z.string().trim().min(1).max(80).optional(),
  useAsMyDevice: z.boolean().optional(),
});

export const pairingPollBodySchema = z.object({ pollToken: z.string().min(16).max(200) });

export type PairingPollResponse = { status: 'pending'; expiresAt: IsoDate } | { status: 'approved'; device: Device; token: string } | { status: 'denied' } | { status: 'expired' };

export const RUNNER_PAIRING_TOKEN_PREFIX = 'hive_rpt_';
export const RUNNER_PAIRING_TOKEN_TTL_DEFAULT_MIN = 15;
export const RUNNER_PAIRING_TOKEN_TTL_MAX_MIN = 60;

export const createRunnerPairingTokenBodySchema = z.object({
  name: z.string().trim().min(1).max(80).optional(),
  ttlMinutes: z.number().int().min(1).max(RUNNER_PAIRING_TOKEN_TTL_MAX_MIN).default(RUNNER_PAIRING_TOKEN_TTL_DEFAULT_MIN),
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
  token: string;
}

export interface RunnerPairingTokensResponse {
  tokens: RunnerPairingTokenInfo[];
}

export const redeemRunnerPairingTokenBodySchema = pairingStartBodySchema;

export const HOST_RUNNER_SECRET_PREFIX = 'hive_host_';
export const HOST_RUNNER_POLL_INTERVAL_S = 10;
export const HOST_RUNNER_CLAIM_TTL_MIN = 15;

export const hostRunnerPollBodySchema = pairingStartBodySchema;

export type HostRunnerPollResponse = { status: 'unclaimed'; intervalSeconds: number } | { status: 'claimed'; pairingToken: string };

export type HostRunnerState = 'none' | 'unclaimed' | 'connecting' | 'claimed' | 'removed';

export interface HostRunnerInfo {
  state: HostRunnerState;
  online: boolean;
  name: string | null;
  os: string | null;
  runnerVersion: string | null;
  lastSeenAt: IsoDate | null;
  canClaim: boolean;
  claimedBy: Id | null;
  claimedAt: IsoDate | null;
  deviceId: Id | null;
}

export const RUNNER_PROTOCOL_VERSION = 2;
export const RUNNER_PROTOCOL_MIN_VERSION = 1;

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
  'local_sessions_orca_live',
  'sandbox_settings',
  'egress_mcp',
  'orca_handoff',
  'judge',
  'result_snapshots',
  'provider_status',
  'provider_login',
  'resume_window',
  'private_retention',
] as const;
export type RunnerFeature = (typeof RUNNER_FEATURES)[number];

export const RUNNER_JUDGE_LIMITS = {
  systemChars: 32_000,
  promptChars: 200_000,
  outputChars: 100_000,
  minTimeoutMs: 1_000,
  maxTimeoutMs: 300_000,
} as const;

export const RUNNER_JUDGE_ERROR_CODES = ['invalid', 'unsupported', 'busy', 'timeout', 'unavailable', 'failed'] as const;
export type RunnerJudgeErrorCode = (typeof RUNNER_JUDGE_ERROR_CODES)[number];

export type RunnerJudgeAnswer = { ok: true; text: string; model: string | null } | { ok: false; code: RunnerJudgeErrorCode | 'offline' | 'outdated' | 'cancelled'; error: string };

export interface RunnerJudgeInput {
  orgId: Id;
  userId: Id;
  model?: string | null;
  system: string;
  prompt: string;
  timeoutMs: number;
  signal?: AbortSignal;
}

export type RunnerJudgeOutcome =
  { ok: true; text: string; model: string | null; deviceId: Id } | { ok: false; reason: 'no_device' | 'outdated' | 'error'; code?: Extract<RunnerJudgeAnswer, { ok: false }>['code']; error?: string };

export const deviceProviderReportSchema = z.object({
  id: z.string().regex(/^[a-z0-9][a-z0-9-]{0,39}$/),
  loggedIn: z.boolean().nullable(),
  email: z.string().max(320).optional(),
  plan: z.string().max(80).optional(),
  error: z.string().max(500).optional(),
});
export type DeviceProviderReport = z.infer<typeof deviceProviderReportSchema>;

export const DEVICE_PROVIDER_LOGIN_PROVIDERS = ['claude'] as const;
export type DeviceProviderLoginProvider = (typeof DEVICE_PROVIDER_LOGIN_PROVIDERS)[number];

export const DEVICE_PROVIDER_LOGIN_LIMITS = {
  ttlMs: 10 * 60_000,
  urlTimeoutMs: 30_000,
  confirmTimeoutMs: 90_000,
  codeChars: 2048,
} as const;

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

export const DEVICE_PROVIDER_LOGIN_HOSTS: Record<DeviceProviderLoginProvider, readonly string[]> = {
  claude: ['claude.ai', 'claude.com', 'anthropic.com'],
};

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

export function normalizeDeviceLoginCode(input: string): string | null {
  let value = input.trim();
  if (/^https?:\/\//i.test(value)) {
    try {
      const url = new URL(value);
      const code = url.searchParams.get('code');
      const state = url.searchParams.get('state');
      if (code) value = state ? `${code}#${state}` : code;
    } catch {}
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

export interface DeviceProviderLoginStartResponse {
  loginId: string;
  provider: DeviceProviderLoginProvider;
  url: string;
  expiresAt: IsoDate;
}

export interface DeviceProviderLoginCompleteResponse {
  ok: true;
}

export const RUNNER_RESUME_GRACE_MS = 120_000;

export type RunnerServerMessage =
  | {
      t: 'hello';
      deviceId: Id;
      protocol: number;
      features?: RunnerFeature[];
      contractRevision?: number;
      capabilities?: string[];
    }
  | { t: 'run.start'; job: RunnerJob }
  | { t: 'run.steer'; runId: Id; text: string }
  | { t: 'run.interrupt'; runId: Id; reason?: string }
  | { t: 'run.release'; runId: Id }
  | { t: 'run.approval.decision'; runId: Id; requestId: string; decision: 'allow' | 'deny'; message?: string }
  | { t: 'run.ack'; runId: Id; seq: number }
  | { t: 'run.resume'; runId: Id; action: 'resume' | 'abandon'; lastSeq: number }
  | { t: 'device.settings'; herdr: DeviceHerdrSettings; integrations: Required<DeviceIntegrationSettings> }
  | { t: 'local.read'; requestId: string; sessionId: string; lines?: number }
  | { t: 'local.attach'; attachId: string; sessionId: string; mode: LocalLiveMode; cols: number; rows: number; keepSize?: boolean }
  | { t: 'local.input'; attachId: string; data: string }
  | { t: 'local.resize'; attachId: string; cols: number; rows: number }
  | { t: 'local.detach'; attachId: string }
  | { t: 'claude.list'; requestId: string; limit?: number }
  | { t: 'claude.read'; requestId: string; sessionId: string }
  | { t: 'orca.handoff'; requestId: string; op: 'options' }
  | { t: 'orca.handoff'; requestId: string; op: 'create'; repoId: string; name: string; agent: string; prompt: string; linearIssue?: string }
  | { t: 'orca.handoff'; requestId: string; op: 'status'; worktreeId: string; paneKey?: string }
  | { t: 'judge.start'; requestId: string; provider: 'claude'; model?: string; system: string; prompt: string; timeoutMs: number }
  | { t: 'provider.login.start'; loginId: string; provider: DeviceProviderLoginProvider }
  | { t: 'provider.login.complete'; loginId: string; code: string }
  | { t: 'provider.login.cancel'; loginId: string }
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
  lastSeq: z.number().int().nonnegative(),
  finished: z.boolean().default(false),
});
export type RunnerActiveRun = z.infer<typeof runnerActiveRunSchema>;

export const runnerClientMessageSchema = z.discriminatedUnion('t', [
  z.object({
    t: z.literal('hello'),
    runnerVersion: z.string().max(40).optional(),
    os: z.string().max(40).optional(),
    protocol: z.number().int().min(1).max(100).optional(),
    features: z.array(z.string().max(40)).max(40).optional(),
    activeRuns: z.array(runnerActiveRunSchema).max(200).optional(),
    maxConcurrentRuns: z.number().int().min(1).max(64).optional(),
    sandbox: deviceSandboxStatusSchema.optional(),
  }),
  z.object({ t: z.literal('ping'), id: z.string().max(40).optional() }),
  z.object({ t: z.literal('run.accepted'), runId: z.string().uuid(), sandbox: z.string().max(40).optional() }),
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
    seq: z.number().int().positive().optional(),
  }),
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
    usage: usageSchema.nullable().optional(),
    seq: z.number().int().positive().optional(),
    reason: z.enum(['restart']).optional(),
  }),
  z.object({
    t: z.literal('local.sessions'),
    source: externalWorkspaceSourceSchema,
    available: z.boolean(),
    sessions: z.array(localSessionSchema).max(200),
    error: z.string().max(2000).nullable().optional(),
    version: z.string().max(64).nullable().optional(),
  }),
  z.object({
    t: z.literal('local.read.result'),
    requestId: z.string().min(1).max(100),
    text: z.string().max(1_000_000).optional(),
    error: z.string().max(2000).optional(),
  }),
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
  z.object({
    t: z.literal('orca.handoff.result'),
    requestId: z.string().min(1).max(100),
    result: z.unknown().optional(),
    error: z.string().max(2000).optional(),
  }),
  runSnapshotSchema,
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
  z.object({
    t: z.literal('judge.result'),
    requestId: z.string().min(1).max(100),
    text: z
      .string()
      .max(RUNNER_JUDGE_LIMITS.outputChars * 2)
      .optional(),
    model: z.string().max(200).nullable().optional(),
    truncated: z.boolean().optional(),
    durationMs: z.number().int().nonnegative().optional(),
    code: z.string().max(40).optional(),
    error: z.string().max(2000).optional(),
  }),
  z.object({
    t: z.literal('device.providers'),
    providers: z.array(deviceProviderReportSchema).max(10),
  }),
  z.object({
    t: z.literal('provider.login.url'),
    loginId: z.string().min(1).max(100),
    url: z.string().min(1).max(4000),
    expiresAt: z.string().max(40),
  }),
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

export interface RunnerOrphan {
  deviceId: Id;
  runId: Id;
  lastSeq: number;
  finished: boolean;
}

export interface RunnerOrphanAdoption {
  sink: RunnerSink;
  lastSeq: number;
  attach(execution: RunnerExecution): void;
  approvals?: RunnerApprovalRequest[];
}

export type RunnerOrphanHandler = (orphan: RunnerOrphan) => Promise<RunnerOrphanAdoption | null>;
