import { z } from 'zod';

export const API_ERROR_CODES = [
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
  'google_disabled',
  'invalid_signature',
  'misconfigured',
  'invalid_setup_token',
  'already_set_up',
  'weak_password',
  'invalid_credentials',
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
  'provider_error',
  'provider_unavailable',
  'provider_coming_soon',
  'provider_cli_missing',
  'provider_update_failed',
  'provider_no_link',
  'provider_bad_code',
  'provider_not_waiting',
  'server_login_disabled',
  'provider_expired',
  'provider_refused',
  'provider_not_saved',
  'provider_start_failed',
  'provider_no_login',
  'provider_not_confirmed',
  'provider_failed',
  'limits_unavailable',
  'limit_exhausted',
  'invalid_settings',
  'agent_disabled',
  'agent_invocation_denied',
  'owner_command_denied',
  'not_steerable',
  'not_paused',
  'run_paused',
  'not_waiting',
  'no_job',
  'server_disabled',
  'plan_first_unsupported',
  'plan_not_waiting',
  'not_decide_and_report',
  'irreversible_decision',
  'decision_already_changed',
  'decision_change_unsupported',
  'flow_budget_parked',
  'flow_budget_at_maximum',
  'workflow_run_running',
  'agent_network_not_permitted',
  'payer_no_account',
  'workflow_draft_failed',
  'payer_no_device',
  'tailscale_not_connected',
  'tailscale_auth_failed',
  'tailscale_scope_missing',
  'tailscale_unavailable',
  'module_off',
  'module_dependency',
  'tailscale_not_installed',
  'project_archived',
  'project_not_archived',
] as const;

export const apiErrorCodeSchema = z.enum(API_ERROR_CODES);
export type ApiErrorCode = z.infer<typeof apiErrorCodeSchema>;

const API_ERROR_CODE_SET: ReadonlySet<string> = new Set(API_ERROR_CODES);

export const isApiErrorCode = (code: string): code is ApiErrorCode => API_ERROR_CODE_SET.has(code);

export const apiErrorBodySchema = z.object({
  error: z.object({
    code: z.string().max(100),
    message: z.string(),
    details: z.unknown().optional(),
    key: z.string().max(200).optional(),
    params: z.record(z.string(), z.union([z.string(), z.number()])).optional(),
  }),
});

export const apiErrorBodyStrictSchema = z.strictObject({
  error: z.strictObject({
    code: apiErrorCodeSchema,
    message: z.string().min(1),
    details: z.unknown().optional(),
    key: z.string().max(200).optional(),
    params: z.record(z.string(), z.union([z.string(), z.number()])).optional(),
  }),
});

export type ApiErrorBody = z.infer<typeof apiErrorBodyStrictSchema>;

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
