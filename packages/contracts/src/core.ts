import type { Id, IsoDate } from './primitives.ts';
import type { TokenUsage } from './runs.ts';

export type CoreSessionKind = 'agent' | 'terminal';

export type CoreSessionStatus = 'working' | 'blocked' | 'done' | 'idle' | 'error';
export const CORE_SESSION_STATUSES = ['working', 'blocked', 'done', 'idle', 'error'] as const satisfies readonly CoreSessionStatus[];

export type CoreSessionLifecycle = 'starting' | 'running' | 'suspended' | 'exited';

export interface CoreSessionSummary {
  id: string;
  kind: CoreSessionKind;
  name: string | null;
  status: CoreSessionStatus;
  statusReason: string | null;
  lifecycle: CoreSessionLifecycle;
  labels: Record<string, string>;
  cwd: string;
  createdAt: IsoDate;
  updatedAt: IsoDate;
  runId?: Id | null;
  usage?: TokenUsage | null;
  pendingApprovals: number;
}

export interface CoreDaemonInfo {
  version: string;
  protocol: number;
  pid: number;
  startedAt: IsoDate;
  stateDir: string;
  socket: string;
  sessions: { total: number; working: number; blocked: number };
  runner: CoreRunnerInfo | null;
  isolation: {
    runAs: boolean;
    sandbox: 'none' | 'bwrap' | 'seatbelt';
    cgroup?: CoreCgroupKind;
    cgroupReason?: string;
  };
}

export type CoreCgroupKind = 'none' | 'delegated' | 'systemd_scope';

export type CoreRunnerState = 'disabled' | 'connecting' | 'online' | 'offline' | 'unauthorized' | 'revoked';

export interface CoreRunnerInfo {
  state: CoreRunnerState;
  server: string | null;
  deviceId: Id | null;
  lastError: string | null;
  connectedAt: IsoDate | null;
  activeRuns: number;
  projects: Record<Id, string>;
  repos?: Record<Id, string>;
  maxConcurrentRuns?: number | null;
}

export const CORE_LABELS = {
  runId: 'hive.runId',
  agentId: 'hive.agentId',
  orgId: 'hive.orgId',
  userId: 'hive.userId',
  source: 'hive.source',
} as const;

export const CORE_CLONE_PHASES = ['starting', 'counting', 'compressing', 'receiving', 'resolving', 'checkout'] as const;
export type CoreClonePhase = (typeof CORE_CLONE_PHASES)[number];

export const CORE_CLONE_ERROR_CODES = [
  'no_access',
  'branch_not_found',
  'target_not_empty',
  'disk_full',
  'git_missing',
  'network',
  'timeout',
  'cancelled',
  'origin_mismatch',
  'failed',
] as const;
export type CoreCloneErrorCode = (typeof CORE_CLONE_ERROR_CODES)[number];

export interface CoreRepoCloneProgress {
  cloneId: string;
  repoId: string;
  phase: CoreClonePhase;
  percent: number | null;
}

export interface CoreRepoCloneDone {
  cloneId: string;
  repoId: string;
  ok: boolean;
  path?: string;
  code?: CoreCloneErrorCode;
  message?: string;
}
