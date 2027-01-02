import { z } from 'zod';
import type { Id } from './primitives.ts';
import { RUN_STATUSES, type RunStatus } from './runs.ts';
import { runSnapshotSchema, type DeviceReviewRequest } from './device-review.ts';
import type { RunnerJob, RunnerApprovalRequest, RunnerSink, RunnerExecution } from './runner-jobs.ts';
import { deviceSandboxStatusSchema } from './device-sandbox.ts';
import { externalWorkspaceSourceSchema, type DeviceHerdrSettings, type DeviceIntegrationSettings, type ExternalWorkspaceSource, localSessionSchema, type LocalLiveMode } from './local-sessions.ts';
import { CLAUDE_CLI_LIST_MAX, claudeCliSessionSchema, claudeCliTranscriptSchema } from './claude-cli-sessions.ts';
import { providerLimitsSchema } from './run-events.ts';
import { environmentReportSchema, type RunnerJobEnvironment } from './environments.ts';
import { deviceBrowserErrorSchema, deviceBrowserResultSchema, deviceRecordingPartSchema, deviceScreenshotSchema, type BrowserCheckRequest } from './browser-check.ts';
import { deviceCommandErrorSchema, deviceCommandResultSchema, type NamedCommand, type VersionFiles } from './command-check.ts';
import { DEVICE_PREVIEW_END_REASONS } from './preview.ts';
import { deviceMetricsSchema } from './device-metrics.ts';
import { deviceUpdateReportSchema } from './device-update.ts';
import { deviceProviderReportSchema, type DeviceProviderLoginProvider } from './device-provider-login.ts';

export const RUNNER_PROTOCOL_VERSION = 2;
export const RUNNER_PROTOCOL_MIN_VERSION = 2;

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
  'provider_limits',
  'provider_login',
  'resume_window',
  'private_retention',
  'allowed_tools',
  'max_runs_config',
  'review_parent',
  'host_metrics',
  'run_skills',
  'environments',
  'browser',
  'browser_recording',
  'preview',
  'self_update',
  'command_checks',
] as const;
export type RunnerFeature = (typeof RUNNER_FEATURES)[number];

export const GATED_RUNNER_FEATURES = {
  provider_limits: '0.1.1',
  host_metrics: '0.1.1',
  run_skills: '0.1.3',
  environments: '0.1.3',
  browser: '0.1.3',
  browser_recording: '0.1.3',
  preview: '0.1.3',
  self_update: '0.2.1',
  command_checks: '0.2.2',
} as const satisfies Partial<Record<RunnerFeature, string>>;

export const LOCAL_LIVE_RUNNER_FEATURES: readonly RunnerFeature[] = ['local_sessions', 'local_sessions_live'];

export const EXTERNAL_WORKSPACE_RUNNER_FEATURES: Record<ExternalWorkspaceSource, Record<'list' | 'live', readonly RunnerFeature[]>> = {
  herdr: { list: ['local_sessions'], live: LOCAL_LIVE_RUNNER_FEATURES },
  orca: { list: ['local_sessions', 'local_sessions_orca'], live: [...LOCAL_LIVE_RUNNER_FEATURES, 'local_sessions_orca', 'local_sessions_orca_live'] },
  rex: { list: ['local_sessions', 'local_sessions_rex'], live: [...LOCAL_LIVE_RUNNER_FEATURES, 'local_sessions_rex'] },
};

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

export const RUNNER_RESUME_GRACE_MS = 120_000;

export interface CommandCheckRequest extends VersionFiles, Pick<RunnerJobEnvironment, 'repoId' | 'setup' | 'variables'>, Pick<RunnerJob, 'sandbox'> {
  commands: NamedCommand[];
}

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
  | { t: 'config.max_runs'; requestId: string; maxConcurrentRuns: number }
  | { t: 'judge.start'; requestId: string; provider: 'claude'; model?: string; system: string; prompt: string; timeoutMs: number }
  | { t: 'provider.login.start'; loginId: string; provider: DeviceProviderLoginProvider }
  | { t: 'provider.login.complete'; loginId: string; code: string }
  | { t: 'provider.login.cancel'; loginId: string }
  | ({ t: 'review.git'; requestId: string } & DeviceReviewRequest)
  | ({ t: 'browser.check'; requestId: string; runId: Id } & BrowserCheckRequest)
  | ({ t: 'command.check'; requestId: string } & CommandCheckRequest)
  | { t: 'preview.open'; previewId: Id; runId: Id; expiresInMs: number }
  | { t: 'preview.connect'; previewId: Id; connectionId: Id }
  | { t: 'preview.close'; previewId: Id }
  | { t: 'runner.update'; cancel?: boolean }
  | { t: 'pong'; id?: string }
  | { t: 'error'; code: string; message: string };

const runStatusSchema = z.enum(RUN_STATUSES) satisfies z.ZodType<RunStatus>;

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
  z.object({ t: z.literal('run.environment'), runId: z.string().uuid(), environment: environmentReportSchema, seq: z.number().int().positive().optional() }),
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
  z.object({ t: z.literal('browser.screenshot'), requestId: z.string().min(1).max(100), screenshot: deviceScreenshotSchema }),
  z.object({ t: z.literal('browser.recording'), requestId: z.string().min(1).max(100), part: deviceRecordingPartSchema }),
  z.object({
    t: z.literal('browser.result'),
    requestId: z.string().min(1).max(100),
    result: deviceBrowserResultSchema.optional(),
    error: deviceBrowserErrorSchema.optional(),
  }),
  z.object({
    t: z.literal('command.result'),
    requestId: z.string().min(1).max(100),
    result: deviceCommandResultSchema.optional(),
    error: deviceCommandErrorSchema.optional(),
  }),
  z.object({ t: z.literal('preview.opened'), previewId: z.string().uuid(), appPort: z.number().int().min(1).max(65_535) }),
  z.object({ t: z.literal('preview.closed'), previewId: z.string().uuid(), reason: z.enum(DEVICE_PREVIEW_END_REASONS) }),
  z.object({ t: z.literal('preview.refused'), previewId: z.string().uuid(), connectionId: z.string().uuid() }),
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
    t: z.literal('config.max_runs.result'),
    requestId: z.string().min(1).max(100),
    maxConcurrentRuns: z.number().int().min(1).max(64).optional(),
    error: z.string().max(2000).optional(),
  }),
  z.object({
    t: z.literal('device.providers'),
    providers: z.array(deviceProviderReportSchema).max(10),
  }),
  z.object({
    t: z.literal('device.limits'),
    provider: z.literal('claude'),
    limits: providerLimitsSchema,
  }),
  z.object({
    t: z.literal('device.metrics'),
    metrics: deviceMetricsSchema,
  }),
  z.object({ t: z.literal('device.update'), ...deviceUpdateReportSchema.shape }),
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
