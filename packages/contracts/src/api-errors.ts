import { z } from 'zod';

/**
 * Closed list of `error.code` values the server answers with (PLQ-425). Adding a code means adding
 * it here; the web client maps every code to a message (`apps/web/src/lib/api-errors.ts`) and
 * the compiler points at every place that must learn it. Codes are part of the wire contract:
 * never rename one, add a new code instead. A client must treat a code it does not know as a
 * generic error (a newer server may send it).
 */
export const API_ERROR_CODES = [
  // generic, by HTTP status
  'bad_request',
  'validation_failed',
  'unauthorized',
  'forbidden',
  'not_found',
  'conflict',
  'gone',
  'payload_too_large',
  'unsupported_media_type',
  'range_not_satisfiable',
  'rate_limited',
  'internal',
  'service_unavailable',
  'shutting_down',
  // auth and webhooks
  'google_disabled',
  'invalid_signature',
  'misconfigured',
  // PLQ-523 (D50): first-run setup and password login
  'invalid_setup_token',
  'already_set_up',
  'weak_password',
  'invalid_credentials',
  // features and modules that are switched off or not loaded
  'feature_disabled',
  'disabled',
  'unavailable',
  'chat_unavailable',
  'knowledge_unavailable',
  'plugin_unavailable',
  'dependency_missing',
  'dependency_conflict',
  'settings_invalid',
  'too_many_uploads',
  'file_too_large',
  'canvas_conflict',
  'canvas_too_large',
  // agents: providers
  'provider_error',
  'provider_unavailable',
  'provider_coming_soon',
  'provider_cli_missing',
  'provider_update_failed',
  'provider_no_link',
  'provider_bad_code',
  'provider_not_waiting',
  // PLQ-576 (D60): signing in on the server is off outside the transitional server mode
  'server_login_disabled',
  'provider_expired',
  'provider_refused',
  'provider_not_saved',
  // PLQ-427: Codex device-code login (`LoginError` codes of plugins/codex)
  'provider_start_failed',
  'provider_no_login',
  'provider_not_confirmed',
  'provider_failed',
  // agents: limits
  'limits_unavailable',
  'limit_exhausted',
  'invalid_settings',
  // agents: invocation and runs
  'agent_disabled',
  'agent_invocation_denied',
  'owner_command_denied',
  'not_steerable',
  'not_paused',
  'run_paused',
  'not_waiting',
  'no_job',
  // D60 (PLQ-573): the transitional server mode is off
  'server_disabled',
  // agents: plan-first (PLQ-433)
  'plan_first_unsupported',
  'plan_not_waiting',
  // PLQ-561 (D57): decide and report
  'not_decide_and_report',
  'irreversible_decision',
  'decision_already_changed',
  'decision_change_unsupported',
  'flow_budget_parked',
  // PLQ-561 PR 7: the reached flow budget limit cannot be raised any more (only "End")
  'flow_budget_at_maximum',
  // PLQ-561 part 6: a revision run needs the running runs of its flow stopped first
  'workflow_run_running',
  // PLQ-562: an agent's network access wider than the org permits
  'agent_network_not_permitted',
  // PLQ-528: workflow draft from a description
  'payer_no_account',
  'workflow_draft_failed',
  // PLQ-571 (D60 f2): a model call made for a person needs an online device of their own
  'payer_no_device',
  // PLQ-532 (D51): the Tailscale integration
  'tailscale_not_connected',
  'tailscale_auth_failed',
  'tailscale_scope_missing',
  'tailscale_unavailable',
  // PLQ-636 (D86): optional modules switched per org
  'module_off',
  'module_dependency',
  // PLQ-637 (D86): the Tailscale Marketplace item is not installed (or turned off)
  'tailscale_not_installed',
  // PLQ-631 (D89): archived projects are read-only; only an archived project can be deleted
  'project_archived',
  'project_not_archived',
] as const;

export const apiErrorCodeSchema = z.enum(API_ERROR_CODES);
export type ApiErrorCode = z.infer<typeof apiErrorCodeSchema>;

const API_ERROR_CODE_SET: ReadonlySet<string> = new Set(API_ERROR_CODES);

export const isApiErrorCode = (code: string): code is ApiErrorCode => API_ERROR_CODE_SET.has(code);

/**
 * What a client accepts: any string code (forward compatible), a message and optional details.
 * Narrow the code with `isApiErrorCode`.
 */
export const apiErrorBodySchema = z.object({
  error: z.object({
    code: z.string().max(100),
    message: z.string(),
    details: z.unknown().optional(),
    /** PLQ-485: stable message key (`SERVER_MESSAGES_EN`) the client translates; `message` is its English text */
    key: z.string().max(200).optional(),
    params: z.record(z.string(), z.union([z.string(), z.number()])).optional(),
  }),
});

/** What this server version sends: the code is one of `API_ERROR_CODES`. */
export const apiErrorBodyStrictSchema = z.strictObject({
  error: z.strictObject({
    code: apiErrorCodeSchema,
    message: z.string().min(1),
    details: z.unknown().optional(),
    key: z.string().max(200).optional(),
    params: z.record(z.string(), z.union([z.string(), z.number()])).optional(),
  }),
});

/** Error body returned by every failing API call. */
export type ApiErrorBody = z.infer<typeof apiErrorBodyStrictSchema>;

/** PLQ-485: the message key and params of an error, next to its English text */
export interface ApiErrorMessageRef {
  key: string;
  params?: Readonly<Record<string, string | number>>;
}

export const apiErrorBody = (code: ApiErrorCode, message: string, details?: unknown, ref?: ApiErrorMessageRef): ApiErrorBody => ({
  error: {
    code,
    message,
    ...(details !== undefined ? { details } : {}),
    ...(ref ? { key: ref.key, ...(ref.params && Object.keys(ref.params).length ? { params: { ...ref.params } } : {}) } : {}),
  },
});
