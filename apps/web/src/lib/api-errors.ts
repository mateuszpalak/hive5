import { libMessages } from './messages';
import { serverMessageText } from './server.messages';
import { apiErrorBodySchema, isApiErrorCode, type ApiErrorCode } from '@hive/contracts';

/**
 * Codes the client produces itself: no response, a blocked request, a code this version does not
 * know, or a 2xx body that does not match its contract schema (PLQ-422, `ContractError`).
 */
export type ClientErrorCode = 'network' | 'blocked' | 'unknown' | 'contract_mismatch';
export type ErrorCode = ApiErrorCode | ClientErrorCode;

/** generic fallback text (in the active language) */
export function genericErrorMessage(): string {
  return libMessages.t('error.generic');
}

export function contractErrorMessage(): string {
  return libMessages.t('error.contract');
}

/** Fallback text per code (active language), used when the server sent no message of its own. */
export function errorCodeMessage(code: ErrorCode): string {
  const { t } = libMessages;
  switch (code) {
    case 'network':
      return t('error.network');
    case 'blocked':
      return t('error.blocked');
    case 'contract_mismatch':
      return contractErrorMessage();
    case 'unknown':
    case 'internal':
      return genericErrorMessage();
    case 'bad_request':
      return t('error.badRequest');
    case 'validation_failed':
    case 'invalid_settings':
    case 'settings_invalid':
      return t('error.validation');
    case 'unauthorized':
      return t('error.unauthorized');
    case 'forbidden':
    case 'owner_command_denied':
    case 'agent_invocation_denied':
    case 'agent_network_not_permitted':
      return t('error.forbidden');
    case 'not_found':
      return t('error.notFound');
    case 'gone':
      return t('error.gone');
    case 'conflict':
    case 'canvas_conflict':
      return t('error.conflict');
    case 'payload_too_large':
    case 'file_too_large':
    case 'canvas_too_large':
      return t('error.tooLarge');
    case 'unsupported_media_type':
      return t('error.unsupportedMedia');
    case 'range_not_satisfiable':
      return t('error.range');
    case 'rate_limited':
    case 'too_many_uploads':
      return t('error.rateLimited');
    case 'service_unavailable':
    case 'unavailable':
    case 'chat_unavailable':
    case 'knowledge_unavailable':
    case 'plugin_unavailable':
    case 'provider_unavailable':
    case 'limits_unavailable':
      return t('error.unavailable');
    case 'shutting_down':
      return t('error.shuttingDown');
    case 'google_disabled':
      return t('error.googleDisabled');
    case 'invalid_setup_token':
      return t('error.invalidSetupToken');
    case 'already_set_up':
      return t('error.alreadySetUp');
    case 'weak_password':
      return t('error.weakPassword');
    case 'invalid_credentials':
      return t('error.invalidCredentials');
    case 'invalid_signature':
      return t('error.invalidSignature');
    case 'misconfigured':
      return t('error.misconfigured');
    case 'feature_disabled':
    case 'disabled':
      return t('error.featureDisabled');
    case 'dependency_missing':
      return t('error.dependencyMissing');
    case 'dependency_conflict':
      return t('error.dependencyConflict');
    case 'provider_error':
    case 'provider_update_failed':
      return t('error.providerError');
    case 'provider_coming_soon':
      return t('error.providerComingSoon');
    case 'provider_cli_missing':
      return t('error.providerCliMissing');
    case 'provider_no_link':
    case 'provider_not_waiting':
    case 'provider_expired':
    case 'provider_no_login':
      return t('error.providerExpired');
    case 'provider_start_failed':
      return t('error.providerStartFailed');
    case 'provider_not_confirmed':
      return t('error.providerNotConfirmed');
    case 'provider_failed':
      return t('error.providerFailed');
    case 'provider_bad_code':
      return t('error.providerBadCode');
    case 'provider_refused':
      return t('error.providerRefused');
    case 'provider_not_saved':
      return t('error.providerNotSaved');
    case 'limit_exhausted':
      return t('error.limitExhausted');
    case 'agent_disabled':
      return t('error.agentDisabled');
    case 'not_steerable':
      return t('error.notSteerable');
    case 'not_paused':
      return t('error.notPaused');
    case 'run_paused':
      return t('error.runPaused');
    case 'not_waiting':
      return t('error.notWaiting');
    case 'no_job':
      return t('error.noJob');
    case 'server_disabled':
      return t('error.serverDisabled');
    case 'plan_first_unsupported':
      return t('error.planFirstUnsupported');
    case 'plan_not_waiting':
      return t('error.planNotWaiting');
    case 'not_decide_and_report':
      return t('error.notDecideAndReport');
    case 'irreversible_decision':
      return t('error.irreversibleDecision');
    case 'decision_already_changed':
      return t('error.decisionAlreadyChanged');
    case 'decision_change_unsupported':
      return t('error.decisionChangeUnsupported');
    case 'flow_budget_parked':
      return t('error.flowBudgetParked');
    case 'flow_budget_at_maximum':
      return t('error.flowBudgetAtMaximum');
    case 'workflow_run_running':
      return t('error.workflowRunRunning');
    case 'payer_no_account':
      return t('error.payerNoAccount');
    case 'workflow_draft_failed':
      return t('error.workflowDraftFailed');
    case 'payer_no_device':
      return t('error.payerNoDevice');
    case 'server_login_disabled':
      return t('error.serverLoginDisabled');
    case 'tailscale_not_connected':
      return t('error.tailscaleNotConnected');
    case 'tailscale_auth_failed':
      return t('error.tailscaleAuthFailed');
    case 'tailscale_scope_missing':
      return t('error.tailscaleScopeMissing');
    case 'tailscale_unavailable':
      return t('error.tailscaleUnavailable');
    case 'module_off':
      return t('error.moduleOff');
    case 'module_dependency':
      return t('error.moduleDependency');
    case 'tailscale_not_installed':
      return t('error.tailscaleNotInstalled');
    case 'project_archived':
      return t('error.projectArchived');
    case 'project_not_archived':
      return t('error.projectNotArchived');
    default: {
      const exhaustive: never = code;
      return exhaustive;
    }
  }
}

