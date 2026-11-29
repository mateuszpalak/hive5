/**
 * `error.data.reason` values of Hive5 Core (mirror of Rust `ErrorReason` in
 * `crates/hive5-core/src/error.rs`, OpenRPC `components.schemas.ErrorReason`). The strings are the
 * wire contract; a reason this client does not know (newer daemon) reads as `unknown`.
 */
export const CORE_ERROR_REASONS = [
  'parse_error',
  'invalid_request',
  'line_too_long',
  'batch_unsupported',
  'method_not_found',
  'invalid_params',
  'invalid_env',
  'invalid_cwd',
  'invalid_kind',
  'invalid_config_dir',
  'config_dir_forbidden',
  'internal',
  'session_not_found',
  'approval_not_found',
  'subscription_not_found',
  'attachment_not_found',
  'session_exited',
  'already_decided',
  'not_controller',
  'not_terminal',
  'hello_required',
  'protocol_mismatch',
  'max_sessions',
  'queue_full',
  'claude_not_found',
  'isolation_unavailable',
  'isolation_required',
  'uid_range_exhausted',
  'spawn_error',
  'replay_gap',
  'unsupported_platform',
  'timeout',
  'cwd_forbidden',
  'shutting_down',
  'herdr_unavailable',
  'runner_not_configured',
  'codex_not_found',
  'invalid_provider',
  'claude_unavailable',
  /** PLQ-470: input to a herdr pane faster than the per-attachment limit */
  'rate_limited',
  'unknown',
] as const;

export type CoreErrorReason = (typeof CORE_ERROR_REASONS)[number];

const REASON_SET: ReadonlySet<string> = new Set(CORE_ERROR_REASONS);

export const isCoreErrorReason = (value: unknown): value is CoreErrorReason => typeof value === 'string' && REASON_SET.has(value);

/** Narrow an untrusted `data.reason`: missing → undefined, unknown string → `unknown`. */
export const toCoreErrorReason = (value: unknown): CoreErrorReason | undefined => (value === undefined || value === null ? undefined : isCoreErrorReason(value) ? value : 'unknown');
