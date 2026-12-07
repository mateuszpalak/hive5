import type { Id, IsoDate, TokenUsage } from './domain.ts';

/**
 * Hive5 Core (PLAN §4b, docs/HIVE5-CORE.md): shared vocabulary of the `hive5-core` daemon that the
 * server, the web UI (desktop) and `@hive/hive5-core-client` use. The full JSON-RPC protocol lives
 * in `@hive/hive5-core-client` (`protocol.ts`); this file holds only what other packages show or
 * store.
 */

export type CoreSessionKind = 'agent' | 'terminal';

/**
 * Attention status (herdr pattern, extended with `error`):
 * - working:  a turn is running / the terminal produced output recently
 * - blocked:  waiting for a human (pending tool approval)
 * - done:     the last turn finished successfully and nobody looked yet (`session.ack` → idle)
 * - idle:     nothing to do
 * - error:    the last turn failed or the process died unexpectedly
 */
export type CoreSessionStatus = 'working' | 'blocked' | 'done' | 'idle' | 'error';
export const CORE_SESSION_STATUSES = ['working', 'blocked', 'done', 'idle', 'error'] as const satisfies readonly CoreSessionStatus[];

/**
 * Process lifecycle, independent of the attention status:
 * - starting:   spawning
 * - running:    process alive
 * - suspended:  agent only: the CLI process was stopped while idle (or lost with a daemon
 *               restart); the next `session.send` respawns it with `--resume`
 * - exited:     terminal process ended / agent session closed for good
 */
export type CoreSessionLifecycle = 'starting' | 'running' | 'suspended' | 'exited';

/** Compact session view for lists (UI: device sessions, server diagnostics). */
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
  /** Hive5 run executed by this session (label `hive.runId`) */
  runId?: Id | null;
  usage?: TokenUsage | null;
  pendingApprovals: number;
}

/** Health of the local daemon as reported to the UI (desktop: Settings → Device). */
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
    /** per-session cgroup v2 limits (HIVE5-CORE.md §9.5); absent on a daemon before PLQ-552 */
    cgroup?: CoreCgroupKind;
    /** why cgroup limits are unavailable on Linux (absent when they work, are off or on macOS / Windows) */
    cgroupReason?: string;
  };
}

/** Where a session's cgroup v2 limits live: none (rlimits only), the daemon's delegated subtree, or a `systemd-run --user --scope` unit. */
export type CoreCgroupKind = 'none' | 'delegated' | 'systemd_scope';

export type CoreRunnerState = 'disabled' | 'connecting' | 'online' | 'offline' | 'unauthorized' | 'revoked';

export interface CoreRunnerInfo {
  state: CoreRunnerState;
  server: string | null;
  deviceId: Id | null;
  lastError: string | null;
  connectedAt: IsoDate | null;
  activeRuns: number;
  /** project id → local repository path (runner config; since PLQ-455 the fallback for a project's primary repository) */
  projects: Record<Id, string>;
  /** PLQ-455 (D36): project repository id → local path (runner config); absent on a daemon before PLQ-455 */
  repos?: Record<Id, string>;
  /**
   * How many runs the device takes at once (`runner.json` `maxConcurrentRuns`, default 2, 1…64);
   * one more is rejected `busy`. Absent / null on a daemon that does not report it.
   */
  maxConcurrentRuns?: number | null;
}

/** Labels hive5-core sessions created for Hive5 runs carry (filters, recovery). */
export const CORE_LABELS = {
  runId: 'hive.runId',
  agentId: 'hive.agentId',
  orgId: 'hive.orgId',
  userId: 'hive.userId',
  source: 'hive.source',
} as const;