/** Code for a response without a parseable error body (proxy page, empty body), by status. */
const STATUS_CODES: Readonly<Record<number, ApiErrorCode>> = {
  400: 'bad_request',
  401: 'unauthorized',
  403: 'forbidden',
  404: 'not_found',
  409: 'conflict',
  410: 'gone',
  413: 'payload_too_large',
  429: 'rate_limited',
  500: 'internal',
  502: 'service_unavailable',
  503: 'service_unavailable',
  504: 'service_unavailable',
};

export interface ParsedApiError {
  code: ErrorCode;
  /** the code as sent by the server (also when this client does not know it) */
  rawCode: string | null;
  message: string;
  details: unknown;
}

/**
 * Parse the body of a failed response. A known message key (PLQ-485) is translated, otherwise the
 * server's (English) message is kept; a code
 * from a newer server becomes `unknown` and keeps its message, so nothing breaks; a missing or
 * malformed body falls back to the status.
 */
export function parseApiError(status: number, data: unknown): ParsedApiError {
  const parsed = apiErrorBodySchema.safeParse(data);
  if (!parsed.success) {
    const code = STATUS_CODES[status] ?? 'unknown';
    return { code, rawCode: null, message: errorCodeMessage(code), details: undefined };
  }
  const { code: rawCode, message, details, key, params } = parsed.data.error;
  const code: ErrorCode = isApiErrorCode(rawCode) ? rawCode : 'unknown';
  // PLQ-485 (D42): a message key the client knows is shown in the active language; otherwise the server text
  const text = message.trim() ? serverMessageText(key, params, message) : errorCodeMessage(code);
  return { code, rawCode, message: text, details };
}
