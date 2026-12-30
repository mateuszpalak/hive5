import type { RunGuardSpec } from './agents-v3.ts';
import type { AgentPermissionMode } from './agents.ts';
import type { AgentRunEvent } from './runs.ts';
import type { Id, IsoDate } from './primitives.ts';
import type { EgressNetworkPolicy } from './egress.ts';
import type { RunnerJobEnvironment } from './environments.ts';
import type { RunSnapshot } from './device-review.ts';
import type { AgentRunSandbox } from './modules.ts';
import type { AgentRunResult } from './services/agents.ts';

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
  allowedTools?: string[];
  skills?: RunnerJobSkill[];
  environment?: RunnerJobEnvironment;
}

export interface RunnerJobSkill {
  slug: string;
  description: string;
  entry: string;
  files: { path: string; dataBase64: string }[];
}

export const RUN_SKILL_LIMITS = {
  filesPerSkill: 64,
  fileBytes: 256 * 1024,
  totalBytes: 2 * 1024 * 1024,
} as const;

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
  busy?(error: string): void;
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
  readonly kind: 'device';
  isAvailable(): boolean;
  start(job: RunnerJob, sink: RunnerSink): Promise<RunnerExecution>;
}
